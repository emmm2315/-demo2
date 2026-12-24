"""A bounded evidence-seeking loop. Only the model chooses domain, routes and follow-ups."""

from __future__ import annotations

import math
import re
import urllib.parse as urlparse
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from difflib import SequenceMatcher
from http.client import HTTPException

from . import media
from .provider import Model, ResearchError, Stopped, object_schema
from .sources import clean_url, compact, fingerprint, read_page, readable_error, search

LOOKUP = object_schema(channel=("web", "video", "repository"), query="string")
NETWORK_ERRORS = (OSError, ValueError, HTTPException, UnicodeError, EOFError)
DISCOVER = object_schema(
    brief="string",
    angles=["string"],
    anchors=["string"],
    sources=[object_schema(url="string", title="string", purpose="string")],
    lookups=[LOOKUP],
)
DEEPEN = object_schema(
    gaps=["string"], picks=[object_schema(id="string", purpose="string")], lookups=[LOOKUP]
)
FINDING = object_schema(
    title="string",
    source="string",
    quote="string",
    fact="string",
    project_quote="string",
    relevance="string",
    action="string",
    test="string",
    question="string",
    hint="string",
    priority=("high", "medium", "low"),
)
FOLLOW = object_schema(source="string", reason="string", signal="string")
REPORT = object_schema(
    summary="string", findings=[FINDING], watch=[FOLLOW], limitations=["string"], next_goal="string"
)

DISCOVERY = """你负责从零发现证据。按目标与项目材料确定要查的事实、未知内容和可迁移做法，输出 brief 和 2–4 个 angles。
anchors 填写 2–5 个本次研究独有的公开实体名或精确短语，第一项为目标的完整正式名称，第二项为不带日期、
地域修饰和届次的常用核心名。不要添加搜索语法、泛词，如“演示”。这些名称会用于发现更多来源。
如果有联网搜索工具，必须立即进行真实检索。换关键词或语言交叉搜索，沿可信原始来源新发现的组织、事件、项目、
作品名称继续查，不要只搜题目。最多使用 8 次检索或打开。sources 给出 6–9 个实际检索到的不同原始链接，
保留完整 URL，并写明各自需要核实什么。不得提供自行猜测的链接或搜索结果页。没有可用工具时 sources 置空。
lookups 是希望系统继续执行的 2–4 个新查询，可以查 web（通用搜索）、video（中文视频站内搜索）或
repository（公开代码仓库搜索）。只选与目标有关的通道。目标若涉及媒体，必须用 video 通道，
优先安排两次不同专名短查询，不要带引号和 OR，视频平台每个查询只填一个独特名称。若找不到目标内容，要查活动报道、团队原始资料和相关作品等旁证，
区分原始材料与二手报道。不得输出研究结论。"""

EXPLORE = """你已拿到第一轮检索和阅读结果。根据新出现的人名以外的公开实体、项目名、遗漏的观点、
相互矛盾的数据或来源线索，决定还需要验证什么。优先填写 2–4 个不同于已查关键词的 lookups，
尤其要尝试复用新发现的专名做更精确的搜索。挑选最多 6 个最值得深入阅读或追踪的未读候选 id，
picks 仅使用输入 candidates 的 id，每条说明要核实的事实。若有媒体目标，优先挑选相关播放器页、
公开实录、音视频、可供验证的侧面材料，并注明局限。去掉不属于目标事件的相似名称和无关链接。
视频平台查询只用单一专名，不要用带引号的长查询。将 picks 按学习价值从高到低排序，优先选择能提供实际操作、
具体评测和可核验证据的内容。低信息量的宣传、报名、预告和同名的无关视频不要占用前两个位置。
如果没有完全符合目标的原片，选直接相关的公开视频，
明确素材类别，只学习可迁移的现场操作。对第二轮要深入的作品，考虑检索作品仓库或团队讲稿。
不为凑数而选。必要时 gaps 里指出还缺的证据。"""

ANALYSE = """基于本次已读证据给出可执行结论，严禁使用自己的记忆或未给出的网页内容补足来源。
写 3–6 条真正有用且互不重复的 findings，优先追求可执行、有反例、能改变项目决策，宁可少。
每条 source 必须是所给证据块 id（如 S2.1），quote 必须逐字摘自该块 text，中文 8–42 个字符，英文 6–18 个单词，
保持数字、顺序、标点与空格，不要引号或省略号。fact 只能陈述引文能支持的事实，不能把讲稿当实际执行、
把项目自述当独立验证或把成功归因于单个动作。项目材料里的计划不可当已经完成。
project_quote 逐字摘自项目材料连续 6–66 字，relevance 写出对这个具体片段的影响、适用条件或缺口。
action 给一个可以当场操作的改进，test 给出对照方法、预期现象和失败信号，含数字的建议标为建议。
question 是针对本项目的新问题，不能声称他人真实问过。hint 说明如何准备可核验回答。不要列空泛口号。
对用户要求的视频或音频，只有 captions/sample 才可引用时间码内内容；page、pdf 只支持文字事实，
如有 sample 证据，优先从中选择至少一项可复查的画面或发言，说明具体操作如何迁移。抽样不代表完整观看，
语音可能识别错误，不能把其他阶段、其他活动或宣传片当作正式现场。没有观看时严禁说看过。
此前已有独立联网发现和读取阶段，本次是证据分析。limitations 只列具体证据缺口，不要代替整个系统描述工具调用。
summary 为一段凝练、直接可执行的结论。
为值得持续关注的已读来源选择最多 4 条 watch，source 用对应证据块 id，reason 说明为什么值得跟踪，
signal 写出什么变化才值得重新分析。next_goal 为从本轮证据引出的下一项研究任务。"""


def terms(s):
    groups = re.findall(r"[a-z0-9]{2,}|[\u4e00-\u9fff]+", str(s).lower())
    return {
        w
        for group in groups
        for w in ([group] if group.isascii() else [group[i : i + 2] for i in range(len(group) - 1)])
    }


def canonical(url):
    p = urlparse.urlsplit(url)
    return (
        (p.hostname or "").removeprefix("www.") + p.path.rstrip("/") + ("?" + p.query if p.query else "")
    )


def windows(text, keywords, amount=3):
    """Pick non-overlapping passages with evidence diversity, preserving verbatim offsets."""
    if not text:
        return []
    starts = list(range(0, len(text), 580))
    covered = set()
    selected = []
    options = []
    for pos in starts:
        piece = text[pos : pos + 730]
        words = terms(piece) & keywords
        options.append((pos, piece, words))
    for _ in range(amount):
        if not options:
            break
        best = max(options, key=lambda x: len(x[2] - covered) + len(x[2]) * 0.18 + int(x[0] == 0) * 2)
        options.remove(best)
        covered.update(best[2])
        if len(best[1]) > 7:
            selected.append(best)
    return [(p, s) for p, s, _ in sorted(selected)]


def site(url):
    return urlparse.urlsplit(url).hostname or ""


def affinity(title, anchors):
    """Ignore query operator syntax. Prefer distinctive contiguous entity matches
    over incidental matches among isolated, individually common words."""
    normalized = re.sub(r"\W", "", title.lower())
    best = 0
    for word in anchors:
        target = re.sub(r"\W", "", word.lower())
        if len(target) < 3:
            continue
        n = SequenceMatcher(None, normalized, target, autojunk=False).find_longest_match().size
        if n >= min(5, len(target)) and n >= 0.60 * len(target):
            best = max(best, n / len(target) + n / 12)
    return best


def safe_query(raw, project):
    query = compact(raw)[:100]
    if not query or re.search(
        r"(@|https?://|[\d -]{11,}|(?:token|secret|[a-z0-9]{24})\b)", query, re.IGNORECASE
    ):
        return ""
    if len(query) >= 26 and query in project:
        return ""
    return query


def label_at(n):
    return f"{n // 3600:02d}:{n // 60 % 60:02d}:{n % 60:02d}"


def digest(page):
    raw = page["text"] or page["title"]
    return fingerprint(compact(raw))


class Research:
    def __init__(self, goal, material, task, event, cancel, model=None):
        self.goal = goal
        self.material = material
        self.task = task
        self.event = event
        self.cancel = cancel
        self.model = model or Model(event, cancel)
        self.pool = {}
        self.attempted = set()
        self.read = {}
        self.blocks = {}
        self.seen_text = set()
        self.queries = set()
        self.watch_queries = []
        self.keys = terms(goal)
        self.media_count = 0
        self.media_tried = 0
        self.anchors = []
        self.gaps = []
        self.brief = ""

    def check(self):
        if self.cancel.is_set():
            raise Stopped()

    def add(self, url, title, via, kind, description="", purpose=""):
        url = clean_url(url)
        if not url or len(self.pool) >= 480:
            return
        if re.search(
            r"\.(?:png|jpg|svg|jpeg|webp|exe|dmg|zip|tar|apk|gz|rar|7z)$",
            urlparse.urlsplit(url).path,
            re.IGNORECASE,
        ):
            return
        key = canonical(url)
        existing = self.pool.get(key)
        if existing:
            if purpose:
                existing["purpose"] = purpose[:200]
            if kind == "video":
                existing["kind"] = kind
            return existing
        candidate = {
            "id": "C" + str(len(self.pool) + 1),
            "url": url,
            "title": compact(title)[:155] or site(url),
            "via": compact(via)[:150],
            "kind": kind,
            "snippet": compact(description)[:260],
            "purpose": compact(purpose)[:200],
        }
        self.pool[key] = candidate
        return candidate

    def lookup(self, lookups):
        jobs = []
        for item in lookups[:5]:
            query = safe_query(item.get("query", ""), self.material)
            ch = item.get("channel")
            if ch in ("web", "video", "repository") and query and (ch, query) not in self.queries:
                self.queries.add((ch, query))
                jobs.append((ch, query))

        def poll(ch, q):
            try:
                results = search(ch, q)
                if not results and ch == "web":
                    return search("bing", q), "", "bing"
                return results, "", ch
            except NETWORK_ERRORS as exc:
                if ch == "web":
                    try:
                        return search("bing", q), "", "bing"
                    except NETWORK_ERRORS as secondary:
                        return [], readable_error(secondary), "bing"
                return [], readable_error(exc), ch

        with ThreadPoolExecutor(max_workers=3) as workers:
            requests = [workers.submit(poll, ch, q) for ch, q in jobs]
            for (ch, q), request in zip(jobs, requests):
                self.check()
                rows, error, actual = request.result()
                self.event("search", q, channel=ch, count=len(rows), error=error)
                found = []
                for title, url, desc in rows:
                    row = self.add(url, title, q, ch, desc)
                    if row:
                        found.append(row["url"])
                if found:
                    self.watch_queries.append({"channel": actual, "query": q, "urls": found})

    def candidates(self, limit, *, require_match=False):
        """Greedy marginal-coverage ranking penalises redundant hits and dominant hosts."""
        pool = []
        for row in self.pool.values():
            if row["id"] in self.attempted:
                continue
            text = terms(row["title"] + " " + row["snippet"])
            match = text & self.keys
            concrete = terms(row["title"])
            weight = affinity(row["title"], self.anchors)
            if row["kind"] == "video" and not weight and not row["purpose"]:
                continue
            if (
                require_match
                and not weight
                and not row["purpose"]
                and (
                    len(match) < 2
                    or not concrete.intersection(self.keys)
                    or row["kind"] != "link"
                    and len(terms(row["via"]) & text) < 2
                )
            ):
                continue
            pool.append((row, match, weight, len(text)))
        chosen = []
        hosts = {}
        covered = set()
        while pool and len(chosen) < limit:

            def value(entry):
                r, m, t, length = entry
                weight = (len(m - covered) + 0.3 * len(m)) / math.sqrt(6 + length)
                return (weight + 1.6 * bool(r["purpose"]) + 0.55 * t + 0.06 * (r["kind"] == "link")) / (
                    1 + 0.55 * hosts.get(site(r["url"]), 0)
                )

            entry = max(pool, key=value)
            pool.remove(entry)
            r, m, _, _ = entry
            chosen.append(r)
            covered.update(m)
            hosts[site(r["url"])] = hosts.get(site(r["url"]), 0) + 1
        return chosen

    def collect(self, rows):
        chosen = []
        for row in rows:
            if row and row["id"] not in self.attempted and len(self.attempted) < 22:
                self.attempted.add(row["id"])
                chosen.append(row)

        def fetch(row):
            try:
                return read_page(row["url"]), ""
            except Exception as exc:  # noqa: BLE001 - isolate a failed third-party PDF/HTML decoder
                return None, readable_error(exc)

        with ThreadPoolExecutor(max_workers=5) as workers:
            jobs = [workers.submit(fetch, x) for x in chosen]
            pending_media = []
            for row, job in zip(chosen, jobs):
                self.check()
                page, error = job.result()
                if error:
                    row["status"] = "unavailable"
                    self.event("skip", row["title"], url=row["url"], reason=error)
                    continue
                media_info = self.index(row, page, defer_media=True)
                if media_info and len(pending_media) < 3 - self.media_count:
                    pending_media.append(media_info)
        if pending_media:
            with ThreadPoolExecutor(max_workers=2) as workers:
                jobs = [workers.submit(self.sample_media, *item) for item in pending_media]
                for item, job in zip(pending_media, jobs):
                    self.check()
                    timed = job.result()
                    self.finish_media(*item, timed)

    def index(self, row, page, defer_media=False):
        checksum = digest(page)
        if checksum in self.seen_text and page["text"]:
            row["status"] = "duplicate"
            self.event("skip", row["title"], url=row["url"], reason="内容重复")
            return None
        self.seen_text.add(checksum)
        level = page["level"]
        sid = "S" + str(len(self.read) + 1)
        article = page["text"]
        info = {
            "id": sid,
            "url": page["url"],
            "title": page["title"] or row["title"],
            "via": row["via"],
            "purpose": row["purpose"],
            "level": level,
            "digest": checksum,
            "size": len(article),
            "quotes": [],
        }
        pending = None
        timed = None
        if (
            (page["videos"] or page["tracks"] or level == "metadata")
            and self.media_count < 3
            and self.media_tried < 4
        ):
            self.media_tried += 1
            if defer_media:
                pending = (sid, row, page)
            else:
                self.event("media", "尝试读取媒体 · " + info["title"][:95], url=page["url"])
                timed = media.sample(page, self.event, self.cancel, self.model)
        self.check()
        self.read[sid] = info
        row["status"] = info["level"]
        # Expose outbound links only as candidates. A link or title is not evidence.
        links = sorted(page["links"], key=lambda x: len(terms(x[0]) & self.keys), reverse=True)
        for name, link in links[:22]:
            self.add(link, name, sid, "link")
        pieces = []
        if level in ("page", "pdf") and len(article) >= 48:
            for offset, part in windows(article, self.keys):
                pieces.append((part, level, offset, None))
        for i, (piece, kind, offset, at) in enumerate(pieces, 1):
            block = {"id": f"{sid}.{i}", "level": kind, "text": piece, "offset": offset}
            if at is not None:
                block["at"] = at
            self.blocks[block["id"]] = block
            info["quotes"].append(block["id"])
        if not pieces and not timed:
            info["level"] = "metadata"
        self.event("read", info["title"], url=info["url"], id=sid, level=info["level"], size=len(article))
        if timed:
            self.finish_media(sid, row, page, timed)
        return pending

    def sample_media(self, sid, row, page):
        self.check()
        info = self.read[sid]
        self.event("media", "尝试读取媒体 · " + info["title"][:95], url=page["url"])
        timed = media.sample(page, self.event, self.cancel, self.model)
        self.check()
        return timed

    def finish_media(self, sid, row, page, timed):
        if not timed:
            return
        info = self.read[sid]
        self.media_count += 1
        info["level"] = timed[0]
        info["segments"] = len(timed[1])
        row["status"] = info["level"]
        segments = sorted(timed[1], key=lambda s: len(terms(s["text"]) & self.keys), reverse=True)
        for seg in sorted(segments[:40], key=lambda s: s["at"]):
            i = len(info["quotes"]) + 1
            block = {
                "id": f"{sid}.{i}",
                "level": timed[0],
                "text": seg["text"],
                "offset": 0,
                "at": seg["at"],
            }
            self.blocks[block["id"]] = block
            info["quotes"].append(block["id"])

    def context(self):
        return {
            "date": date.today().isoformat(),
            "goal": self.goal,
            "use": self.task,
            "material": self.material,
        }

    def discover(self):
        self.event("phase", "分析目标并自主检索公开来源", stage=1)
        plan = self.model.ask(DISCOVERY, self.context(), DISCOVER, web=True)
        self.check()
        self.brief = compact(plan["brief"])[:550]
        self.anchors = [compact(a)[:55] for a in plan["anchors"][:5] if len(compact(a)) >= 3]
        self.event("plan", self.brief, angles=plan["angles"][:5])
        self.keys.update(terms(" ".join(plan["angles"]) + " " + self.brief))
        recommended = []
        for item in plan["sources"][:9]:
            # A proposed URL alone is not proof. It must pass independent retrieval.
            recommended.append(
                self.add(item["url"], item["title"], "研究模型选取", "web", purpose=item["purpose"])
            )
        for hit in self.model.observations[:95]:
            self.add(hit["url"], hit["title"], hit["via"], "web", hit["snippet"])
        lookups = list(plan["lookups"])
        if any(x["channel"] == "video" for x in lookups):
            lookups = (
                [{"channel": "video", "query": q} for q in self.anchors[:2]]
                + [v for v in lookups if v["channel"] != "video"]
                + [v for v in lookups if v["channel"] == "video"]
            )
        self.lookup(lookups)
        self.event("phase", "读取正文、提取媒体证据和新线索", stage=2)
        # Defer player sampling until the research model has seen the titles.
        initial = [
            x
            for x in self.candidates(18, require_match=True)
            if x not in recommended and x["kind"] != "video"
        ]
        self.collect((recommended + initial)[:10])
        if not self.pool:
            raise ResearchError("本轮没有取得可用检索结果，未生成参考答案。")
        self.event("phase", "从新出现的线索选择第二轮研究方向", stage=3)
        short_list = self.candidates(52)
        # Reserve room for video hits and links that were not returned by a web search.
        for kind in ("video", "link", "repository"):
            for row in [
                r for r in self.pool.values() if r["kind"] == kind and r["id"] not in self.attempted
            ][:9]:
                if row not in short_list:
                    short_list.append(row)
        pieces = [
            {
                "id": s["id"],
                "title": s["title"],
                "level": s["level"],
                "excerpt": " … ".join(self.blocks[b]["text"][:390] for b in s["quotes"][:2]),
            }
            for s in self.read.values()
        ]
        steer = self.model.ask(
            EXPLORE,
            {
                **self.context(),
                "read": pieces,
                "candidates": short_list,
                "prior_queries": sorted(self.queries),
            },
            DEEPEN,
        )
        self.gaps = [compact(x)[:200] for x in steer["gaps"][:4]]
        self.event("plan", "第二轮重点", angles=self.gaps)
        picked = []
        for item in steer["picks"][:6]:
            row = next((x for x in short_list if x["id"] == item["id"]), None)
            if row:
                row["purpose"] = compact(item["purpose"])[:200]
                picked.append(row)
        before = set(self.pool)
        self.anchors.extend(
            safe_query(l["query"], self.material)
            for l in steer["lookups"]
            if l.get("channel") == "video" and len(l["query"]) < 22
        )
        self.keys.update(terms(" ".join(self.gaps)))
        with ThreadPoolExecutor(max_workers=2) as workers:
            lookups = workers.submit(self.lookup, steer["lookups"])
            reading = workers.submit(self.collect, picked)
            self.check()
            lookups.result()
            reading.result()
        new = [r for r in self.candidates(55, require_match=True) if canonical(r["url"]) not in before]
        videos = [x for x in self.candidates(65, require_match=True) if x["kind"] == "video"]
        prioritized = list(
            dict.fromkeys(
                x["id"] for x in picked + videos[:3] + new + self.candidates(12, require_match=True)
            )
        )
        index = {r["id"]: r for r in self.pool.values()}
        self.collect([index[i] for i in prioritized[:12]])
        if not self.blocks:
            raise ResearchError("只有链接或简介，没有可引用的正文或转录。可换角度继续。")

    def match(self, raw):
        block = self.blocks.get(raw.get("source"))
        if not block:
            return None
        quote = compact(raw.get("quote", "")).strip('“”"「」')
        own = compact(raw.get("project_quote", "")).strip('“”"「」')
        if not 6 <= len(quote) <= 130 or not 5 <= len(own) <= 120:
            return None
        if quote not in compact(block["text"]) or own not in compact(self.material):
            return None
        if len(quote.split()) > 24 and not re.search(r"[\u4e00-\u9fff]", quote):
            return None
        source = self.read[block["id"].split(".")[0]]
        fields = {
            k: compact(raw.get(k, ""))[:520]
            for k in ("title", "fact", "relevance", "action", "test", "question", "hint", "priority")
        }
        if not all(fields.values()):
            return None
        fields.update(
            quote=quote,
            project_quote=own,
            source=source["id"],
            url=source["url"],
            publisher=source["title"],
            level=block["level"],
            at=block.get("at"),
            block=block["id"],
        )
        return fields

    def analyse(self):
        self.event("phase", "对照项目材料生成建议，逐字核验两侧引用", stage=4)
        context = {
            **self.context(),
            "unknown": self.gaps,
            "evidence": [
                {"title": s["title"], "blocks": [self.blocks[i] for i in s["quotes"]]}
                for s in self.read.values()
                if s["quotes"]
            ],
        }
        data = self.model.ask(ANALYSE, context, REPORT)
        self.check()
        findings = []
        seen = set()

        def accept(items):
            for raw in items[:8]:
                result = self.match(raw)
                if result and result["question"] not in seen:
                    findings.append(result)
                    seen.add(result["question"])

        accept(data["findings"])
        omitted = len(data["findings"]) - len(findings)
        if omitted:
            self.event("notice", f"有 {omitted} 条建议的引文或结构未通过核对，已拦截。")
        if len(findings) < 2 and len(self.model.uses) < 7 and omitted:
            self.event("phase", "返回证据重新定位未通过的引文", stage=4)
            retry = self.model.ask(
                ANALYSE
                + "\n先前未通过逐字核验。原文引文和项目片段必须从输入逐字复制，不可自行改写或省略。",
                context,
                REPORT,
            )
            accept(retry["findings"])
            if findings:
                data = retry
        if not findings:
            raise ResearchError("没有建议通过原文和项目材料双重核验，已保留来源，未加入题库。")
        # Unverified summaries cannot carry conclusions that their sources did not pass.
        summary = data["summary"] if not omitted else "；".join(x["title"] for x in findings[:3])
        watches = []
        for row in data.get("watch", []):
            sid = row["source"].split(".")[0]
            src = self.read.get(sid)
            if not src or not src["quotes"] or any(w["source"] == sid for w in watches):
                continue
            watches.append(
                {
                    "source": sid,
                    "url": src["url"],
                    "title": src["title"],
                    "reason": row["reason"][:210],
                    "signal": row["signal"][:240],
                    "digest": src["digest"],
                    "state": "baseline",
                }
            )
            if len(watches) >= 4:
                break
        # Follow distinct query paths, including later angles discovered in the work.
        ranked_queries = sorted(
            self.watch_queries, key=lambda q: -sum(1 for s in self.read.values() if s["url"] in q["urls"])
        )
        for w in ranked_queries[:4]:
            watches.append(
                {
                    **w,
                    "reason": "继续发现新的公开资料",
                    "signal": self.goal[:180],
                    "title": w["query"],
                    "state": "baseline",
                }
            )
        return {
            "summary": summary[:650],
            "findings": findings[:8],
            "watches": watches,
            "limitations": [compact(x)[:330] for x in data["limitations"][:5]],
            "next_goal": compact(data["next_goal"])[:320],
        }

    def evidence(self):
        return {
            "sources": list(self.read.values()),
            "blocks": self.blocks,
            "candidates": [
                x
                for x in self.pool.values()
                if x.get("status") in ("unavailable", "duplicate") or x["id"] not in self.attempted
            ],
            "counts": {
                "candidates": len(self.pool),
                "attempted": len(self.attempted),
                "reads": len(self.read),
                "media": self.media_count,
                "model_calls": len(self.model.uses),
            },
            "usage": self.model.uses,
            "brief": self.brief,
        }

    def run(self):
        self.discover()
        result = self.analyse()
        return {**self.evidence(), **result}


def check_watch(row):
    """Return changes without spending model tokens. Failed probes preserve the last good baseline."""
    updated = dict(row)
    try:
        if "query" in row:
            results = search(row["channel"], row["query"])
            found = [clean_url(url) for _, url, _ in results if clean_url(url)]
            if not found:
                raise ValueError("empty")
            known = set(row["urls"])
            delta = [x for x in found if x not in known]
            updated["urls"] = list(dict.fromkeys(found + row["urls"]))[:160]
            updated["delta"] = delta[:10]
            updated["changes"] = [
                {"title": compact(title)[:160], "text": compact(body)[:350], "url": clean_url(url)}
                for title, url, body in results
                if clean_url(url) in delta
            ][:6]
            changed = bool(delta)
        else:
            page = read_page(row["url"])
            checksum = digest(page)
            changed = checksum != row["digest"]
            updated["digest"] = checksum
            updated["changes"] = (
                [
                    {"title": row["title"], "url": row["url"], "text": s}
                    for _, s in windows(page["text"], terms(row["signal"]), 2)
                ]
                if changed
                else []
            )
        updated["state"] = "changed" if changed else "same"
        updated.pop("error", None)
    except Exception as exc:  # noqa: BLE001 - an individual probe failure must preserve the baseline
        updated.update(state="failed", error=readable_error(exc))
    return updated


def consider_changes(job, watches, model):
    """Require a new, attributable quote before a raw change can become a lead."""
    evidence = {}
    for i, w in enumerate(watches):
        if w["state"] != "changed":
            continue
        for k, delta in enumerate(w.get("changes", [])):
            evidence[f"W{i}.{k}"] = {**delta, "signal": w["signal"]}
    if not evidence:
        return []
    schema = object_schema(
        leads=[object_schema(id="string", quote="string", why="string", goal="string")]
    )
    response = model.ask(
        "对照目标、已有结论与当前变化，选出 0–3 条真正值得跟进的新线索。"
        "忽略广告、换序、重复内容和无关变化。标题和摘要仅是线索，不算事实。每条使用变化的 id，"
        "quote 逐字复制标题或原文 5–42 个字，why 说明哪项旧判断值得重新核实，goal 给出具体跟进目标。",
        {"goal": job["goal"], "prior": job["summary"], "changes": evidence},
        schema,
    )
    result = []
    for item in response.get("leads", [])[:3]:
        ref = evidence.get(item.get("id"))
        quote = compact(item.get("quote", ""))
        if ref and 5 <= len(quote) <= 120 and (quote in ref["title"] or quote in ref["text"]):
            result.append(
                {
                    "quote": quote,
                    "url": ref["url"],
                    "why": compact(item["why"])[:280],
                    "goal": compact(item["goal"])[:480],
                }
            )
    return result
