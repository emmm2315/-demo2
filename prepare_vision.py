"""Install optional on-device face and pose sampling; never run during a defense."""

import hashlib
import subprocess
import sys
import urllib.request
from pathlib import Path

folder = Path(__file__).resolve().parent / ".vision"
models = {
    "face_landmarker.task": {
        "url": "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
        "sha256": "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff",
        "limit": 5_000_000,
    },
    "pose_landmarker_lite.task": {
        "url": "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
        "sha256": "59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a",
        "limit": 7_000_000,
    },
}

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
    folder.mkdir(exist_ok=True)
    for name, meta in models.items():
        target = folder / name
        if target.is_file() and hashlib.sha256(target.read_bytes()).hexdigest() == meta["sha256"]:
            continue
        with urllib.request.urlopen(meta["url"], timeout=90) as response:
            data = response.read(meta["limit"])
        if len(data) >= meta["limit"] or hashlib.sha256(data).hexdigest() != meta["sha256"]:
            sys.exit(f"{name} 模型文件校验失败。")
        target.write_bytes(data)
        print(f"已校验 {name}")
    print("已安装本机人脸与 33 点人体姿态分析组件，推理无需上传画面。")
