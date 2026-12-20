"""Public, bounded, cookie-free text and media probes. All results are untrusted."""

from __future__ import annotations

import base64
import gzip
import hashlib
import io
import ipaddress
import json
import re
import socket
import time
import urllib.error
import urllib.parse as u
import urllib.request

from bs4 import BeautifulSoup

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36"
)
PRIVATE = re.compile(
    r"(?:^|[_.-])(token|secret|password|session|jwt|signature|credential|api.?key)(?:$|[_.-])",
    re.IGNORECASE,
)


def compact(text):
    return re.sub(r"\s+", " ", str(text)).strip()


def fingerprint(text):
    return hashlib.sha256(text.encode()).hexdigest()


def clean_url(value, base="", *, media=False):
    if not isinstance(value, str) or len(value) > 2400 or re.search(r"[\x00-\x1f\\]", value):
        return ""
    try:
        p = u.urlsplit(u.urljoin(base, value.strip()))
        if p.scheme not in ("http", "https") or p.username is not None or p.port not in (None, 80, 443):
            return ""
        host = (p.hostname or "").lower().rstrip(".").encode("idna").decode()
        if (
            not re.fullmatch(r"[a-z0-9.-]+", host)
            or "." not in host
            or host.endswith((".local", ".localhost", ".internal"))
        ):
            return ""
        try:
            addr = ipaddress.ip_address(host)
        except ValueError:
            addr = None
        if addr is not None and not addr.is_global:
            return ""
        pairs = u.parse_qsl(p.query, keep_blank_values=True, max_num_fields=80)
        if not media and any(PRIVATE.search(k) for k, _ in pairs):
            return ""
        query = (
            p.query
            if media
            else u.urlencode([(k, v) for k, v in pairs if not k.lower().startswith(("utm_", "spm_"))])
        )
        port = "" if not p.port else ":" + str(p.port)
        return u.urlunsplit(
            (p.scheme, host + port, u.quote(p.path or "/", safe="/:@%+~!$&'()*,;=-"), query, "")
        )
    except (ValueError, UnicodeError):
        return ""


def public_address(url):
    p = u.urlsplit(url)
    addresses = socket.getaddrinfo(
        p.hostname, p.port or (443 if p.scheme == "https" else 80), type=socket.SOCK_STREAM
    )
    for a in addresses:
        ip = ipaddress.ip_address(a[4][0])
        if not ip.is_global or ip.is_multicast:
            raise ValueError("非公网地址")
    if not addresses:
        raise ValueError("无法解析地址")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def get(url, *, limit=4_500_000, timeout=9, media=False):
    opener = urllib.request.build_opener(NoRedirect())
    end = time.monotonic() + timeout * 2
    for _ in range(5):
        url = clean_url(url, media=media)
        if not url:
            raise ValueError("地址不可用")
        public_address(url)
        if time.monotonic() > end:
            raise TimeoutError()
        request = urllib.request.Request(
            url,
            headers={
                "User-Agent": UA,
                "Accept-Encoding": "identity",
                "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.7",
            },
        )
        try:
            response = opener.open(request, timeout=timeout)
        except urllib.error.HTTPError as exc:
            if exc.code in (301, 302, 303, 307, 308) and exc.headers.get("Location"):
                url = u.urljoin(url, exc.headers["Location"])
                exc.close()
                continue
            raise
        with response:
            if int(response.headers.get("Content-Length") or 0) > limit:
                raise ValueError("超过大小限制")
            data = bytearray()
            while len(data) <= limit:
                if time.monotonic() > end:
                    raise TimeoutError()
                block = response.read(min(65536, limit + 1 - len(data)))
                if not block:
                    break
                data.extend(block)
            if len(data) > limit:
                raise ValueError("超过大小限制")
            # A number of public sites respond with gzip even for "identity".
            # Bound the decoded bytes as well as the bytes received over HTTP.
            if response.headers.get("Content-Encoding", "").lower() == "gzip" or data.startswith(
                b"\x1f\x8b"
            ):
                with gzip.GzipFile(fileobj=io.BytesIO(data)) as stream:
                    data = stream.read(limit + 1)
                if len(data) > limit:
                    raise ValueError("超过大小限制")
            return bytes(data), response.headers.get_content_type(), url
    raise ValueError("跳转过多")


def decode(data):
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("gb18030", errors="replace")


def readable_error(exc):
    if isinstance(exc, urllib.error.HTTPError):
        return f"HTTP {exc.code}"
    if isinstance(exc, (TimeoutError, socket.timeout)):
        return "连接超时"
    if type(exc) is ValueError and str(exc) in (
        "超过大小限制",
        "非公网地址",
        "地址不可用",
        "跳转过多",
        "无法解析地址",
    ):
        return str(exc)
    return "页面不可读取"


def search(channel, query):
    """Providers know only a query and return title/URL/snippet triples."""
    q = u.quote_plus(query)
    if channel == "video":
        addr = "https://search.bilibili.com/all?keyword=" + q
        data, _, _ = get(addr)
        doc = BeautifulSoup(decode(data), "html.parser")
        results = []
        for heading in doc.select("h3"):
            a = heading.find("a", href=True) or heading.find_parent("a", href=True)
            if a and "/video/" in a["href"]:
                results.append(
                    (
                        compact(heading.get("title") or heading.get_text("", strip=True)),
                        u.urljoin(addr, a["href"]),
                        "",
                    )
                )
        if not results:
            results = [
                (a.get_text(" ", strip=True), u.urljoin(addr, a["href"]), "")
                for a in doc.select('a[href*="/video/"]')
                if a.find("em") or a.find("h3")
            ]
        return results[:10]
    if channel == "repository":
        url = f"https://api.github.com/search/repositories?q={q}&per_page=8"
        data, _, _ = get(url)
        return [
            (x["full_name"], x["html_url"], x.get("description") or "") for x in json.loads(data)["items"]
        ]
    if channel == "bing":
        data, _, _ = get("https://www.bing.com/search?q=" + q)
        doc = BeautifulSoup(decode(data), "html.parser")
        results = []
        for row in doc.select("li.b_algo"):
            a = row.select_one("h2 a[href]")
            if not a:
                continue
            url = a["href"]
            if "/ck/a" in url:
                encoded = u.parse_qs(u.urlsplit(url).query).get("u", [""])[0]
                try:
                    url = base64.urlsafe_b64decode(encoded.removeprefix("a1") + "===").decode()
                except ValueError:
                    continue
            results.append(
                (a.get_text(" ", strip=True), url, row.p.get_text(" ", strip=True) if row.p else "")
            )
        return results[:10]
    data, _, _ = get("https://html.duckduckgo.com/html/?q=" + q)
    doc = BeautifulSoup(decode(data), "html.parser")
    results = []
    for row in doc.select(".result"):
        a = row.select_one("a.result__a[href]")
        if a:
            link = u.parse_qs(u.urlsplit(a["href"]).query).get("uddg", [a["href"]])[0]
            desc = row.select_one(".result__snippet")
            results.append(
                (a.get_text(" ", strip=True), link, desc.get_text(" ", strip=True) if desc else "")
            )
    return results[:10]


def html_page(data, url):
    doc = BeautifulSoup(decode(data), "html.parser")

    def meta(name):
        field = doc.select_one(f'meta[property="{name}"],meta[name="{name}"]')
        return compact(field.get("content", "")) if field else ""

    title = meta("og:title") or (doc.title.get_text(" ", strip=True) if doc.title else "")
    desc = meta("og:description") or meta("description")
    videos = [
        x.get("src", "") for x in doc.select("video[src],audio[src],video source[src],audio source[src]")
    ]
    videos += [meta("og:video:url"), meta("og:video")]
    tracks = [
        x.get("src", "") for x in doc.select('track[src][kind="captions"],track[src][kind="subtitles"]')
    ]
    for tag in doc.select('script[type="application/ld+json"]')[:10]:
        try:
            obj = json.loads(tag.string or "")
            if isinstance(obj, dict) and obj.get("@type") in ("VideoObject", "AudioObject"):
                videos.append(obj.get("contentUrl"))
        except (ValueError, RecursionError):
            continue

    def refs(values):
        return list(dict.fromkeys(x for v in values if v and (x := clean_url(v, url, media=True))))[:4]

    videos, tracks = refs(videos), refs(tracks)
    # University CMSs commonly wrap the entire article in a form.
    for el in doc.select("script,style,svg,nav,aside,footer,noscript,input,textarea,button,template"):
        el.decompose()
    article = (
        doc.select_one(
            "article.markdown-body, #readme article, .v_news_content, #vsb_content, "
            ".article-content, .TRS_Editor, [itemprop=articleBody]"
        )
        or doc.select_one("article, main")
        or doc.body
        or doc
    )
    links = []
    for a in article.select("a[href]"):
        href = clean_url(a["href"], url)
        name = compact(a.get_text(" ", strip=True) or a.get("title", ""))
        if href and href != url and name and (name, href) not in links:
            links.append((name[:110], href))
        if len(links) >= 95:
            break
    text = compact(article.get_text(" ", strip=True))
    if re.search(
        r"(请完成安全验证|访问验证|captcha challenge|just a moment\.\.\.|验证码拦截|百度安全验证)",
        title,
        re.IGNORECASE,
    ):
        raise ValueError("页面受限")
    host = u.urlsplit(url).hostname or ""
    is_player = (
        host == "live.bilibili.com"
        or (host.endswith("bilibili.com") and "/video/" in url)
        or (host.endswith("youtube.com") and "/watch" in url)
        or meta("og:type").startswith("video")
    )
    if is_player:
        # Recommendations on player pages must never be attributed to the video.
        text = compact(title + " " + re.split("相关视频|, 视频播放量", desc)[0])
        links = []
    elif len(text) < 80 and desc:
        text = compact(desc + " " + text)
    return {
        "title": title[:160],
        "text": text[:200000],
        "links": links,
        "videos": videos,
        "tracks": tracks,
        "level": "metadata" if is_player else "page",
    }


def read_page(url):
    url = clean_url(url)
    raw_path = u.urlsplit(url).path.lower()
    if raw_path.endswith((".mp4", ".webm", ".mp3", ".m4a", ".ogg")):
        return {
            "title": raw_path.rsplit("/", 1)[-1],
            "text": "",
            "links": [],
            "videos": [url],
            "tracks": [],
            "level": "metadata",
            "url": url,
        }
    data, mime, final = get(url, limit=10_000_000 if raw_path.endswith(".pdf") else 4_500_000)
    result = {"title": "", "links": [], "videos": [], "tracks": [], "url": final, "level": "page"}
    if mime == "application/pdf" or data[:5] == b"%PDF-":
        from pypdf import PdfReader

        pdf = PdfReader(io.BytesIO(data))
        result.update(
            level="pdf",
            text="\n".join(
                f"第{i + 1}页 " + compact(pdf.pages[i].extract_text() or "")
                for i in range(min(45, len(pdf.pages)))
            )[:160000],
        )
    elif mime in ("text/vtt", "application/x-subrip") or raw_path.endswith((".srt", ".vtt")):
        result.update(level="captions", text=decode(data)[:100000], tracks=[final])
    elif mime in ("text/plain", "text/markdown"):
        result.update(text=compact(decode(data))[:180000])
    elif mime in ("text/html", "application/xhtml+xml"):
        result.update(html_page(data, final))
    else:
        raise ValueError("不支持此格式")
    if not result["text"] and not result["videos"] and not result["tracks"]:
        raise ValueError("无正文")
    return result
