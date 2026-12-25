"""Install and initialize the local RapidOCR runtime."""

import subprocess
import sys

import paths

ROOT = paths.APP_ROOT
OCR = paths.engine_install_dir("ocr")


def install(package, module):
    subprocess.check_call(
        [sys.executable, "-m", "pip", "install", "--target", str(OCR), package],
        cwd=str(ROOT),
    )
    # The packaged interpreter is isolated and ignores PYTHONPATH, so the child adds the folder itself.
    subprocess.check_call(
        [
            sys.executable,
            "-B",
            "-c",
            f"import sys; sys.path.insert(0, {str(OCR)!r}); from {module} import RapidOCR; "
            "RapidOCR(); print('RapidOCR ready')",
        ],
        cwd=str(ROOT),
    )


if __name__ == "__main__":
    try:
        install("rapidocr-onnxruntime", "rapidocr_onnxruntime")
    except (OSError, subprocess.SubprocessError):
        install("rapidocr", "rapidocr")
