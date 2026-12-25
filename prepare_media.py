"""Explicit opt-in installer for the optional local CPU speech model."""

import os
import re
import subprocess
import sys
import time
import urllib.request

import paths

root = paths.APP_ROOT
folder = paths.engine_install_dir("media")


def use_mirror():
    """Point an already imported huggingface_hub at hf-mirror.com. Returns False when an
    endpoint was configured explicitly."""
    if os.environ.get("HF_ENDPOINT"):
        return False
    mirror = os.environ["HF_ENDPOINT"] = "https://hf-mirror.com"
    import huggingface_hub.constants as hf_constants

    # The API endpoint is read when a request is made; the resolve-URL template is frozen at import.
    hf_constants.HF_ENDPOINT = hf_constants.ENDPOINT = mirror
    hf_constants.HUGGINGFACE_CO_URL_TEMPLATE = mirror + "/{repo_id}/resolve/{revision}/{filename}"
    return True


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

    retries = 3
    for attempt in range(1, retries + 2):
        try:
            load_model()
            break
        except Exception as exc:  # noqa: BLE001 - Hub, mirror and pip raise different network errors
            if attempt == 1 and use_mirror():
                print("默认模型源连不上，改用镜像 hf-mirror.com 重试。", flush=True)
            elif attempt <= retries:
                # Both hosts now and then answer 429 or time out; the next try usually gets through.
                retry_after = re.search(r"Retry after (\d+) seconds", str(exc))
                wait = min(90, max(10, int(retry_after[1]) + 2)) if retry_after else 20
                print(f"模型下载未完成，{wait} 秒后重试。", flush=True)
                time.sleep(wait)
            else:
                raise
    print("本地语音模型加载成功。公开播放器取样还需要 Microsoft Edge。")
