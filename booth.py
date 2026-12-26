"""Local, per-browser recording vault. Only a confirmed, sealed take can be analysed."""

from __future__ import annotations

import atexit
import contextlib
import ctypes
import hashlib
import json
import os
import queue
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from collections import deque
from pathlib import Path

import paths
from research.media import HOME, model_path, ready as whisper_ready
from research.provider import ResearchError, object_schema

ROOT = Path(__file__).resolve().parent
VISION = ROOT / ".vision"
OCR = ROOT / ".ocr"
MAX_BLOCK = 24 * 1024 * 1024
MAX_WAV = 64 * 1024 * 1024
PROMPTS = {
    "judge": """你是现场评委。确认本轮说完后，根据汇报和最近的问答逐项核实论据，
优先考虑未覆盖的重要主张，回答已充分就换角度。回复 JSON。完成发言后的 action 只能是 new（新题）、follow（只追一项未答要点）
或 finish（没有值得再问的问题）。source 选给出的题目 id，若追问沿用当前 id。q 只包含一个中文问句，
不提供答案、打分、纠错、评价或建议。若用户说不知道，或连续重复，转到别的角度。不要复述已解释的内容。
如果用户说明了数字口径不同，请追问该结论能否成立。gap 仅供会后复核，简述为什么要追问或结束。
结合 contest、focus 和复测目标 retest，先检查是否回答了原问题，再追问证据、替代方案或边界。不要把旧版数字当作本版事实。
new 必须选 evidence 中存在的 source，anchor 连续摘录该项 source 或 example 的 2 至 65 字。
follow 必须使用最后一轮的 source，anchor 逐字摘录最后回答的 2 至 65 字。finish 仅在问题已覆盖后使用。
assessment 只针对最后一轮回答，segment 填片段 id，quote 从该回答连续摘录 5 至 65 字；没有回答则填空串和 none。
status 取 resolved（已解释）、delivery（表达缺口）、project（项目证据缺失）、uncertain（无法判断）或 none。
reason 指出已提供和仍缺少的依据，action 给出一个可检查的整改动作。评估仅供会后，不得写入 q。
问题中的百分比必须来自所选来源或本轮原话，不自行补数字。缺少实测、用户承认未验证或材料口径不一致时不得判 resolved。若有未解问题优先追问，每题最多两次。""",
    "analyst": """你是独立的会后分析师，当前答辩已结束。结合材料和带编号片段复盘。只评价已提供的证据。
返回 JSON 对象，包含 summary、findings 和 retest。现场判断仅作线索，依据原文独立审查，优先标出未验证主张。coverage 给出送检范围，有截断或缺失时不得据此认定漏讲。
复测时对照 retest.before、整改要求、当前回答和本版材料，保留问题原意，不因换版本或回答更长就视为解决。
retest.status 为 improved、pending、uncertain 或 none。beforeQuote、answerQuote、materialQuote 分别从上次回答、
本次回答、本版 retest.evidence 逐字连续摘录 5 至 100 字，缺失则填空。reason 解释变化及仍待核查部分。
没有复测任务时 status 为 none，其他字段均为空串。复测结论供用户核对，不能替用户确认通过。
findings 按影响程度选最多三项发现。每项含 segment（填真实片段 id）、quote（摘录该片段 text 连续 5 至 65 字）、
title（描述问题）、impact（指明影响）、action（给出可验证的练习或补证动作）、type（为 delivery 表达、project 材料、
resolved 已解释 或 uncertain 待核实）。区分现场解释已解决的问题和仍缺的项目证据，不能把沉默猜成忘词，
不能捏造发言人或视觉结论。summary 用简短中文总结整体表现与优先训练方向。不打无依据的总分。""",
}
SCHEMAS = {
    "judge": object_schema(
        action=("new", "follow", "finish"), source="string", q="string", anchor="string", gap="string",
        assessment=object_schema(
            segment="string", quote="string", status=("none", "resolved", "delivery", "project", "uncertain"),
            reason="string", action="string",
        ),
    ),
    "analyst": object_schema(
        summary="string",
        retest=object_schema(
            status=("none", "improved", "pending", "uncertain"), beforeQuote="string",
            answerQuote="string", materialQuote="string", reason="string",
        ),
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


# The same call that checks the end of a turn also drafts the next question.
PROMPTS["handoff"] = """你是现场评委，正在听汇报或回答。先根据 turn.phase、turn.tail 和问题判断发言人是否已经交出话轮。
停顿仅是检查时机，不能把停顿或时间用完当作完成。talk 只在整场汇报自然收束、明确致谢或邀请提问时结束；
翻页、切换成员、介绍完单个要点、准备演示均继续听。chapter 只需本节讲完。
answer 中只判断本轮发言有无说完，答得不充分也可能已经说完，可在下一问追问。列举未完、迟疑、半句、准备补充时继续听。
不确定时 handoff.status 填 wait，action 填 wait，assessment.status 填 none，其余文本留空。
确定说完时 handoff.status 填 done，handoff.quote 逐字摘录 turn.tail 的最后 4 至 40 字（短答取全部，包含末尾词）。
此时才按以下规则一并准备下一问。finish 只表示全部问答结束，不表示单题说完。汇报结束后优先提出第一题。
""" + PROMPTS["judge"]
SCHEMAS["handoff"] = object_schema(
    **{**SCHEMAS["judge"]["properties"], "action": ("new", "follow", "finish", "wait")},
    handoff=object_schema(status=("done", "wait"), quote="string"),
)


class StateError(Exception):
    pass


class _ReplyError(Exception):
    pass


def use_sensevoice():
    engine = os.getenv("DAL_ASR_ENGINE", "auto").lower()
    prefer = engine == "sensevoice" or (
        engine == "auto" and not os.getenv("RESEARCH_ASR_MODEL")
        and os.getenv("DAL_ASR_LANGUAGE", "zh").lower() == "zh"
    )
    return prefer and paths.sensevoice_ready_at(paths.sensevoice_dir())


def ready():
    return use_sensevoice() or whisper_ready()


def speech_engine():
    return "SenseVoice" if use_sensevoice() else "Whisper" if whisper_ready() else ""


class LocalTranscriber:
    """One warm, isolated worker shared across turns."""

    def __init__(self):
        self.lock = threading.RLock()
        self.proc = None
        self.messages = queue.Queue()
        self.generation = 0
        self.seq = 0
        self.model_dir = None
        self.stderr_tail = deque(maxlen=12)

    def _stop_locked(self):
        proc = self.proc
        self.proc = None
        self.model_dir = None
        if proc:
            try:
                proc.stdin.close()
            except (OSError, ValueError):
                pass
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()

    def close(self):
        with self.lock:
            self._stop_locked()

    def _start_locked(self, target):
        self._stop_locked()
        self.generation += 1
        gen = self.generation
        self.stderr_tail.clear()
        proc = subprocess.Popen(
            [
                sys.executable,
                "-I",
                str(ROOT / "speech.py"),
                "--worker",
                str(target) if (Path(target) / "model.int8.onnx").is_file() else str(paths.media_dir()),
                str(target),
            ],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            cwd=tempfile.gettempdir(),
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        self.proc = proc
        self.model_dir = target

        def read_stdout():
            try:
                for line in proc.stdout:
                    try:
                        msg = json.loads(line)
                    except ValueError:
                        continue
                    self.messages.put((gen, msg))
            except (OSError, ValueError):
                pass
            self.messages.put((gen, {"eof": True}))

        def read_stderr():
            for line in proc.stderr:
                text = line.strip()
                if text:
                    self.stderr_tail.append(text[:180])

        threading.Thread(target=read_stdout, daemon=True).start()
        threading.Thread(target=read_stderr, daemon=True).start()

    def transcribe_file(self, audio_path, timeout=150):
        with self.lock:
            last = None
            for _ in range(2):
                try:
                    target = str((paths.sensevoice_dir() if use_sensevoice() else model_path()).resolve())
                    if (
                        self.proc is None
                        or self.proc.poll() is not None
                        or self.model_dir != target
                    ):
                        self._start_locked(target)
                    proc = self.proc
                    gen = self.generation
                    self.seq += 1
                    rid = self.seq
                    proc.stdin.write(json.dumps({"id": rid, "path": str(audio_path)}) + "\n")
                    proc.stdin.flush()
                    deadline = time.monotonic() + timeout
                    while True:
                        remaining = deadline - time.monotonic()
                        if remaining <= 0:
                            raise queue.Empty()
                        msg_gen, msg = self.messages.get(timeout=remaining)
                        if msg_gen != gen:
                            continue
                        if msg.get("eof"):
                            raise BrokenPipeError("worker exited")
                        if msg.get("id") != rid:
                            continue
                        if not msg.get("ok"):
                            raise _ReplyError(str(msg.get("error") or "TranscribeError"))
                        return msg.get("segments") or []
                except _ReplyError as exc:
                    raise StateError(f"语音识别未能处理这段音频（{exc}），请重试或靠近麦克风再说一次。") from exc
                except (OSError, ValueError, queue.Empty, BrokenPipeError) as exc:
                    last = exc
                    self._stop_locked()
            detail = next(
                (x for x in reversed(self.stderr_tail) if "Error" in x or "error" in x.lower()),
                "",
            )
            suffix = f"（{detail[:120]}）" if detail else ""
            raise StateError(f"本机语音识别暂时没有响应，识别引擎已重启{suffix}。请重试这段回答。") from last


ASR_WORKER = LocalTranscriber()
atexit.register(ASR_WORKER.close)
_OPENCC = None


def _converter():
    global _OPENCC
    if _OPENCC is None:
        try:
            from opencc import OpenCC

            _OPENCC = OpenCC("t2s")
        except Exception:  # noqa: BLE001 - conversion is optional polish
            _OPENCC = False
    return _OPENCC or None


def transcribe(data):
    if not ready():
        raise StateError(
            "本机语音模型尚未安装。请在设备检查页点击“安装本机语音识别”，或运行 python prepare_sensevoice.py。"
            + (f"\n{ASR_INSTALL['error']}" if ASR_INSTALL["error"] else "")
        )
    if len(data) < 45 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise StateError("音频格式无效，请重新录一次回答。")
    with tempfile.TemporaryDirectory(prefix="dal-voice-") as tmp:
        path = Path(tmp) / "part.wav"
        path.write_bytes(data)
        result = ASR_WORKER.transcribe_file(path)
    converter = _converter()
    for row in result:
        row["raw"] = row["text"]
        if converter:
            row["text"] = converter.convert(row["text"])
        for word in row.get("pieces", []):
            word["raw"] = word["text"]
            if converter:
                word["text"] = converter.convert(word["text"])
    return result


ASR_INSTALL = {"installing": False, "stage": "", "error": ""}
ASR_INSTALL_LOCK = threading.Lock()


def asr_install_status():
    return {
        "ready": ready(),
        "engine": speech_engine(),
        "enhanced": paths.sensevoice_ready_at(paths.sensevoice_dir()),
        "installing": ASR_INSTALL["installing"],
        "stage": ASR_INSTALL["stage"],
        "error": ASR_INSTALL["error"],
    }


def start_asr_install():
    with ASR_INSTALL_LOCK:
        if ASR_INSTALL["installing"] or paths.sensevoice_ready_at(paths.sensevoice_dir()):
            return asr_install_status()
        ASR_INSTALL.update(installing=True, stage="正在下载并安装中文语音识别组件…", error="")

        def work():
            last_line = ""
            install_detail = ""
            try:
                env = {
                    **os.environ,
                    "PYTHONIOENCODING": "utf-8",
                    "HF_HUB_DISABLE_XET": "1",
                    "HF_HUB_DISABLE_SYMLINKS_WARNING": "1",
                }
                proc = subprocess.Popen(
                    [sys.executable, "-B", str(ROOT / "prepare_sensevoice.py")],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    cwd=str(ROOT),
                    env=env,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
                for line in proc.stdout:
                    line = line.strip()
                    if line:
                        last_line = line[-240:]
                    if "Downloading" in line:
                        ASR_INSTALL["stage"] = "正在下载 SenseVoice 依赖…"
                    elif line.startswith("正在"):
                        ASR_INSTALL["stage"] = line[:100]
                    elif "本机中文识别已就绪" in line:
                        ASR_INSTALL["stage"] = "正在完成配置…"
                code = proc.wait(timeout=1200)
                if last_line:
                    install_detail = f"\n错误摘要：{last_line}"
                if code == 0 and paths.sensevoice_ready_at(paths.sensevoice_dir()):
                    ASR_INSTALL.update(stage="本机语音识别已就绪", error="")
                else:
                    ASR_INSTALL.update(stage="", error="安装未完成，请检查网络或代理设置后在应用内重试。" + install_detail)
            except Exception:  # noqa: BLE001 - report safe summary
                ASR_INSTALL.update(stage="", error="安装超时或失败，请检查网络或代理设置后在应用内重试。" + install_detail)
            finally:
                ASR_INSTALL["installing"] = False

        threading.Thread(target=work, daemon=True).start()
        return asr_install_status()


_DEVICE_PROFILE = None
_DEVICE_PROFILE_LOCK = threading.Lock()


def _ram_gb():
    if os.name != "nt":
        return 8.0
    try:
        class MemoryStatus(ctypes.Structure):
            _fields_ = [
                ("dwLength", ctypes.c_ulong),
                ("dwMemoryLoad", ctypes.c_ulong),
                ("ullTotalPhys", ctypes.c_ulonglong),
                ("ullAvailPhys", ctypes.c_ulonglong),
                ("ullTotalPageFile", ctypes.c_ulonglong),
                ("ullAvailPageFile", ctypes.c_ulonglong),
                ("ullTotalVirtual", ctypes.c_ulonglong),
                ("ullAvailVirtual", ctypes.c_ulonglong),
                ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
            ]

        status = MemoryStatus()
        status.dwLength = ctypes.sizeof(status)
        if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
            raise OSError("GlobalMemoryStatusEx failed")
        return status.ullTotalPhys / (1024**3)
    except Exception:  # noqa: BLE001 - hardware probing must not block startup
        return 8.0


def _gpu_available():
    if shutil.which("nvidia-smi"):
        return True
    try:
        import onnxruntime

        providers = onnxruntime.get_available_providers()
        return any(name in providers for name in ("CUDAExecutionProvider", "DmlExecutionProvider"))
    except Exception:  # noqa: BLE001 - optional runtime and driver probing
        return False


def device_profile(force=False):
    global _DEVICE_PROFILE
    with _DEVICE_PROFILE_LOCK:
        if _DEVICE_PROFILE is not None and not force:
            return _DEVICE_PROFILE
        cpu_cores = os.cpu_count() or 4
        ram_gb = _ram_gb()
        gpu = _gpu_available()
        if gpu or (cpu_cores >= 12 and ram_gb >= 16):
            tier = "high"
        elif cpu_cores >= 6 and ram_gb >= 8:
            tier = "standard"
        else:
            tier = "eco"
        override = os.getenv("DAL_PERF_TIER", "").lower()
        if override in ("high", "standard", "eco"):
            tier = override
        labels = {"high": "高性能档", "standard": "标准档", "eco": "轻载省电档"}
        limits = {
            "high": {
                "ocr_workers": 4,
                "ocr_max_pages": 40,
                "vision_interval_ms": 500,
                "vision_parallel": True,
                "sync_concurrency": 4,
            },
            "standard": {
                "ocr_workers": 2,
                "ocr_max_pages": 24,
                "vision_interval_ms": 950,
                "vision_parallel": True,
                "sync_concurrency": 3,
            },
            "eco": {
                "ocr_workers": 1,
                "ocr_max_pages": 12,
                "vision_interval_ms": 1900,
                "vision_parallel": False,
                "sync_concurrency": 2,
            },
        }
        _DEVICE_PROFILE = {
            "tier": tier,
            "label": labels[tier],
            "cpu_cores": cpu_cores,
            "ram_gb": round(ram_gb, 1),
            "gpu": gpu,
            "limits": limits[tier],
        }
        return _DEVICE_PROFILE


def _dir_size_mb(path: Path) -> float:
    if not path.is_dir():
        return 0.0
    total = 0
    scanned = 0
    try:
        for item in path.rglob("*"):
            if scanned >= 8000:
                break
            try:
                if not item.is_file():
                    continue
                total += item.stat().st_size
                scanned += 1
            except OSError:
                continue
    except OSError:
        pass
    return round(total / (1024 * 1024), 1)


def engine_inventory() -> dict:
    directory = paths.sensevoice_dir() if use_sensevoice() else paths.media_dir()
    return {
        "profile": device_profile(),
        "storage": paths.storage_summary(),
        "engines": [
            {
                "id": "asr",
                "name": "本机语音识别" + (f"（{speech_engine()}）" if ready() else ""),
                "path": str(directory),
                "size_mb": _dir_size_mb(directory),
                "install_url": "/asr/install",
                "status_url": "/asr/status",
                **asr_install_status(),
            },
            {
                "id": "vision",
                "name": "端侧姿态与镜头识别（MediaPipe）",
                "path": str(paths.vision_dir()),
                "size_mb": _dir_size_mb(paths.vision_dir()),
                "install_url": "/vision/install",
                "status_url": "/vision/status",
                **vision_install_status(),
            },
            {
                "id": "ocr",
                "name": "端侧图表文字识别（RapidOCR）",
                "path": str(paths.ocr_dir()),
                "size_mb": _dir_size_mb(paths.ocr_dir()),
                "install_url": "/ocr/install",
                "status_url": "/ocr/status",
                **ocr_install_status(),
            },
        ],
    }


def has_vision():
    return paths.vision_ready_at(paths.vision_dir())


VISION_INSTALL = {"installing": False, "stage": "", "error": ""}
VISION_INSTALL_LOCK = threading.Lock()


def vision_install_status():
    return {"ready": has_vision(), **VISION_INSTALL}


def start_vision_install():
    with VISION_INSTALL_LOCK:
        if VISION_INSTALL["installing"] or has_vision():
            return vision_install_status()
        VISION_INSTALL.update(installing=True, stage="正在安装本机人脸与人体姿态组件…", error="")

        def work():
            install_detail = ""
            try:
                proc = subprocess.Popen(
                    [sys.executable, "-B", str(ROOT / "prepare_vision.py")],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.PIPE,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    cwd=str(ROOT),
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
                _, diagnostics = proc.communicate(timeout=1200)
                lines = [line.strip() for line in (diagnostics or "").splitlines() if line.strip()]
                if lines:
                    install_detail = f"\n错误摘要：{lines[-1][-240:]}"
                if proc.returncode == 0 and has_vision():
                    VISION_INSTALL.update(stage="端侧姿态识别已就绪", error="")
                else:
                    VISION_INSTALL.update(stage="", error="安装未完成，请检查网络或代理设置后在应用内重试。" + install_detail)
            except Exception:  # noqa: BLE001 - report safe summary
                VISION_INSTALL.update(stage="", error="安装超时或失败，请检查网络或代理设置后在应用内重试。" + install_detail)
            finally:
                VISION_INSTALL["installing"] = False

        threading.Thread(target=work, daemon=True).start()
        return vision_install_status()


def has_ocr():
    return paths.ocr_ready_at(paths.ocr_dir())


OCR_INSTALL = {"installing": False, "stage": "", "error": ""}
OCR_INSTALL_LOCK = threading.Lock()


def ocr_install_status():
    return {"ready": has_ocr(), **OCR_INSTALL}


def start_ocr_install():
    with OCR_INSTALL_LOCK:
        if OCR_INSTALL["installing"] or has_ocr():
            return ocr_install_status()
        OCR_INSTALL.update(installing=True, stage="正在安装本机图片文字识别组件…", error="")

        def work():
            install_detail = ""
            try:
                proc = subprocess.Popen(
                    [sys.executable, "-B", str(ROOT / "prepare_ocr.py")],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.PIPE,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    cwd=str(ROOT),
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
                _, diagnostics = proc.communicate(timeout=1200)
                lines = [line.strip() for line in (diagnostics or "").splitlines() if line.strip()]
                if lines:
                    install_detail = f"\n错误摘要：{lines[-1][-240:]}"
                if proc.returncode == 0 and has_ocr():
                    OCR_INSTALL.update(stage="端侧 OCR 已就绪", error="")
                else:
                    OCR_INSTALL.update(stage="", error="安装未完成，请检查网络或代理设置后在应用内重试。" + install_detail)
            except Exception:  # noqa: BLE001 - report safe summary
                OCR_INSTALL.update(stage="", error="安装超时或失败，请检查网络或代理设置后在应用内重试。" + install_detail)
            finally:
                OCR_INSTALL["installing"] = False

        threading.Thread(target=work, daemon=True).start()
        return ocr_install_status()


class Studio:
    def __init__(self, home=None):
        self.home = Path(home) if home else paths.data_home()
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
                    PROMPTS["analyst"], SCHEMAS["analyst"],
                    {k: v for k, v in body.items() if k not in ("connection", "visual")},
                    {k: v for k, v in (body.get("connection") or {}).items()
                     if k in ("kind", "url", "model", "provider", "updated", "analystModel")},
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
            # The local link is needed to evict cached quotes on deletion. Never send it to a model.
            baseline = body.get("baselineId")
            result = call("analyst", {k: v for k, v in body.items() if k != "baselineId"})
            if not isinstance(result, dict) or not isinstance(result.get("summary"), str) or not isinstance(result.get("findings"), list):
                raise ResearchError("分析结果缺少结构化摘要或证据，请重新复核。")
            with self.db() as db:
                self.lookup(db, owner, sid)
                if not baseline or db.execute(
                    "SELECT 1 FROM takes WHERE owner=? AND id=?", (owner, baseline)
                ).fetchone():
                    cache = json.dumps({"key": key, "result": result, "baseline": baseline}, ensure_ascii=False)
                    db.execute("UPDATE takes SET analysis=? WHERE id=?", (cache, sid))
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
            limits = device_profile()["limits"]
            subprocess.run(
                [
                    sys.executable,
                    "-I",
                    str(ROOT / "screening.py"),
                    str(file),
                    str(datafile),
                    str(paths.vision_dir()),
                    str(limits["vision_interval_ms"]),
                    "1" if limits["vision_parallel"] else "0",
                ],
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
        if action in ("judge", "handoff"):
            self.ensure(owner, sid, "recording")
            if action == "handoff":
                turn = body.get("turn")
                if not isinstance(turn, dict) or turn.get("phase") not in ("talk", "answer", "chapter"):
                    raise ValueError("invalid turn")
                if not isinstance(turn.get("tail"), str) or not 0 < len(turn["tail"].strip()) <= 600:
                    raise ValueError("invalid transcript")
            return call(action, body)
        if action == "report":
            return self.analyze(owner, sid, body, call)
        if action == "screen":
            return self.inspect(owner, sid)
        if action == "erase":
            with self.db() as db:
                db.execute("DELETE FROM takes WHERE id=? AND owner=?", (sid, owner))
                db.execute(
                    "UPDATE takes SET analysis=NULL WHERE owner=? AND json_extract(analysis, '$.baseline')=?",
                    (owner, sid),
                )
            return {"ok": True}
        raise ValueError()

    def handle(self, handler, call):
        from providers import ProviderError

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
        except ProviderError as exc:
            handler.reply({"error": str(exc)}, 502)
        except (StateError, ResearchError) as exc:
            handler.reply({"error": str(exc)}, 409)
        except (KeyError, ValueError, TypeError):
            handler.reply({"error": "参数或数据格式有误。"}, 400)
        except Exception as exc:  # noqa: BLE001 - don't log media, prompts or credentials
            handler.reply({"error": f"本机处理未完成（{type(exc).__name__}），请重试。"}, 502)
        return True
