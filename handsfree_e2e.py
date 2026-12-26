"""Offline Edge test. Real audio capture and VAD, deterministic transcript and model."""
import io
import json
import os
import tempfile
import threading
import wave
from pathlib import Path
from unittest.mock import patch

from smoke import server, Studio, Service, sync_playwright
from providers import ProviderStore

SPEECH = [
    "我们的项目解决课堂提问效率低的问题，先看一下主要功能。",
    "系统按提问意图归类，提供给教师使用。",
    "实验和推广部分也已经介绍完了，请各位老师指教。",
    "我们对同一组1200个样本做了对照实验。",
    "我们使用同一组100个样本做了对照实验，测量三次。",
]


def test_flow(browser, base):
    calls, heard, errors = [], [], []
    checking = threading.Event()
    resumed = threading.Event()
    release_slow = threading.Event()
    synthetic = io.BytesIO()
    with wave.open(synthetic, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(16000)
        audio.writeframes(bytes(32000))

    def transcribe(data):
        assert data[:4] == b"RIFF"
        text = SPEECH[len(heard)]
        heard.append(text)
        return [{"at": 0.01, "end": 0.7, "text": text}]

    def judge(connection, messages, **kw):
        data = json.loads(messages[1]["content"])
        assert "handoff" in messages[0]["content"]
        turn = data["turn"]
        calls.append(data)
        tail = turn["tail"]
        result = {"action": "wait", "handoff": {"status": "wait", "quote": ""}}
        if tail.endswith(SPEECH[0]):
            return json.dumps(result)
        if tail.endswith(SPEECH[1]):
            checking.set()
            resumed.wait(8)
        result["handoff"] = {"status": "done", "quote": tail[-10:]}
        if turn["phase"] == "talk":
            src = data["evidence"][0]
            result.update(action="new", source=src["id"], anchor=src["example"][:7],
                          q="你们如何选择实验样本？" if tail.endswith(SPEECH[2]) else "迟到的旧结果不应出现？",
                          gap="隐藏的内部判断")
        else:
            last = data["context"][-1]
            follow = tail.endswith(SPEECH[3])
            if follow:
                release_slow.wait(9)
            result.update(action="follow" if follow else "finish", source=last["source"], anchor="对照实验",
                          gap="隐藏的内部判断", q="如何保证对照实验的条件一致？" if follow else "",
                          assessment={"segment": last["id"], "quote": last["text"][:8],
                                      "status": "delivery" if follow else "resolved",
                                      "reason": "核对原话", "action": "核对控制变量"})
        return json.dumps(result, ensure_ascii=False)

    context = browser.new_context(viewport={"width": 1366, "height": 850})
    t = context.new_page()
    t.set_default_timeout(11000)
    t.on("pageerror", lambda err: errors.append(str(err)))
    requests = []
    t.on("request", lambda req: requests.append(req.url.split("/")[-1]))
    t.add_init_script("""
      navigator.mediaDevices.getUserMedia = async () => {
        const ctx = new AudioContext()
        await ctx.resume()
        const dest = ctx.createMediaStreamDestination()
        const tone = ctx.createOscillator()
        const gain = ctx.createGain()
        gain.gain.value = 0.0001
        tone.connect(gain)
        gain.connect(dest)
        tone.start()
        window.__say = async ms => {
          gain.gain.value = .15
          await new Promise(resolve => setTimeout(resolve,ms))
          gain.gain.value = .0001
        }
        return dest.stream
      }
    """)

    def speak(ms):
        t.evaluate("ms => window.__say(ms)", ms)

    def wait_question(text):
        t.wait_for_function("q => document.querySelector('#question')?.textContent === q && document.querySelector('#reply')", arg=text)
        visible = t.inner_text("#theater")
        for hidden in ("本机日志", "正在识别", "隐藏的内部判断", "测试评委", "实时转写", "请点击", *SPEECH):
            assert hidden not in visible, visible
        assert not t.locator(".stage-material").is_visible()

    try:
        with patch.object(server, "asr_ready", return_value=True), patch.object(server.booth, "transcribe", side_effect=transcribe), \
             patch.object(server, "chat_completion", side_effect=judge), patch.object(server, "tts_ready", return_value=True), \
             patch.object(server, "synthesize_tts", return_value=synthetic.getvalue()):
            t.goto(base)
            t.click('[data-op=entry][data-key=text]')
            t.fill("#source", "课堂提问助手能够分类课堂提问，每周在课堂检验项目效果。")
            t.click("#create")
            t.locator('[data-op=model]').first.click()
            t.click(".model-options > summary")
            t.check('[name=mode][value="saved:custom"]')
            t.select_option("#analyst-mode", "local")
            t.click("#modal-submit")
            t.click("#direct")
            t.select_option("#capture-mode", "audio")
            assert t.is_checked("#auto-advance")
            t.click("#test-device")
            t.wait_for_function("document.querySelector('#device-info').textContent.includes('就绪')")
            t.check("#consent")
            t.click("#begin-take")
            t.wait_for_selector("#end-talk")
            # No input clicks from here to the review page.
            t.wait_for_timeout(2500)
            assert not calls and not heard
            with t.expect_response("**/studio/handoff", timeout=14000) as initial:
                speak(2550)
            assert initial.value.ok, initial.value.text()
            t.wait_for_timeout(850)
            assert t.locator("#end-talk").is_visible() and len(calls) == 1
            speak(850)
            assert checking.wait(8), calls
            t.wait_for_selector('#pending-judge .judge-thinking')
            speak(900)
            resumed.set()
            t.wait_for_timeout(450)
            assert not t.locator("#question").count(), "old decision interrupted new speech"
            wait_question("你们如何选择实验样本？")
            assert calls[-1]["turn"]["tail"].endswith(SPEECH[2])
            assert requests.count("tts") == 1 and not requests.count("judge")
            for width in (375, 1024, 1366):
                t.set_viewport_size({"width": width, "height": 840})
                assert t.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
                if width >= 1000:
                    assert t.evaluate("parseFloat(getComputedStyle(document.querySelector('#question')).fontSize)") >= 46
                if os.getenv("DAL_FLOW_SCREEN"):
                    t.screenshot(path=str(Path(os.environ["DAL_FLOW_SCREEN"]) / f"question-{width}.png"), full_page=True)
            speak(1050)
            t.wait_for_selector("#pending-judge .judge-thinking")
            # One short impact above the gate must not discard a valid answer.
            speak(65)
            t.wait_for_selector(".between-turns .judge-thinking", timeout=5000)
            assert t.locator(".between-turns .thought-pulse i").count() == 5
            assert t.evaluate("document.querySelector('.between-turns .thought-pulse i').getAnimations().length > 0")
            t.emulate_media(reduced_motion="reduce")
            assert t.evaluate("getComputedStyle(document.querySelector('.between-turns .thought-pulse i')).animationName === 'none'")
            t.emulate_media(reduced_motion="no-preference")
            if os.getenv("DAL_FLOW_SCREEN"):
                t.screenshot(path=str(Path(os.environ["DAL_FLOW_SCREEN"]) / "thinking.png"))
            release_slow.set()
            wait_question("如何保证对照实验的条件一致？")
            # Fail only the first final commit. Re-saving must retain the same session.
            t.evaluate('''() => {
              const put = IDBObjectStore.prototype.put
              IDBObjectStore.prototype.put = function(value, ...rest) {
                const result = put.call(this, value, ...rest)
                if (this.name === 'sessions' && value.confirmed) {
                  IDBObjectStore.prototype.put = put
                  this.transaction.abort()
                }
                return result
              }
            }''')
            speak(1100)
            t.click('[data-op="retry-save"]', timeout=18000)
            t.wait_for_selector("#assessment", timeout=18000)
            assert t.evaluate("async () => (await (await import('./library.mjs')).list('sessions')).length") == 1
            history = t.evaluate("async () => (await (await import('./library.mjs')).list('sessions'))[0]")
            assert history["confirmed"] and not history["partial"]
            assert len(calls) == 5 and requests.count("tts") == 2
            assert heard == SPEECH and len(history["segments"]) == 3
            assert history["segments"][2]["parent"] == history["segments"][1]["id"]
            events = [e["event"] for e in history["journal"]]
            assert events.count("自动提交回答") == 2 and events.count("自动结束汇报") == 1
            assert events.count("自动结束并复盘") == 1 and events.count("交接检查") >= 3
            assert "迟到的旧结果" not in json.dumps(history, ensure_ascii=False)
            assert "隐藏的内部判断" in t.text_content("#turn-journal")
            assert not errors, errors
            print("PASS: wait, cancelled stale reply, spoken question, follow-up, automatic review, clean stage")
    except Exception:
        print("state", heard, [(c["turn"]["phase"], c["turn"]["tail"][-20:]) for c in calls],
              errors, t.inner_text("#theater")[:300], flush=True)
        raise
    finally:
        resumed.set()
        release_slow.set()
        context.close()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {"DAL_HOME": tmp, "RESEARCH_HOME": tmp}), \
            server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler) as http, sync_playwright() as pw:
        server.studio = Studio(Path(tmp))
        server.research = Service("test", "test")
        server.provider_store = ProviderStore(Path(tmp) / "models.json")
        server.provider_store.save({"preset": "custom", "url": "http://127.0.0.1:1/v1", "model": "测试评委", "key": "fixture"})
        threading.Thread(target=http.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(channel="msedge", headless=True, args=["--autoplay-policy=no-user-gesture-required"])
        try:
            test_flow(browser, f"http://127.0.0.1:{http.server_port}")
        finally:
            browser.close()
            http.shutdown()
