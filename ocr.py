"""Thread-safe, lazy access to the optional on-device OCR engine."""

import base64
import io
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OCR = ROOT / ".ocr"
_ENGINE = None
_LOCK = threading.Lock()


def available():
    return (OCR / "rapidocr_onnxruntime").is_dir() or (OCR / "rapidocr").is_dir()


def _engine():
    global _ENGINE
    if _ENGINE is not None:
        return _ENGINE
    with _LOCK:
        if _ENGINE is None:
            if str(OCR) not in sys.path:
                sys.path.insert(0, str(OCR))
            try:
                from rapidocr_onnxruntime import RapidOCR
            except ImportError:
                from rapidocr import RapidOCR
            _ENGINE = RapidOCR()
    return _ENGINE


def extract_text(image_source):
    try:
        if isinstance(image_source, str):
            if not image_source.startswith("data:image/") or ";base64," not in image_source:
                return ""
            image_source = base64.b64decode(image_source.split(";base64,", 1)[1])
        from PIL import Image
        import numpy as np

        if isinstance(image_source, Image.Image):
            picture = image_source.convert("RGB")
        elif isinstance(image_source, bytes):
            with Image.open(io.BytesIO(image_source)) as image:
                picture = image.convert("RGB")
        else:
            return ""
        output = _engine()(np.asarray(picture))
        lines = []
        if hasattr(output, "txts"):
            for text, score in zip(output.txts, output.scores):
                if float(score) >= 0.55 and str(text).strip():
                    lines.append(str(text).strip())
        else:
            rows = output[0] if isinstance(output, tuple) else output
            for row in rows or []:
                text, score = row[1], float(row[2])
                if score >= 0.55 and str(text).strip():
                    lines.append(str(text).strip())
        return "\n".join(lines)
    except Exception:  # noqa: BLE001 - optional OCR must never break document import
        return ""
