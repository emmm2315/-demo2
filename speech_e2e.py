"""Offline, real-speech browser test for hands-free defence voice Q&A.

Uses Windows SAPI (local, offline) to synthesise Mandarin clips, feeds them through
a real MediaStream into Web Audio / AudioWorklet, and checks live local Whisper
transcription, turn submission and non-fatal camera interruptions. Skips cleanly
when SAPI Chinese voices or the local Whisper model are unavailable.
"""

import base64
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import wave
from http import HTTPStatus
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import paths

TEST_DEPS = paths.deps_dir()
sys.path.insert(0, str(TEST_DEPS))

from playwright.sync_api import sync_playwright

import booth
import server
from booth import Studio
from research.service import Service
from smoke import fixture

CLIPS = {
    "talk": "我们采用检索增强生成技术，将回答准确率从百分之八十五提升到百分之九十六。以上就是我的汇报，感谢各位评委。",
    "a1": "准确率提升来自一千二百个样本的对照实验，测试环境保持一致。",
    "a2": "我们设置了对照组，只比较相同任务下的测试结果，并且重复测量了三次。",
    "a3": "数据来源是团队自己的实测记录，不是引用论文里的数字。",
}


def synth_clips(folder):
    script = Path(folder) / "synth.ps1"
    script.write_text(
        r"""
param([string]$OutDir, [string]$Payload)
Add-Type -AssemblyName System.Speech
$items = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Payload)) | ConvertFrom-Json
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SelectVoice('Microsoft Huihui Desktop')
$s.Rate = 0
foreach ($name in $items.PSObject.Properties.Name) {
  $raw = Join-Path $OutDir ($name + '-raw.wav')
  $s.SetOutputToWaveFile($raw)
  $s.Speak([string]$items.$name)
}
$s.Dispose()
""",
        encoding="utf-8",
    )
    payload = base64.b64encode(json.dumps(CLIPS, ensure_ascii=False).encode("utf-8")).decode()
    proc = subprocess.run(
        [
            "powershell.exe",
            "-NoProfile",
            "-STA",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(script),
            str(folder),
            payload,
        ],
        capture_output=True,
        timeout=90,
    )
    if proc.returncode != 0:
        return False
    import imageio_ffmpeg

    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    clips = {}
    for name in CLIPS:
        raw = Path(folder) / f"{name}-raw.wav"
        out = Path(folder) / f"{name}.wav"
        if not raw.is_file():
            return False
        subprocess.run(
            [ffmpeg, "-y", "-loglevel", "error", "-i", str(raw), "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(out)],
            check=True,
        )
        clips[name] = out.read_bytes()
    silence = b"\x00\x00" * int(0.25 * 16000)
    padded = {}
    for name, data in clips.items():
        with wave.open(io.BytesIO(data), "rb") as src:
            frames = src.readframes(src.getnframes())
        out = io.BytesIO()
        with wave.open(out, "wb") as dst:
            dst.setnchannels(1)
            dst.setsampwidth(2)
            dst.setframerate(16000)
            dst.writeframes(silence + frames + silence)
        padded[name] = out.getvalue()
    return padded


def has_chinese_sapi():
    if os.name != "nt":
        return False
    proc = subprocess.run(
        [
            "powershell.exe",
            "-NoProfile",
            "-Command",
            "Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like 'zh*' } | Measure-Object | Select-Object -ExpandProperty Count",
        ],
        capture_output=True,
        text=True,
        timeout=30,
    )
    return proc.returncode == 0 and proc.stdout.strip().isdigit() and int(proc.stdout.strip()) > 0


def run(browser, base, clips):
    context = browser.new_context(viewport={"width": 1366, "height": 900}, permissions=["microphone"])
    t = context.new_page()
    t.set_default_timeout(8000)
    errors = []
    t.on("pageerror", lambda e: errors.append(str(e)))

    def log_failed_studio(response):
        if response.status >= 400 and "/studio/" in response.url:
            try:
                detail = response.text()
            except Exception as exc:  # noqa: BLE001 - diagnostics must not hide the original failure
                detail = f"<无法读取响应：{exc}>"
            print(f"STUDIO_HTTP {response.status} {response.url}: {detail}", flush=True)

    t.on("response", log_failed_studio)

    t.add_init_script(
        """
        window.__audioCtx = null
        window.__dest = null
        window.__clips = {}
        window.__videoTrack = null
        const ctx = () => {
          if (!window.__audioCtx) window.__audioCtx = new AudioContext()
          window.__audioCtx.resume()
          return window.__audioCtx
        }
        navigator.mediaDevices.getUserMedia = async (constraints) => {
          const c = ctx()
          await c.resume()
          window.__dest = c.createMediaStreamDestination()
          const idle = c.createOscillator()
          const idleGain = c.createGain()
          idle.frequency.value = 150
          idleGain.gain.value = 0.0002
          idle.connect(idleGain)
          idleGain.connect(window.__dest)
          idle.start()
          window.__idleOsc = idle
          const tracks = [window.__dest.stream.getAudioTracks()[0]]
          if (constraints?.video) {
            const canvas = document.createElement('canvas')
            canvas.width = 320; canvas.height = 180
            const g = canvas.getContext('2d')
            g.fillStyle = '#2563eb'; g.fillRect(0, 0, 320, 180)
            const vs = canvas.captureStream(15)
            window.__videoTrack = vs.getVideoTracks()[0]
            const track = window.__videoTrack
            const render = () => {
              if (track.readyState === 'ended') return
              g.fillStyle = '#fff'
              g.fillRect(Math.floor(performance.now() / 50) % 320, 0, 1, 180)
              requestAnimationFrame(render)
            }
            render()
            tracks.push(window.__videoTrack)
          }
          return new MediaStream(tracks)
        }
        window.__loadClips = async (names) => {
          const c = ctx()
          for (const name of names) {
            const res = await fetch('/__speech__/' + name + '.wav')
            const buf = await res.arrayBuffer()
            window.__clips[name] = await c.decodeAudioData(buf)
          }
        }
        window.__speakClip = (name) => {
          const c = ctx()
          const source = c.createBufferSource()
          source.buffer = window.__clips[name]
          const gain = c.createGain()
          gain.gain.value = 1.5
          source.connect(gain)
          gain.connect(window.__dest)
          return new Promise(resolve => {
            source.onended = () => resolve()
            source.start()
          })
        }
        window.__dropCamera = () => {
          if (!window.__videoTrack) throw new Error('Missing synthetic camera')
          window.__videoTrack.stop()
          window.__videoTrack.dispatchEvent(new Event('ended'))
        }
        """
    )

    t.goto(base)
    t.wait_for_selector("#create")
    with t.expect_file_chooser() as chooser:
        t.locator("[data-op=new-file]").first.click()
    chooser.value.set_files([fixture("docx"), fixture("pptx")])
    t.click("#create")
    t.wait_for_selector("#direct")
    assert not t.is_visible("#panel")
    # Stale preferences from a previous text-only / ASR-off session must not trap voice Q&A off.
    t.evaluate(
        """async()=>{ const {list,put}=await import('./library.mjs'); const [p]=await list('projects'); p.preferences={mode:'text',asr:false}; await put('projects',p); }"""
    )
    t.reload()
    t.wait_for_selector("#direct")
    t.locator("[data-op=direct]:visible").first.click()
    t.wait_for_selector("#capture-mode")
    assert t.input_value("#capture-mode") == "video", "saved text mode must not default the next session off voice"
    assert t.is_checked("#transcribe") and not t.is_disabled("#transcribe")

    t.select_option("#capture-mode", "video")
    t.click("#test-device")
    t.wait_for_function("document.querySelector('#device-info')?.textContent.includes('就绪')")
    assert t.is_checked("#transcribe") and not t.is_disabled("#transcribe")
    t.click("#more-settings > summary")
    t.uncheck("#read-q")
    assert t.is_disabled("#begin-take")
    t.check("#consent")
    assert not t.is_disabled("#begin-take")
    t.click("#begin-take")
    try:
        t.wait_for_selector(".record-state.recording", timeout=15000)
    except Exception:
        print("Recording failed", errors, t.inner_text("body")[-650:], flush=True)
        raise
    t.evaluate("names => window.__loadClips(names)", list(clips.keys()))
    t.wait_for_function("Object.keys(window.__clips).length === 4")

    t.wait_for_function("document.querySelector('#self')?.videoWidth > 0")
    t.evaluate("window.__beforeSwitch = document.querySelector('#self').srcObject")
    t.click('[data-op="projector"]')
    t.click("#view-switch")
    t.wait_for_selector("#speaker-view #self:visible")
    assert not t.is_visible(".stage-material")
    assert t.locator("#self").bounding_box()["width"] > 400
    t.keyboard.press("v")
    assert t.is_visible(".stage-material") and not t.is_visible("#speaker-view")
    assert t.evaluate("document.querySelector('#self').srcObject === window.__beforeSwitch")
    t.click('[data-op="projector"]')
    # Leave capture running throughout presentation and question changes.
    assert not t.locator("#live-transcript-text").count()
    t.evaluate("() => window.__speakClip('talk')")
    try:
        t.wait_for_selector("#question", timeout=30000)
    except Exception:
        print("TALK FAILED", t.evaluate("async () => (await (await import('./library.mjs')).list('sessions'))[0].segments"), flush=True)
        raise

    recognized_live = []
    for name in ("a1", "a2", "a3"):
        t.wait_for_selector("#reply", state="attached")
        old_q = t.text_content("#question")
        assert not t.locator("#live-transcript-text, #tts-wave, #live-asr-state").count()
        assert "本机日志" not in t.inner_text("#theater")
        assert not t.locator(".stage-material").is_visible()
        if name == "a1":
            t.click("#view-switch")
            t.wait_for_selector("#speaker-view #self:visible")
            assert t.text_content("#question") == old_q
            t.keyboard.press("Escape")
            assert not t.is_visible("#speaker-view")
            t.click("#view-switch")
        t.evaluate("n => window.__speakClip(n)", name)
        if name == "a1":
            t.evaluate("() => window.__dropCamera()")
            t.wait_for_selector("#video-note:visible")
            assert not t.is_visible("#view-switch") and not t.is_visible("#speaker-view")
            assert t.is_visible("#question")
        t.wait_for_function(
            "(prev) => (document.querySelector('#reply') && document.querySelector('#question')?.textContent !== prev) || document.querySelector('#assessment')",
            arg=old_q,
            timeout=30000,
        )
        latest = t.evaluate("async () => (await (await import('./library.mjs')).list('sessions'))[0]")
        answers = [x["text"] for x in latest["segments"] if x["kind"] == "qa" and x["text"].strip()]
        recognized_live.append(answers[-1])
        if t.locator("#assessment").count():
            break

    history = t.evaluate(
        """async()=>{ const {list}=await import('./library.mjs'); return list('sessions') }"""
    )
    assert len(history) == 1
    s = history[0]
    qa = [x for x in s["segments"] if x["kind"] == "qa"]
    asr_cues = [c for c in s["cues"] if c["source"] == "asr"]
    assert s["settings"]["autoAdvance"]
    events = [event["event"] for event in s["journal"]]
    assert events.count("自动结束汇报") == 1 and events.count("自动提交回答") >= 2, events
    assert s.get("deviceNotes") and not s.get("interrupted"), s.get("deviceNotes")
    assert s["settings"]["asr"] is True, "transcription must remain enabled after answers"
    assert not s.get("asrIncomplete"), s.get("asrIncomplete")
    assert len(asr_cues) >= 2, f"expected live ASR cues, got {s['cues']}"
    assert sum(1 for x in qa if x["text"].strip()) >= 2, [x["text"] for x in qa]
    qa_texts = [x["text"] for x in qa if x["text"].strip()]
    import re

    for text in qa_texts:
        assert not re.search(r"(.{1,4})\1{5,}", text), f"repetition hallucination: {text}"
    assert "准确率" in qa_texts[0] and "1200" in qa_texts[0], qa_texts[0]
    assert "对照" in qa_texts[0], qa_texts[0]

    if t.is_visible("#end-defense"):
        t.click("#end-defense")
        if s["settings"].get("vision"):
            with t.expect_response("**/studio/screen", timeout=90000) as pending:
                t.click("#modal-submit")
            visual = pending.value.json()
            assert visual.get("interval_ms") == booth.device_profile()["limits"]["vision_interval_ms"], visual
            print("VISION:", visual, flush=True)
        else:
            t.click("#modal-submit")
        t.wait_for_selector("#assessment", timeout=20000)
    assert not errors, errors
    context.close()
    print("ENGINE:", s["settings"].get("speechEngine"), flush=True)
    print("LIVE_TRANSCRIPTS:", recognized_live, flush=True)
    print("QA_TEXTS:", qa_texts, flush=True)


if __name__ == "__main__":
    sys.path.insert(0, str(ROOT / ".media"))
    if not has_chinese_sapi():
        print("SKIP: Microsoft Huihui (zh-CN) SAPI voice is not installed.")
        raise SystemExit(0)
    if not booth.ready():
        print("SKIP: install local speech recognition first (prepare_sensevoice.py or prepare_media.py).")
        raise SystemExit(0)

    with tempfile.TemporaryDirectory() as tmp, patch.dict(
        os.environ, {"DAL_HOME": tmp, "RESEARCH_HOME": tmp}
    ):
        clips = synth_clips(tmp)
        assert clips, "SAPI synthesis failed"
        server.studio = Studio(Path(tmp))
        server.research = Service("test", "test")
        base_handler = server.Handler

        class SpeechHandler(base_handler):
            def do_GET(self):
                if self.path.startswith("/__speech__/"):
                    name = self.path.rsplit("/", 1)[-1][:-4]
                    data = clips.get(name)
                    if data is None:
                        return self.send_error(HTTPStatus.NOT_FOUND)
                    self.send_response(200)
                    self.send_header("Content-Type", "audio/wav")
                    self.send_header("Content-Length", str(len(data)))
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    self.wfile.write(data)
                    return
                return super().do_GET()

        with server.ThreadingHTTPServer(("127.0.0.1", 0), SpeechHandler) as http, sync_playwright() as p:
            threading.Thread(target=http.serve_forever, daemon=True).start()
            browser = None
            try:
                for attempt in range(2):
                    try:
                        browser = p.chromium.launch(
                            channel="msedge",
                            headless=True,
                            timeout=45000,
                            args=["--autoplay-policy=no-user-gesture-required"],
                        )
                        break
                    except Exception:
                        if attempt == 1:
                            raise
                run(browser, f"http://127.0.0.1:{http.server_port}", clips)
            finally:
                if browser is not None:
                    browser.close()
                http.shutdown()
        booth.ASR_WORKER.close()
    print("PASS: offline local ASR, automatic presentation and answer turns, and camera-drop resilience")
