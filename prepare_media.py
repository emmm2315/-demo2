"""Explicit opt-in installer for the optional local CPU speech model."""

import os
import subprocess
import sys
import urllib.request
from pathlib import Path

root = Path(__file__).resolve().parent
folder = root / ".media"
if __name__ == "__main__":
    for k, v in urllib.request.getproxies().items():
        if k in ("http", "https"):
            os.environ.setdefault(k.upper() + "_PROXY", v)
    if not all((folder / name).is_dir() for name in ("playwright", "faster_whisper", "imageio_ffmpeg")):
        subprocess.run(
            [
                sys.executable,
                "-m",
                "pip",
                "install",
                "--target",
                str(folder),
                "-r",
                str(root / "requirements-media.txt"),
                "--no-warn-script-location",
            ],
            check=True,
        )
    sys.path.insert(0, str(folder))
    os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
    os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
    from faster_whisper import WhisperModel

    WhisperModel("base", device="cpu", compute_type="int8", download_root=str(folder / "models"))
    print("本地语音模型加载成功。公开播放器取样还需要 Microsoft Edge。")
