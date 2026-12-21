"""Local, per-browser recording vault. Only a confirmed, sealed take can be analysed."""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

from research.media import HOME, model_path, ready
from research.provider import ResearchError, object_schema

ROOT = Path(__file__).resolve().parent
VISION = ROOT / ".vision"
MAX_BLOCK = 24 * 1024 * 1024
MAX_WAV = 64 * 1024 * 1024
PROMPTS = {
    "judge": """你是唯一的现场评委，当前只主持和提问。汇报已经结束。根据汇报和最近的问答逐项核实论据，
优先考虑未覆盖的重要主张，回答已充分就换角度。回复 JSON。action 只能是 new（新题）、follow（只追一项未答要点）
或 finish（没有值得再问的问题）。source 选给出的题目 id，若追问沿用当前 id。q 只包含一个中文问句，
不提供答案、打分、纠错、评价或建议。若用户说不知道，或连续重复，转到别的角度。不要复述已解释的内容。
如果用户说明了数字口径不同，请追问该结论能否成立。gap 仅供会后复核，简述为什么要追问或结束。
anchor 逐字摘抄一段用户原话或来源中的短语，作为追问依据。""",
    "analyst": """你是独立的会后分析师，当前答辩已结束。结合材料和带编号片段复盘。只评价已提供的证据。
返回 JSON 对象，顶层必须包含 summary（字符串）和 findings（数组）两个字段。
findings 按影响程度选最多三项发现。每项含 segment（填真实片段 id）、quote（摘录该片段 text 连续 5 至 65 字）、
title（描述问题）、impact（指明影响）、action（给出可验证的练习或补证动作）、type（为 delivery 表达、project 材料、
resolved 已解释 或 uncertain 待核实）。区分现场解释已解决的问题和仍缺的项目证据，不能把沉默猜成忘词，
不能捏造发言人或视觉结论。summary 用简短中文总结整体表现与优先训练方向。不打无依据的总分。""",
}
SCHEMAS = {
    "judge": object_schema(
        action=("new", "follow", "finish"), source="string", q="string", anchor="string", gap="string"
    ),
    "analyst": object_schema(
        summary="string",
        findings=[
            object_schema(
                segment="string",
                quote="string",
                title="string",
                impact="string",
                action="string",
                type=("delivery", "project", "resolved", "uncertain"),
            )
        ],
    ),
}


class StateError(Exception):
    pass


def transcribe(data):
    if not ready():
        raise StateError("本机未安装语音模型，可补录文字或运行 prepare_media.py。")
    if data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise StateError("音频格式无效。")
    with tempfile.TemporaryDirectory(prefix="dal-voice-") as tmp:
        path = Path(tmp) / "part.wav"
        path.write_bytes(data)
        target = path.with_suffix(".json")
        subprocess.run(
            [
                sys.executable,
                "-I",
                str(ROOT / "speech.py"),
                str(HOME),
                str(model_path().resolve()),
                str(path),
                str(target),
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            cwd=tmp,
            timeout=240,
            check=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        result = json.loads(target.read_text(encoding="utf8"))
        from opencc import OpenCC

        converter = OpenCC("t2s")
        for row in result:
            row["raw"] = row["text"]
            row["text"] = converter.convert(row["text"])
            for word in row.get("pieces", []):
                word["raw"] = word["text"]
                word["text"] = converter.convert(word["text"])
        return result


def has_vision():
    return (VISION / "face_landmarker.task").is_file() and (VISION / "mediapipe").is_dir()


class Studio:
    def __init__(self, home=None):
        self.home = Path(
            home or os.getenv("DAL_HOME") or Path(os.getenv("LOCALAPPDATA") or Path.home()) / "DalStudio"
        )
        self.lock = threading.RLock()
        self.initialized = False

    @contextlib.contextmanager
    def db(self):
        with self.lock:
            self.home.mkdir(exist_ok=True, parents=True)
            with contextlib.closing(sqlite3.connect(self.home / "media.sqlite3", timeout=8)) as conn:
                conn.execute("PRAGMA foreign_keys=ON")
                conn.execute("PRAGMA secure_delete=ON")
                if not self.initialized:
                    conn.executescript("""
                      CREATE TABLE IF NOT EXISTS takes(
                        id TEXT PRIMARY KEY, owner TEXT, state TEXT, expected INTEGER DEFAULT 0,
                        stamp REAL, version TEXT, analysis TEXT, analyzing REAL, vision TEXT);
                      CREATE TABLE IF NOT EXISTS parts(
                        sid TEXT REFERENCES takes(id) ON DELETE CASCADE,
                        seq INTEGER, value BLOB, PRIMARY KEY(sid,seq));
                    """)
                    self.initialized = True
                with conn:
                    yield conn

    @staticmethod
    def lookup(db, owner, sid):
        row = db.execute(
            "SELECT state,expected,version FROM takes WHERE id=? AND owner=?", (sid, owner)
        ).fetchone()
        if not row:
            raise StateError("该场次不存在或当前浏览器无权访问。")
        return row

    def begin(self, owner, sid, version):
        with self.db() as db:
            db.execute(
                "INSERT OR IGNORE INTO takes(id,owner,state,stamp,version) VALUES(?,?,?,?,?)",
                (sid, owner, "recording", time.time(), str(version)[:100]),
            )
            state, _, locked = self.lookup(db, owner, sid)
            if locked != version:
                raise StateError("材料版本已锁定。")
            return {
                "state": state,
                "received": [
                    t[0] for t in db.execute("SELECT seq FROM parts WHERE sid=? ORDER BY seq", (sid,))
                ],
            }

    def append(self, owner, sid, seq, value):
        if not 0 <= seq <= 30000 or not 0 < len(value) <= MAX_BLOCK:
            raise StateError("分片序号或大小无效。")
        with self.db() as db:
            state, _, _ = self.lookup(db, owner, sid)
            prev = db.execute("SELECT value FROM parts WHERE sid=? AND seq=?", (sid, seq)).fetchone()
            if prev:
                if prev[0] != value:
                    raise StateError("同一序号的分片内容不一致。")
                return {"duplicate": True}
            if state != "recording":
                raise StateError("此场次已经结束。")
            db.execute("INSERT INTO parts VALUES(?,?,?)", (sid, seq, value))
            return {"ok": True}

    def close(self, owner, sid, body):
        if body.get("confirmed") is not True:
            raise StateError("必须先确认结束整场答辩。")
        count = int(body["expected"])
        if not 0 <= count <= 30001:
            raise ValueError()
        with self.db() as db:
            state, total, _ = self.lookup(db, owner, sid)
            if state == "sealed" and total != count:
                raise StateError("已经结束，不能更改分片数量。")
            existing = {x[0] for x in db.execute("SELECT seq FROM parts WHERE sid=?", (sid,))}
            missing = sorted(set(range(count)) - existing)
            if existing - set(range(count)):
                raise StateError("分片总数不一致。")
            if missing and not body.get("partial"):
                return {"state": state, "missing": missing}
            db.execute("UPDATE takes SET state='sealed',expected=? WHERE id=?", (count, sid))
            return {"state": "sealed", "missing": missing}

    def ensure(self, owner, sid, state):
        with self.db() as db:
            if self.lookup(db, owner, sid)[0] != state:
                raise StateError("当前阶段不能调用这个服务。")

    def analyze(self, owner, sid, body, call):
        self.ensure(owner, sid, "sealed")
        # Same input + same correction revision => same analysis. No credentials in the cache.
        key = hashlib.sha256(
            json.dumps(
                [
                    body.get("material"),
                    body.get("segments"),
                    body.get("visual"),
                    body.get("metrics"),
                    body.get("revision"),
                ],
                sort_keys=True,
            ).encode()
        ).hexdigest()
        started = time.time()
        with self.db() as db:
            self.lookup(db, owner, sid)
            cached, busy = db.execute(
                "SELECT analysis,analyzing FROM takes WHERE id=?", (sid,)
            ).fetchone()
            if cached and json.loads(cached)["key"] == key:
                return json.loads(cached)["result"]
            if busy and started - busy < 235:
                raise StateError("本场分析正在进行。")
            db.execute("UPDATE takes SET analyzing=? WHERE id=?", (started, sid))
        try:
            result = call("analyst", body)
            with self.db() as db:
                self.lookup(db, owner, sid)
                db.execute(
                    "UPDATE takes SET analysis=? WHERE id=?",
                    (json.dumps({"key": key, "result": result}, ensure_ascii=False), sid),
                )
            return result
        finally:
            with self.db() as db:
                db.execute("UPDATE takes SET analyzing=NULL WHERE id=? AND analyzing=?", (sid, started))

    def inspect(self, owner, sid):
        self.ensure(owner, sid, "sealed")
        if not has_vision():
            return {"skipped": "未安装本机画面分析组件。"}
        with tempfile.TemporaryDirectory(prefix="dal-vision-") as tmp:
            file = Path(tmp) / "take.webm"
            with self.db() as db:
                _, total, _ = self.lookup(db, owner, sid)
                old = db.execute("SELECT vision FROM takes WHERE id=?", (sid,)).fetchone()[0]
                if old:
                    return json.loads(old)
                if (
                    total == 0
                    or db.execute("SELECT count(*) FROM parts WHERE sid=?", (sid,)).fetchone()[0] != total
                ):
                    return {"skipped": "没有完整可用的视频，已跳过画面判断。"}
                with file.open("wb") as out:
                    for (part,) in db.execute("SELECT value FROM parts WHERE sid=? ORDER BY seq", (sid,)):
                        out.write(part)
            datafile = Path(tmp) / "findings.json"
            subprocess.run(
                [sys.executable, "-I", str(ROOT / "screening.py"), str(file), str(datafile)],
                cwd=tmp,
                timeout=240,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                check=True,
            )
            data = datafile.read_text(encoding="utf8")
            result = json.loads(data)
            with self.db() as db:
                self.lookup(db, owner, sid)
                db.execute("UPDATE takes SET vision=? WHERE id=?", (data, sid))
            return result

    def playback(self, owner, sid, handler):
        # Live WebM from MediaRecorder usually lacks its duration and cue index.
        # Remux without decoding so seeking is accurate, without changing original chunks.
        import shutil

        import imageio_ffmpeg

        self.ensure(owner, sid, "sealed")
        with tempfile.TemporaryDirectory(prefix="dal-replay-") as tmp:
            source = Path(tmp) / "in.webm"
            target = Path(tmp) / "replay.webm"
            with self.db() as db:
                _, total, _ = self.lookup(db, owner, sid)
                if (
                    not total
                    or db.execute("SELECT count(*) FROM parts WHERE sid=?", (sid,)).fetchone()[0] != total
                ):
                    raise StateError("分片不完整。")
                with source.open("wb") as stream:
                    for (value,) in db.execute(
                        "SELECT value FROM parts WHERE sid=? ORDER BY seq", (sid,)
                    ):
                        stream.write(value)
            subprocess.run(
                [
                    imageio_ffmpeg.get_ffmpeg_exe(),
                    "-nostdin",
                    "-loglevel",
                    "error",
                    "-protocol_whitelist",
                    "file",
                    "-f",
                    "matroska",
                    "-i",
                    str(source),
                    "-map",
                    "0:v?",
                    "-map",
                    "0:a?",
                    "-codec",
                    "copy",
                    str(target),
                ],
                cwd=tmp,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=50,
                check=True,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            self.ensure(owner, sid, "sealed")
            handler.send_response(200)
            handler.send_header("Content-Type", "video/webm")
            handler.send_header("Content-Length", str(target.stat().st_size))
            handler.send_header("Cache-Control", "private, no-store")
            handler.end_headers()
            with target.open("rb") as stream:
                shutil.copyfileobj(stream, handler.wfile)

    def api(self, owner, sid, action, body, call):
        if action == "open":
            return self.begin(owner, sid, body["version"])
        if action == "finish":
            return self.close(owner, sid, body)
        if action == "judge":
            self.ensure(owner, sid, "recording")
            return call("judge", body)
        if action == "report":
            return self.analyze(owner, sid, body, call)
        if action == "screen":
            return self.inspect(owner, sid)
        if action == "erase":
            with self.db() as db:
                db.execute("DELETE FROM takes WHERE id=? AND owner=?", (sid, owner))
            return {"ok": True}
        raise ValueError()

    def handle(self, handler, call):
        if not handler.path.startswith("/studio/"):
            return False
        route = handler.path[8:]
        try:
            key = handler.headers.get("X-Studio", "")
            sid = handler.headers.get("X-Session", "")
            if not re.fullmatch(r"[a-f0-9]{64}", key) or not re.fullmatch(r"[a-f0-9-]{36}", sid):
                handler.reply({"error": "缺少本机访问标识。"}, 403)
                return True
            owner = hashlib.sha256(key.encode()).hexdigest()
            length = int(handler.headers.get("Content-Length", "0"))
            cap = {"chunk": MAX_BLOCK, "transcribe": MAX_WAV}.get(route, 3000000)
            if not 0 < length <= cap:
                raise ValueError()
            data = handler.rfile.read(length)
            if route == "playback":
                self.playback(owner, sid, handler)
                return True
            if route == "chunk":
                result = self.append(owner, sid, int(handler.headers["X-Part"]), data)
            elif route == "transcribe":
                self.ensure(owner, sid, "recording")
                result = {"segments": transcribe(data)}
            else:
                result = self.api(owner, sid, route, json.loads(data), call)
            handler.reply(result)
        except (StateError, ResearchError) as exc:
            handler.reply({"error": str(exc)}, 409)
        except (KeyError, ValueError, TypeError):
            handler.reply({"error": "参数或数据格式有误。"}, 400)
        except Exception as exc:  # noqa: BLE001 - don't log media, prompts or credentials
            handler.reply({"error": f"本机处理未完成（{type(exc).__name__}），请重试。"}, 502)
        return True
