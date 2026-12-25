"""Explicit opt-in installer for the optional local CPU speech model."""

import os
import subprocess
import sys
import urllib.request

import paths

root = paths.APP_ROOT
folder = paths.engine_install_dir("media")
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

    def load_model():
        return WhisperModel(
            "Systran/faster-whisper-base",
            device="cpu",
            compute_type="int8",
            download_root=str(folder / "models"),
        )

    try:
        load_model()
    except Exception:
        if os.environ.get("HF_ENDPOINT"):
            raise
        os.environ["HF_ENDPOINT"] = "https://hf-mirror.com"
        import huggingface_hub.constants as hf_constants

        hf_constants.HF_ENDPOINT = os.environ["HF_ENDPOINT"]
        hf_constants.ENDPOINT = os.environ["HF_ENDPOINT"]
        load_model()
    print("本地语音模型加载成功。公开播放器取样还需要 Microsoft Edge。")
