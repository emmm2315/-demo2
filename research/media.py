"""Analyse explicitly public tracks and bounded media. Never reconstruct player URLs."""

from __future__ import annotations

import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import paths

from .provider import ResearchError, Stopped, object_schema
from .sources import compact, decode, get

HOME = paths.media_dir()
MODEL_DIR = HOME / "models"


def media_home():
    return paths.media_dir()


def model_path():
    configured = os.environ.get("RESEARCH_ASR_MODEL")
    if configured:
        return Path(configured)
    choices = sorted((media_home() / "models").glob("models--*/snapshots/*/model.bin"))
    return choices[0].parent if choices else None


def ready():
    path = model_path()
    home = media_home()
    return bool(
        path
        and path.is_dir()
        and ((home / "faster_whisper").is_dir() or importlib.util.find_spec("faster_whisper"))
    )


def parse_tracks(text):
    rows = []
    for group in re.split(r"\n[ \t]*\n", text.replace("\r", "")):
        lines = group.splitlines()
        for pos, line in enumerate(lines):
            match = re.match(r"(?:(\d+):)?(\d\d):(\d\d)(?:[.,]\d+)?\s*-->", line)
            if not match:
                continue
            h, m, s = match.groups()
            body = compact(re.sub(r"<[^>]+>", "", " ".join(lines[pos + 1 :])))
            if body and int(m) < 60 and int(s) < 60:
                rows.append({"at": int(h or 0) * 3600 + int(m) * 60 + int(s), "text": body[:600]})
            break
    return rows[:2000]


def sample(page, event, cancel, model):
    """Return timestamped observations. An inaccessible player stays metadata."""
    for track in page["tracks"][:2]:
        try:
            rows = parse_tracks(decode(get(track, limit=1500000, media=True)[0]))
            if rows:
                event("media", f"读取公开字幕，得到 {len(rows)} 段。")
                return "captions", rows
        except (OSError, ValueError):
            continue
    if not ready():
        return None
    if HOME.is_dir() and str(HOME) not in sys.path:
        sys.path.append(str(HOME))
    if page["level"] == "metadata" and page["url"].startswith("https://") and model.provider == "codex":
        try:
            from .player import sample_player

            with tempfile.TemporaryDirectory(prefix="playback-") as temp:
                event("media", "检查公开播放器能否正常播放，尝试抽取分段证据。")
                frames, clips = sample_player(page["url"], Path(temp), cancel)
                rows = []
                for begin, audio in clips:
                    if cancel.is_set():
                        raise Stopped()
                    try:
                        snippets, _ = analyse(audio, cancel, audio_only=True)
                        rows.extend({"at": s["at"] + begin, "text": s["text"]} for s in snippets)
                    except Stopped:
                        raise
                    except (OSError, ImportError, ValueError, subprocess.SubprocessError):
                        event("notice", "播放器音频未转录，保留可用的画面。")
                return describe(rows, frames, event, model)
        except Stopped:
            raise
        except Exception:  # noqa: BLE001 - optional browser provider can fail during platform launch
            event("notice", "没有可读取的公开播放器片段，未将标题作为内容。")
    for src in page["videos"][:2]:
        if cancel.is_set():
            raise Stopped()
        try:
            data, mime, _ = get(src, limit=75_000_000, timeout=18, media=True)
            if not mime.startswith(("video/", "audio/")) and mime != "application/octet-stream":
                continue
            with tempfile.TemporaryDirectory(prefix="media-check-") as temp:
                file = Path(temp) / "clip"
                file.write_bytes(data)
                del data
                event("media", "已定位公开媒体，正在本机转录前 6 分钟以内的音频。")
                rows, frames = analyse(file, cancel)
                return describe(rows, frames, event, model)
        except Stopped:
            raise
        except (OSError, ImportError, ValueError, RuntimeError, subprocess.SubprocessError):
            event("notice", "媒体无法在大小或时间限制内解码，保留原文和来源等级。")
    return None


def describe(rows, frames, event, model):
    if frames and model.provider == "codex":
        try:
            observation = model.ask(
                "图片按输入顺序来自同一公开媒体的抽帧。只转录画面中可读的标题和可直接观察的操作，"
                "不要根据画面猜测语音、人物身份或获奖结果。每帧不超过70字。跳过无法辨认的帧。",
                {"seconds": [i for i, _ in frames]},
                object_schema(frames=[object_schema(at="integer", text="string")]),
                images=[path for _, path in frames],
            )
            for record in observation.get("frames", []):
                if record.get("at") in {i for i, _ in frames} and record.get("text"):
                    rows.append({"at": int(record["at"]), "text": "抽帧观察：" + record["text"][:110]})
        except Stopped:
            raise
        except (OSError, ValueError, TypeError, ResearchError, subprocess.SubprocessError):
            event("notice", "抽帧分析不可用，保留已完成的转录。")
    if rows:
        event("media", f"得到 {len(rows)} 条带时间点的画面或语音记录，未覆盖整段。")
        return "sample", sorted(rows, key=lambda r: r["at"])
    return None


def analyse(file, cancel, audio_only=False):
    # Decode untrusted input with no network protocols. Transcribe only the
    # generated WAV, in a separate process to free the model and its libraries.
    if HOME.is_dir() and str(HOME) not in sys.path:
        sys.path.append(str(HOME))
    import imageio_ffmpeg

    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    base = [
        ffmpeg,
        "-nostdin",
        "-loglevel",
        "error",
        "-protocol_whitelist",
        "file,pipe",
        "-format_whitelist",
        "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mp3,ogg,wav,flac,aac",
        "-i",
        str(file),
    ]
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)

    def execute(args, timeout):
        return subprocess.run(
            args,
            check=False,
            stderr=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            timeout=timeout,
            creationflags=flags,
            cwd=file.parent,
        ).returncode

    wav = file.with_suffix(".wav")
    rows = []
    if execute(base + ["-vn", "-t", "360", "-ac", "1", "-ar", "16000", str(wav)], 30) == 0:
        out = file.with_suffix(".json")
        if cancel.is_set():
            raise Stopped()
        args = [
            sys.executable,
            "-I",
            str(Path(__file__).with_name("transcribe.py")),
            str(HOME),
            str(model_path().resolve()),
            str(wav),
            str(out),
        ]
        if execute(args, 125) == 0:
            rows = json.loads(out.read_text(encoding="utf-8"))
    if audio_only:
        return rows, []
    frames = []
    for sec in [0, 15, 45, 90, 150, 230, 315]:
        if cancel.is_set():
            raise Stopped()
        path = file.parent / f"frame{sec}.jpg"
        if (
            execute(
                base[:2]
                + ["-ss", str(sec)]
                + base[2:]
                + ["-frames:v", "1", "-vf", "scale=768:-2", str(path)],
                10,
            )
            == 0
            and path.exists()
        ):
            frames.append((sec, path))
    return rows, frames
