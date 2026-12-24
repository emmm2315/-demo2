"""Protocol, isolation and consent tests. All storage uses temporary directories."""

import http.client
import io
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent / ".deps"))

import booth
import server
from booth import StateError, Studio
from screening import ranges
from speech import utterances


class StudioCase(unittest.TestCase):
    def test_word_offsets_are_not_rounded_to_whole_seconds(self):
        words = [
            SimpleNamespace(start=0.224, end=0.8, word="第一句。"),
            SimpleNamespace(start=0.92, end=1.308, word="第二句"),
            SimpleNamespace(start=2.032, end=2.594, word="再补充"),
        ]
        line = SimpleNamespace(text="第一句。第二句再补充", words=words)
        cues = list(utterances([line]))
        self.assertEqual(
            [(x["at"], x["end"]) for x in cues], [(0.224, 0.8), (0.92, 1.308), (2.032, 2.594)]
        )
        self.assertEqual("".join(x["text"] for x in cues), line.text)

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = Studio(Path(temp.name))
        self.sid = str(uuid.uuid4())
        self.db.begin("owner", self.sid, "v1")

    def call(self, action, data=None, fn=None, owner="owner"):
        return self.db.api(owner, self.sid, action, data or {}, fn or Mock())

    def test_version_lock_and_permission(self):
        self.assertRaises(StateError, self.db.begin, "owner", self.sid, "v2")
        self.assertRaises(StateError, self.db.begin, "stranger", self.sid, "v1")
        self.assertRaises(StateError, self.db.append, "stranger", self.sid, 1, b"hello")
        self.call("erase", owner="stranger")
        self.db.ensure("owner", self.sid, "recording")

    def test_confirmation_and_idempotency(self):
        fn = Mock(return_value={"summary": "ok", "findings": []})
        self.assertRaises(StateError, self.call, "report", {}, fn)
        self.assertRaises(StateError, self.call, "screen", {}, fn)
        self.assertRaises(StateError, self.call, "finish", {"confirmed": False, "expected": 0})
        fn.assert_not_called()
        for _ in range(2):
            result = self.call("finish", {"confirmed": True, "expected": 0})
            self.assertEqual(result["state"], "sealed")
            self.call("report", {"segments": []}, fn)
        self.assertEqual(fn.call_count, 1)
        self.assertRaises(StateError, self.call, "judge", {}, fn)
        self.assertRaises(StateError, self.call, "report", {}, fn, "wrong")
        self.call("report", {"segments": ["corrected"], "revision": 1}, fn)
        self.assertEqual(fn.call_count, 2)

    def test_partial_chunks_and_recovery(self):
        self.db.append("owner", self.sid, 0, b"abc")
        self.assertTrue(self.db.append("owner", self.sid, 0, b"abc")["duplicate"])
        self.assertRaises(StateError, self.db.append, "owner", self.sid, 0, b"def")
        self.db.append("owner", self.sid, 2, b"xyz")
        self.assertEqual(self.call("finish", {"confirmed": True, "expected": 3})["missing"], [1])
        self.db.ensure("owner", self.sid, "recording")
        self.db.append("owner", self.sid, 1, b"def")
        self.assertEqual(self.call("finish", {"confirmed": True, "expected": 3})["state"], "sealed")
        self.assertRaises(StateError, self.db.append, "owner", self.sid, 3, b"extra")
        self.call("erase")
        with self.db.db() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM parts").fetchone()[0], 0)
        self.assertRaises(StateError, self.call, "report")

    def test_incomplete_media_excluded(self):
        msg = self.call("finish", {"confirmed": True, "expected": 1, "partial": True})
        self.assertEqual(msg["missing"], [0])
        self.assertIn("skipped", self.call("screen"))

    def test_no_ratings_from_brief_or_uncertain_frames(self):
        self.assertEqual(ranges([(0, "tilt"), (1000, "tilt"), (5000, "normal")]), [])
        self.assertEqual(
            ranges([(n * 1000, "unclear") for n in range(7)]),
            [{"kind": "unclear", "from": 0, "to": 6000}],
        )

    def test_material_extraction_order(self):
        from slides import document
        from smoke import fixture

        out = document(
            fixture("pptx")["buffer"],
            "pptx",
            server.extract_blocks,
            server.slide_paths,
            server.paragraphs,
        )
        self.assertIn("96%", out["pages"][0]["text"])
        self.assertEqual(out["render"], "text")
        self.assertTrue(out["warnings"])
        self.assertEqual(server.extract_blocks(fixture("docx")["buffer"], "docx")[0]["loc"], "第 2 段")

    def _start_http(self):
        http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        thread = threading.Thread(target=http.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(http.server_close)
        self.addCleanup(http.shutdown)
        return f"http://127.0.0.1:{http.server_port}"

    def _post_tts(self, base, body, origin=True):
        raw = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if origin is True:
            headers["Origin"] = base
        elif isinstance(origin, str):
            headers["Origin"] = origin
        req = urllib.request.Request(base + "/tts", raw, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=5) as res:
                return res.status, dict(res.headers.items()), res.read()
        except urllib.error.HTTPError as exc:
            return exc.code, dict(exc.headers.items()), exc.read()

    def test_capabilities_includes_tts_and_voices(self):
        base = self._start_http()
        with urllib.request.urlopen(base + "/capabilities", timeout=5) as res:
            caps = json.load(res)
        self.assertIn("asr", caps)
        self.assertIn("vision", caps)
        self.assertTrue(caps["tts"])
        self.assertEqual(
            caps["voices"],
            [
                {"id": "yunyang", "label": "沉稳男声（云扬）"},
                {"id": "yunjian", "label": "严肃专家（云健）"},
                {"id": "xiaoxiao", "label": "清晰女声（晓晓）"},
            ],
        )
        with patch.dict(os.environ, {"TTS_API_KEY": ""}, clear=False), patch.dict(
            sys.modules, {"edge_tts": None}
        ):
            self.assertFalse(server.tts_ready())
        with patch.dict(os.environ, {"TTS_API_KEY": "sk-tts"}, clear=False), patch.dict(
            sys.modules, {"edge_tts": None}
        ):
            self.assertTrue(server.tts_ready())

    def test_tts_validation_caching_and_error_handling(self):
        with server.TTS_LOCK:
            server.TTS_CACHE.clear()
        self.addCleanup(server.TTS_CACHE.clear)

        calls = []
        should_fail = False

        class FakeCommunicate:
            def __init__(self, text, voice="", rate=""):
                calls.append((text, voice, rate))
                self.text = text
                self.voice = voice
                self.rate = rate

            async def stream(self):
                if should_fail:
                    raise RuntimeError("network unreachable")
                yield {"type": "WordBoundary", "offset": 0}
                yield {"type": "audio", "data": b"ID3-FAKE-MP3-"}
                yield {"type": "audio", "data": self.text.encode("utf-8")}

        fake_mod = SimpleNamespace(Communicate=FakeCommunicate)
        base = self._start_http()

        with patch.dict(os.environ, {"TTS_API_KEY": "", "TTS_URL": ""}, clear=False), patch.dict(
            sys.modules, {"edge_tts": fake_mod}
        ):
            # CSRF Origin protection
            code, _, _ = self._post_tts(base, {"text": "你好"}, origin=False)
            self.assertEqual(code, 403)
            code, _, _ = self._post_tts(base, {"text": "你好"}, origin="http://evil.example")
            self.assertEqual(code, 403)

            # Input validation rejections
            for invalid in (
                {},
                {"text": ""},
                {"text": "   \n\t  "},
                {"text": "\x00\x07\x1b"},
                {"text": 123},
                {"text": "字" * 601},
                {"text": "正常问题", "voice": "invalid_voice"},
                {"text": "正常问题", "rate": "fast"},
                {"text": "正常问题", "rate": "+250%"},
                [],
            ):
                code, _, _ = self._post_tts(base, invalid)
                self.assertEqual(code, 400, f"expected 400 for {invalid!r}")
            self.assertEqual(len(calls), 0)

            # Control-char stripping, default voice & rate, headers, and LRU cache hit
            code, headers, body = self._post_tts(base, {"text": "请说明\x00\x07样本量？"})
            self.assertEqual(code, 200)
            lower_headers = {k.lower(): v for k, v in headers.items()}
            self.assertEqual(lower_headers["content-type"], "audio/mpeg")
            self.assertEqual(int(lower_headers["content-length"]), len(body))
            self.assertEqual(lower_headers["cache-control"], "private, no-store")
            self.assertEqual(body, b"ID3-FAKE-MP3-" + "请说明样本量？".encode("utf-8"))
            self.assertEqual(calls, [("请说明样本量？", "zh-CN-YunyangNeural", "-4%")])

            # Second identical request ("再听一遍") must be served from cache without calling edge_tts
            code2, _, body2 = self._post_tts(
                base, {"text": "请说明样本量？", "voice": "yunyang", "rate": "-4%"}
            )
            self.assertEqual(code2, 200)
            self.assertEqual(body2, body)
            self.assertEqual(len(calls), 1)

            # Alternate voices
            code3, _, _ = self._post_tts(
                base, {"text": "请补充对比实验。", "voice": "xiaoxiao", "rate": "+5%"}
            )
            self.assertEqual(code3, 200)
            self.assertEqual(calls[-1], ("请补充对比实验。", "zh-CN-XiaoxiaoNeural", "+5%"))

            # Synthesis failure returns 503 cleanly without crashing server
            should_fail = True
            code_err, _, err_body = self._post_tts(base, {"text": "未缓存的新问题"})
            self.assertEqual(code_err, 503)
            self.assertEqual(json.loads(err_body.decode("utf-8")), {"error": "语音合成暂不可用"})

            # Cached item still succeeds while upstream is down, and recovery works
            code_cached, _, _ = self._post_tts(base, {"text": "请说明样本量？"})
            self.assertEqual(code_cached, 200)
            should_fail = False
            code_ok, _, _ = self._post_tts(base, {"text": "恢复后的问题", "voice": "yunjian"})
            self.assertEqual(code_ok, 200)
            self.assertEqual(calls[-1], ("恢复后的问题", "zh-CN-YunjianNeural", "-4%"))

            # Bounded LRU cache eviction
            with server.TTS_LOCK:
                server.TTS_CACHE.clear()
            for idx in range(server.TTS_CACHE_MAX + 5):
                server.synthesize_tts(f"问题编号 {idx}")
                if idx == 0:
                    first_key = ("zh-CN-YunyangNeural", "-4%", "问题编号 0")
            with server.TTS_LOCK:
                self.assertEqual(len(server.TTS_CACHE), server.TTS_CACHE_MAX)
                self.assertNotIn(first_key, server.TTS_CACHE)

    def test_tts_openai_compatible_override(self):
        with server.TTS_LOCK:
            server.TTS_CACHE.clear()
        self.addCleanup(server.TTS_CACHE.clear)

        captured = {}

        class FakeOpener:
            def open(self, req, timeout=30):
                captured["url"] = req.full_url
                captured["auth"] = req.get_header("Authorization")
                captured["body"] = json.loads(req.data.decode("utf-8"))
                return io.BytesIO(b"OPENAI-MP3-BYTES")

        with patch.dict(
            os.environ,
            {
                "TTS_API_KEY": "sk-custom-tts",
                "TTS_URL": "https://tts.example.com/v1/audio/speech",
                "TTS_MODEL": "tts-1-hd",
            },
            clear=False,
        ), patch("server.urllib.request.build_opener", return_value=FakeOpener()):
            audio = server.synthesize_tts("请解释消融实验。", "zh-CN-YunjianNeural", "-4%", "yunjian", -4)
        self.assertEqual(audio, b"OPENAI-MP3-BYTES")
        self.assertEqual(captured["url"], "https://tts.example.com/v1/audio/speech")
        self.assertEqual(captured["auth"], "Bearer sk-custom-tts")
        self.assertEqual(captured["body"]["model"], "tts-1-hd")
        self.assertEqual(captured["body"]["response_format"], "mp3")
        self.assertEqual(captured["body"]["input"], "请解释消融实验。")

    def test_compatible_api_includes_json_schema_and_analyst_findings_prompt(self):
        self.assertIn("findings", booth.PROMPTS["analyst"])
        self.assertIn("summary", booth.PROMPTS["analyst"])
        self.assertIn("findings", server.prompts["analyst"])

        sent = {}

        class FakeOpener:
            def open(self, req, timeout=60):
                sent["body"] = json.loads(req.data.decode("utf-8"))
                wrapped = '```json\n{"summary": "表现稳健", "findings": []}\n```'
                payload = json.dumps({"choices": [{"message": {"content": wrapped}}]}, ensure_ascii=False)
                return io.BytesIO(payload.encode("utf-8"))

        with patch("server.urllib.request.build_opener", return_value=FakeOpener()):
            result = server.infer(
                "analyst",
                {
                    "material": "项目实测准确率达到 96%，样本总数 1200 条。",
                    "segments": [],
                    "connection": {
                        "kind": "manual",
                        "url": "http://127.0.0.1:11434/v1/chat/completions",
                        "model": "qwen2.5",
                        "key": "local-key",
                    },
                },
            )
        self.assertEqual(result, {"summary": "表现稳健", "findings": []})
        system_prompt = sent["body"]["messages"][0]["content"]
        expected_suffix = "\n只返回符合以下结构的 JSON：" + json.dumps(
            server.schemas["analyst"], ensure_ascii=False
        )
        self.assertTrue(system_prompt.endswith(expected_suffix))
        self.assertIn('"findings"', system_prompt)


    def test_lan_and_https_same_origin_rules(self):
        base = self._start_http()
        port = int(base.rsplit(":", 1)[1])
        with patch.object(server, "synthesize_tts", return_value=b"ID3-LAN"):
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            body = json.dumps({"text": "局域网手机提问"}).encode()
            conn.putrequest("POST", "/tts", skip_host=True)
            conn.putheader("Host", f"192.168.1.23:{port}")
            conn.putheader("Origin", f"http://192.168.1.23:{port}")
            conn.putheader("Content-Type", "application/json")
            conn.putheader("Content-Length", str(len(body)))
            conn.endheaders()
            conn.send(body)
            res = conn.getresponse()
            self.assertEqual(res.status, 200)
            self.assertEqual(res.read(), b"ID3-LAN")
            conn.close()

            bad = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            bad.putrequest("POST", "/tts", skip_host=True)
            bad.putheader("Host", f"192.168.1.23:{port}")
            bad.putheader("Origin", "http://evil.example")
            bad.putheader("Content-Length", str(len(body)))
            bad.endheaders()
            bad.send(body)
            self.assertEqual(bad.getresponse().status, 403)
            bad.close()

        fake_handler = SimpleNamespace(
            server=SimpleNamespace(secure=True, server_port=18765),
            headers={"Host": "192.168.1.50:18765", "Origin": "https://192.168.1.50:18765"},
        )
        self.assertTrue(server.same_origin(fake_handler))
        fake_handler.headers["Origin"] = "http://192.168.1.50:18765"
        self.assertFalse(server.same_origin(fake_handler))
        fake_handler.headers["Origin"] = "https://evil.example"
        self.assertFalse(server.same_origin(fake_handler))

        with urllib.request.urlopen(base + "/capabilities", timeout=5) as res:
            caps = json.load(res)
        self.assertEqual(caps["build"], server.SERVER_BUILD)
        self.assertTrue(server.same_studio(base + "/"))
        self.assertFalse(server.same_studio(base + "/", expected_build="0" * 16))

    def test_warm_worker_transcribe_and_opencc_cache(self):
        import wave

        buf = io.BytesIO()
        with wave.open(buf, "wb") as wav:
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(16000)
            wav.writeframes(b"\x01\x00" * 3200)
        fake_rows = [
            {
                "at": 0.0,
                "end": 1.0,
                "text": "檢索增強",
                "pieces": [{"at": 0.0, "end": 1.0, "text": "檢索"}],
            }
        ]
        with patch.object(booth, "ready", return_value=True), patch.object(
            booth.ASR_WORKER, "transcribe_file", return_value=fake_rows
        ) as worker:
            rows = booth.transcribe(buf.getvalue())
            worker.assert_called_once()
        self.assertEqual(rows[0]["text"], "检索增强")
        self.assertEqual(rows[0]["raw"], "檢索增強")
        self.assertEqual(rows[0]["pieces"][0]["text"], "检索")
        self.assertIs(booth._converter(), booth._converter())
        with self.assertRaises(StateError):
            booth.transcribe(b"not-wave")

    def test_tls_certificate_and_qr_info(self):
        with patch.object(server, "studio", self.db):
            ctx1 = server.ensure_tls_certificate()
            self.assertIsInstance(ctx1, server.ssl.SSLContext)
            cert_file = server.Path(self.db.home) / "tls" / "cert.pem"
            before = cert_file.stat().st_mtime_ns
            ctx2 = server.ensure_tls_certificate()
            self.assertIsInstance(ctx2, server.ssl.SSLContext)
            self.assertEqual(cert_file.stat().st_mtime_ns, before)
        http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.addCleanup(http.server_close)
        with patch.dict(os.environ, {"DAL_MOBILE_PORT": "1"}):
            info = server.lan_info(http)
        self.assertIn("<svg", info["qr"])
        self.assertTrue(info["local_url"].startswith("http://127.0.0.1:"))
        self.assertFalse(info["lan"])

        # A running LAN HTTPS companion on DAL_MOBILE_PORT is surfaced with its HTTPS QR.
        tls_http = server.ThreadingHTTPServer(("0.0.0.0", 0), server.Handler)
        self.addCleanup(tls_http.server_close)
        tls_http.secure = True
        with patch.object(server, "studio", self.db):
            tls_http.socket = server.ensure_tls_certificate().wrap_socket(
                tls_http.socket, server_side=True
            )
        thread = threading.Thread(target=tls_http.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(tls_http.shutdown)
        with patch.dict(os.environ, {"DAL_MOBILE_PORT": str(tls_http.server_port)}):
            found = server.lan_info(http)
        self.assertTrue(found["lan"])
        self.assertEqual(found["scheme"], "https")
        self.assertTrue(all(u.startswith("https://") for u in found["urls"]))
        self.assertTrue(found.get("companion"))


if __name__ == "__main__":
    unittest.main()
