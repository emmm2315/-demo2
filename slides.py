"""Extract slide text and make local presentation previews, without cloud conversion."""

import base64
import concurrent.futures
import io
import os
import re
import shutil
import subprocess
import tempfile
import threading
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

from PIL import Image

import booth
import ocr

OFFICE = threading.Lock()
FORMATS = ("pdf", "pptx", "docx", "txt", "md")
MAX_PAGES = 110
MAX_TEXT = 500_000


def jpeg(image):
    image.thumbnail((1440, 1080))
    buf = io.BytesIO()
    image.convert("RGB").save(buf, format="JPEG", quality=86, optimize=True)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


EXPORT = r"""
$ErrorActionPreference="Stop"
$path = [System.IO.Path]::Combine($env:DA_STUDIO_TEMP, "slides.pptx")
$presentation = $null
$app = $null
try {
  $app = New-Object -ComObject PowerPoint.Application
  $security = $app.AutomationSecurity
  $app.AutomationSecurity = 3
  try { $presentation=$app.Presentations.Open($path, -1, 0, 0) }
  finally { $app.AutomationSecurity = $security }
  $w=[double]$presentation.PageSetup.SlideWidth
  $h=[double]$presentation.PageSetup.SlideHeight
  $scale=[Math]::Min(1440/$w,1080/$h)
  for ($i=1; $i -le $presentation.Slides.Count; $i++){
    $out=[System.IO.Path]::Combine($env:DA_STUDIO_TEMP, ($i.ToString()+".jpg"))
    $presentation.Slides.Item($i).Export($out,'JPG',[int]($w*$scale),[int]($h*$scale))
  }
}
finally {
  if($null -ne $presentation) { $presentation.Close(); [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($presentation) }
  if($null -ne $app) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app) }
}
"""


def local_export(data, pages):
    if not shutil.which("powershell.exe") or os.getenv("DA_NO_OFFICE"):
        return False
    with OFFICE, tempfile.TemporaryDirectory(prefix="dal-slide-") as tmp:
        root = Path(tmp)
        (root / "slides.pptx").write_bytes(data)
        env = dict(os.environ, DA_STUDIO_TEMP=tmp)
        try:
            subprocess.run(
                ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", EXPORT],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                env=env,
                check=True,
                timeout=90,
            )
            previews = []
            for i in range(1, len(pages) + 1):
                with Image.open(root / f"{i}.jpg") as img:
                    previews.append(jpeg(img))
            for page, src in zip(pages, previews):
                page["image"] = src
            return True
        except (OSError, subprocess.SubprocessError, ValueError):
            return False


def safe_deck(z):
    # Skip Office entirely for embedded executables or linked external resources.
    if any(
        name.startswith(("ppt/embeddings/", "ppt/activeX/"))
        or (
            name.lower().endswith((".bin", ".exe"))
            and not re.fullmatch(r"ppt/printerSettings/printerSettings\d+\.bin", name)
        )
        for name in z.namelist()
    ):
        return False
    if b"macroEnabled" in z.read("[Content_Types].xml"):
        return False
    for name in z.namelist():
        if name.endswith(".rels"):
            for rel in ET.fromstring(z.read(name)):
                if rel.get("TargetMode") == "External" and not rel.get("Type", "").endswith("/hyperlink"):
                    return False
    return True


def title_of(text, default):
    for line in text.splitlines():
        value = re.sub(r"^[\s*#>·-]+", "", line.strip())
        if value:
            return value[:56]
    return default


def document(data, ext, extract, slides, paragraphs):
    """Page positions never change, including blank or image-only pages."""
    if ext not in FORMATS:
        raise ValueError("不支持这种文件。")
    pages = []
    warnings = []
    source = "text"

    def add(text, loc, image=""):
        pages.append({"loc": loc, "text": text, "title": title_of(text, loc), "image": image})

    if ext == "pptx":
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            if sum(i.file_size for i in z.infolist()) > 90000000:
                raise ValueError("解压后的演示文稿超过容量限制。")
            paths = slides(z)
            if not paths or len(paths) > MAX_PAGES:
                raise ValueError("PPT 页数应在 1 至 110 页内。")
            for num, path in enumerate(paths, 1):
                text = "\n".join(x for x in paragraphs(z.read(path)) if x)
                add(text, f"幻灯片 {num}")
            exportable = "[Content_Types].xml" in z.namelist() and safe_deck(z)
        if exportable and local_export(data, pages):
            source = "powerpoint"
        else:
            warnings.append(
                "本机未能渲染 PPT 版式，当前按原页显示提取文字。如需保留图表和版式，请同时导入 PDF。"
            )
    elif ext == "pdf":
        import pypdfium2 as pdfium

        with pdfium.PdfDocument(data) as pdf:
            if not 0 < len(pdf) <= MAX_PAGES:
                raise ValueError("PDF 页数应在 1 至 110 页内。")
            for i in range(len(pdf)):
                page = pdf[i]
                text_page = page.get_textpage()
                text = text_page.get_text_range().replace("\r", "").strip()
                text_page.close()
                scale = min(1440 / max(page.get_width(), 1), 1080 / max(page.get_height(), 1), 3.0)
                bitmap = page.render(scale=scale)
                image = jpeg(bitmap.to_pil())
                bitmap.close()
                page.close()
                add(text, f"第 {i + 1} 页", image)
        source = "pdf"
    else:
        for entry in extract(data, ext):
            add(entry["text"], entry["loc"])
    sparse = [
        i for i, p in enumerate(pages) if len(re.sub(r"\s+", "", p["text"])) < 20 and p["image"]
    ]
    ocr_ready = bool(sparse) and ocr.available()
    if ocr_ready:
        try:
            limits = booth.device_profile()["limits"]
        except Exception:  # noqa: BLE001 - retain conservative local OCR defaults
            limits = {"ocr_workers": 2, "ocr_max_pages": 24}
        workers = max(1, min(4, int(limits.get("ocr_workers", 2))))
        selected = sparse[: max(0, int(limits.get("ocr_max_pages", 24)))]

        def recognize(index):
            try:
                return index, ocr.extract_text(pages[index]["image"])
            except Exception:  # noqa: BLE001 - one bad image must not reject the document
                return index, ""

        if workers == 1:
            results = [recognize(i) for i in selected]
        else:
            with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
                results = list(pool.map(recognize, selected))
        recognized = []
        for i, text in results:
            if not text.strip():
                continue
            page = pages[i]
            page["text"] = "\n".join(value for value in (page["text"].strip(), text.strip()) if value)
            page["title"] = title_of(page["text"], page["loc"])
            page["ocr"] = True
            recognized.append(str(i + 1))
        if recognized:
            warnings.append(
                "第 " + "、".join(recognized) + " 页含图片文字，已由本机 OCR 提取（建议人工核对关键数字）。"
            )
    remaining = [i for i in sparse if len(re.sub(r"\s+", "", pages[i]["text"])) < 20]
    if remaining and not ocr_ready:
        warnings.append("仍有纯图页未提取文字，可在材料页一键安装端侧 OCR 后重新导入材料。")
    missing = [str(i + 1) for i, p in enumerate(pages) if not p["text"]]
    if missing:
        warnings.append(
            "第 "
            + "、".join(missing[:16])
            + (" 等" if len(missing) > 16 else "")
            + " 页未提取到文字，不作为文本证据。"
        )
    if not pages or not any(p["text"] or p["image"] for p in pages):
        raise ValueError("未读到页面内容。")
    if sum(len(p["text"]) for p in pages) > MAX_TEXT or sum(len(p["image"]) for p in pages) > 65_000_000:
        raise ValueError("文件内容过多，请拆分后重试。")
    return {"pages": pages, "render": source, "warnings": warnings}
