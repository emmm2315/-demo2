"""Opt-in, CPU-only speech recognizer for Mandarin rehearsals."""
import argparse
import hashlib
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
from pathlib import Path

import paths

ARCHIVE = "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17"
URL = f"https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/{ARCHIVE}.tar.bz2"
SHA256 = {
    "model.int8.onnx": "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
    "tokens.txt": "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
    "LICENSE": "221c6df10b0931a5629adad671ea48fb7747e034c414b6d2bfa275bc3dd4ea17",
}
VERSION = "2.0.4"


def extract_model(archive, folder):
    # Only copy verified, non-executable data. Never extract repository scripts.
    found = set()
    with tarfile.open(archive, "r|bz2") as bundle:
        for member in bundle:
            name = member.name.split("/")[-1]
            if name not in SHA256 or member.name != f"{ARCHIVE}/{name}":
                continue
            if not member.isfile() or member.size > 250_000_000 or name in found:
                raise ValueError("模型包格式无效")
            digest = hashlib.sha256()
            with bundle.extractfile(member) as src, (folder / name).open("wb") as dst:
                while chunk := src.read(1024 * 1024):
                    digest.update(chunk)
                    dst.write(chunk)
            if digest.hexdigest() != SHA256[name]:
                raise ValueError(f"{name} 校验未通过")
            found.add(name)
    if found != set(SHA256):
        raise ValueError("模型包不完整")


def install(archive=None, target=None):
    target = target or paths.engine_install_dir("sensevoice")
    if paths.sensevoice_ready_at(target):
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent, prefix="sv-") as tmp:
        stage = Path(tmp) / "engine"
        stage.mkdir()
        print("正在安装本机中文识别组件…", flush=True)
        subprocess.run(
            [sys.executable, "-m", "pip", "install", "--target", str(stage),
             "--only-binary=:all:", "--disable-pip-version-check", "--no-warn-script-location",
             "numpy>=1.26,<3", f"sherpa-onnx=={VERSION}"], check=True,
        )
        if not archive:
            print("正在下载中文语音模型…", flush=True)
            archive = Path(tmp) / "model.tar.bz2"
            with urllib.request.urlopen(URL, timeout=100) as src, archive.open("wb") as dst:
                shutil.copyfileobj(src, dst, 1024 * 1024)
        print("正在校验并加载模型…", flush=True)
        extract_model(archive, stage)
        subprocess.run(
            [sys.executable, "-B", "-c",
             "import sys; sys.path[:0]=sys.argv[1:]; import speech; speech.SenseVoice(sys.argv[1])",
             str(stage), str(paths.APP_ROOT)], check=True, timeout=90,
        )
        (stage / "ready").write_text(VERSION, encoding="ascii")
        if target.exists():
            if paths.sensevoice_ready_at(target):
                return
            if any(target.iterdir()):
                raise FileExistsError(f"目录已有其他文件，请保留备份并检查 {target}")
            target.rmdir()
        os.replace(stage, target)
    print("本机中文识别已就绪。", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--archive", type=Path, help="本地 sherpa-onnx SenseVoice INT8 压缩包")
    args = parser.parse_args()
    install(args.archive)
