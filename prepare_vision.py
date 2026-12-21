"""Optional local frame sampling. Install explicitly, never during a defense."""

import hashlib
import subprocess
import sys
import urllib.request
from pathlib import Path

folder = Path(__file__).resolve().parent / ".vision"
source = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task"
if __name__ == "__main__":
    if not (folder / "mediapipe").is_dir() or not (folder / "av").is_dir():
        subprocess.run(
            [
                sys.executable,
                "-m",
                "pip",
                "install",
                "--target",
                str(folder),
                "mediapipe>=0.10.30,<0.11",
                "av>=13",
            ],
            check=True,
        )
    with urllib.request.urlopen(source, timeout=90) as response:
        data = response.read(5_000_000)
    if (
        hashlib.sha256(data).hexdigest()
        != "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff"
    ):
        sys.exit("模型文件校验失败。")
    (folder / "face_landmarker.task").write_bytes(data)
    print("已安装本地画面分析组件。")
