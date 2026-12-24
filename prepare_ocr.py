"""Install and initialize the local RapidOCR runtime."""

import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OCR = ROOT / ".ocr"


def install(package, module):
    subprocess.check_call(
        [sys.executable, "-m", "pip", "install", "--target", str(OCR), package],
        cwd=str(ROOT),
    )
    env = dict(os.environ)
    env["PYTHONPATH"] = str(OCR) + os.pathsep + env.get("PYTHONPATH", "")
    subprocess.check_call(
        [
            sys.executable,
            "-B",
            "-c",
            f"from {module} import RapidOCR; RapidOCR(); print('RapidOCR ready')",
        ],
        cwd=str(ROOT),
        env=env,
    )


if __name__ == "__main__":
    try:
        install("rapidocr-onnxruntime", "rapidocr_onnxruntime")
    except (OSError, subprocess.SubprocessError):
        install("rapidocr", "rapidocr")
