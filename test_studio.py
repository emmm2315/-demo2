"""Protocol, isolation and consent tests. All storage uses temporary directories."""

import http.client
import io
import json
import math
import os
import socket
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import Mock, patch

import paths

sys.path.insert(0, str(paths.deps_dir()))

import booth
import prepare_media
import prepare_ocr
import server
from booth import StateError, Studio
from screening import face_angles, frame_state, pose_state, ranges
from speech import utterances


class StudioCase(unittest.TestCase):
    def test_sensevoice_uses_real_token_times_and_omits_unknown_confidence(self):
        from speech import sensevoice_rows
        tokens = ["实", "测", "96", "%", "。", "谢", "谢", "老", "师", "。"]
        result = SimpleNamespace(text="".join(tokens), tokens=tokens, timestamps=[i / 10 for i in range(10)])
        rows = sensevoice_rows(result, 0.95)
        self.assertEqual([r["text"] for r in rows], ["实测96%。", "谢谢老师。"])
        self.assertEqual(rows[1]["at"], 0.5)
        self.assertEqual(rows[-1]["end"], 0.95)
        self.assertNotIn("conf", rows[0])
        result.text = "。"
        self.assertEqual(sensevoice_rows(result, 1.0), [])
        result.text = "不能拿不匹配的时间戳拼接结果。"
        self.assertNotIn("pieces", sensevoice_rows(result, 1.0)[0])

    def test_sensevoice_is_opt_in_and_does_not_displace_a_configured_model(self):
        with patch.dict(os.environ, {"DAL_ASR_ENGINE": "auto", "DAL_ASR_LANGUAGE": "zh", "RESEARCH_ASR_MODEL": ""}), \
                patch.object(paths, "sensevoice_ready_at", return_value=True), patch.object(booth, "whisper_ready", return_value=True):
            self.assertEqual(booth.speech_engine(), "SenseVoice")
            with patch.dict(os.environ, {"RESEARCH_ASR_MODEL": "custom"}):
                self.assertEqual(booth.speech_engine(), "Whisper")
            with patch.dict(os.environ, {"DAL_ASR_ENGINE": "whisper"}):
                self.assertEqual(booth.speech_engine(), "Whisper")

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

    def test_handoff_is_only_accepted_during_a_recording_with_an_actual_turn(self):
        respond = Mock(return_value={"action": "wait", "handoff": {"status": "wait", "quote": ""}})
        for turn in ({}, {"phase": "asking", "tail": "评委提问"}, {"phase": "answer", "tail": " "},
                     {"phase": "talk", "tail": "长" * 601}):
            self.assertRaises(ValueError, self.call, "handoff", {"turn": turn}, respond)
        respond.assert_not_called()
        body = {"turn": {"phase": "talk", "tail": "我们还有最后一个要点"}}
        self.assertEqual(self.call("handoff", body, respond)["action"], "wait")
        respond.assert_called_once_with("handoff", body)
        self.call("finish", {"confirmed": True, "expected": 0})
        self.assertRaises(StateError, self.call, "handoff", body, respond)
        self.assertEqual(respond.call_count, 1)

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

    def test_deleting_baseline_clears_only_related_analysis_and_keeps_retest(self):
        self.call("finish", {"confirmed": True, "expected": 0})
        sid = str(uuid.uuid4())
        self.db.begin("owner", sid, "v2")
        self.db.close("owner", sid, {"confirmed": True, "expected": 0})
        analyze = Mock(return_value={"summary": "复测", "findings": [], "retest": {"beforeQuote": "旧回答"}})
        self.db.analyze("owner", sid, {"baselineId": self.sid}, analyze)
        self.assertNotIn("baselineId", analyze.call_args.args[1])
        def cached():
            with self.db.db() as db:
                return db.execute("SELECT analysis FROM takes WHERE id=?", (sid,)).fetchone()[0]
        self.call("erase", owner="other")
        self.assertTrue(cached())
        self.call("erase")
        self.assertIsNone(cached())
        self.db.ensure("owner", sid, "sealed")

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
        self.assertEqual(ranges([(n * 1000, "group") for n in range(8)]), [])

    def test_eco_sampling_keeps_sustained_poses_but_splits_missing_intervals(self):
        samples = [(t, "lean") for t in (0, 1940, 3870, 5800)]
        self.assertEqual(ranges(samples, 1900), [{"kind": "lean", "from": 0, "to": 5800}])
        self.assertEqual(ranges(samples[:2] + samples[3:], 1900), [])
        self.assertEqual(ranges(samples, 950), [])

    def test_pose_rules_require_visible_landmarks_and_sustained_actions(self):
        landmarks = [SimpleNamespace(x=0.5, y=0.5, visibility=1.0) for _ in range(33)]
        landmarks[11] = SimpleNamespace(x=0.40, y=0.30, visibility=1.0)
        landmarks[12] = SimpleNamespace(x=0.60, y=0.30, visibility=1.0)
        landmarks[23] = SimpleNamespace(x=0.43, y=0.70, visibility=1.0)
        landmarks[24] = SimpleNamespace(x=0.57, y=0.70, visibility=1.0)
        landmarks[0] = SimpleNamespace(x=0.50, y=0.12, visibility=1.0)
        landmarks[15] = SimpleNamespace(x=0.20, y=0.60, visibility=1.0)
        landmarks[16] = SimpleNamespace(x=0.80, y=0.60, visibility=1.0)
        self.assertEqual(pose_state(landmarks), "normal")
        landmarks[0].y = 0.32
        self.assertEqual(pose_state(landmarks), "down")
        landmarks[0].y = 0.12
        landmarks[15].x, landmarks[15].y = 0.50, 0.13
        self.assertEqual(pose_state(landmarks), "hand_face")
        landmarks[15].x, landmarks[15].y = 0.20, 0.60
        landmarks[12].y = 0.55
        self.assertEqual(pose_state(landmarks), "lean")
        landmarks[12].y = 0.30
        landmarks[11].visibility = 0.1
        self.assertEqual(pose_state(landmarks), "framing")

    def test_chat_completion_retries_without_response_format_on_http_400(self):
        from providers import chat_completion

        bodies = []
        opener = Mock()

        def open_(req, timeout=60):
            bodies.append(json.loads(req.data.decode("utf-8")))
            if len(bodies) == 1:
                raise urllib.error.HTTPError(req.full_url, 400, "bad request", None, io.BytesIO(b""))
            return io.BytesIO(
                json.dumps({"choices": [{"message": {"content": '{"ok": true}'}}]}).encode("utf-8")
            )

        opener.open.side_effect = open_
        connection = {
            "id": "test",
            "name": "测试接口",
            "url": "https://api.example.com/v1/chat/completions",
            "model": "test-model",
            "key": "test-key",
        }
        with patch("providers.urllib.request.build_opener", return_value=opener):
            result = chat_completion(
                connection, [{"role": "user", "content": "hi"}], json_mode=True, timeout=5
            )
        self.assertEqual(result, '{"ok": true}')
        self.assertEqual(len(bodies), 2)
        self.assertIn("response_format", bodies[0])
        self.assertNotIn("response_format", bodies[1])

    def test_frame_state_uses_face_angles_without_overriding_pose_anomalies(self):
        landmarks = [SimpleNamespace(x=0.5, y=0.5, visibility=1.0) for _ in range(33)]
        landmarks[11] = SimpleNamespace(x=0.40, y=0.30, visibility=1.0)
        landmarks[12] = SimpleNamespace(x=0.60, y=0.30, visibility=1.0)
        landmarks[23] = SimpleNamespace(x=0.43, y=0.70, visibility=1.0)
        landmarks[24] = SimpleNamespace(x=0.57, y=0.70, visibility=1.0)
        landmarks[0] = SimpleNamespace(x=0.50, y=0.12, visibility=1.0)
        landmarks[15] = SimpleNamespace(x=0.20, y=0.60, visibility=1.0)
        landmarks[16] = SimpleNamespace(x=0.80, y=0.60, visibility=1.0)

        def rotation(axis, degree):
            a = math.radians(degree)
            c, s = math.cos(a), math.sin(a)
            m = [[1.0 if i == j else 0.0 for j in range(4)] for i in range(4)]
            if axis == "x":
                m[1][1], m[1][2], m[2][1], m[2][2] = c, -s, s, c
            elif axis == "y":
                m[0][0], m[0][2], m[2][0], m[2][2] = c, s, -s, c
            else:
                m[0][0], m[0][1], m[1][0], m[1][1] = c, -s, s, c
            return m

        self.assertEqual(frame_state([landmarks], [rotation("z", 30)]), "tilt")
        self.assertEqual(frame_state([landmarks], [rotation("y", 40)]), "away")
        self.assertEqual(frame_state([landmarks], [rotation("x", 35)]), "down")
        pitch, yaw, roll = face_angles(rotation("z", 30))
        self.assertAlmostEqual(roll, 30, places=5)
        self.assertAlmostEqual(pitch, 0, places=5)
        self.assertAlmostEqual(yaw, 0, places=5)
        self.assertEqual(frame_state([landmarks], []), "normal")
        self.assertEqual(frame_state([landmarks, landmarks], [rotation("z", 30)]), "group")

        landmarks[15].x, landmarks[15].y = 0.50, 0.13
        self.assertEqual(frame_state([landmarks], [rotation("z", 40)]), "hand_face")
        landmarks[15].x, landmarks[15].y = 0.20, 0.60
        landmarks[12].y = 0.55
        self.assertEqual(frame_state([landmarks], [rotation("y", 45)]), "lean")

    def test_analyze_cache_ignores_visual_field(self):
        with tempfile.TemporaryDirectory() as tmp:
            studio = Studio(Path(tmp) / "home")
            studio.begin("owner", "s1", "v1")
            studio.close("owner", "s1", {"confirmed": True, "expected": 0, "partial": True})
            calls = []

            def call(kind, body):
                calls.append(body)
                return {"summary": "ok", "findings": []}

            body = {
                "material": "m",
                "segments": [{"id": "a", "text": "开场介绍"}],
                "metrics": {"talk": 1},
                "revision": 1,
                "visual": {"samples": 2, "ranges": []},
            }
            first = studio.analyze("owner", "s1", body, call)
            # 端侧姿态结果变化不影响评分缓存：同一份输入直接命中缓存。
            again = studio.analyze("owner", "s1", dict(body, visual={"samples": 9, "ranges": [{"kind": "away"}]}), call)
            self.assertEqual(first, {"summary": "ok", "findings": []})
            self.assertEqual(again, first)
            self.assertEqual(len(calls), 1)

    def test_analyst_cache_tracks_model_and_baseline_without_storing_secrets(self):
        self.call("finish", {"confirmed": True, "expected": 0})
        run = Mock(return_value={"summary": "ok", "findings": []})
        config = {"kind": "saved", "provider": "custom", "model": "a", "key": "fixture-key"}
        data = {"connection": config, "revision": 0, "retest": {"before": "旧回答"}}
        self.call("report", data, run)
        self.call("report", {**data, "connection": {**config, "key": "rotated"}}, run)
        self.assertEqual(run.call_count, 1)
        self.call("report", {**data, "connection": {**config, "analystModel": "b"}}, run)
        self.assertEqual(run.call_count, 2)
        self.call("report", {**data, "retest": {"before": "校对后"}}, run)
        self.assertEqual(run.call_count, 3)
        with self.db.db() as db:
            value = db.execute("SELECT analysis FROM takes WHERE id=?", (self.sid,)).fetchone()[0]
        self.assertNotIn("fixture-key", value)
        self.assertNotIn("旧回答", value)

    def test_judge_and_analyst_model_override_are_isolated(self):
        options = {"kind": "saved", "provider": "custom", "analystModel": "deep"}
        config = {"url": "http://localhost/v1/chat/completions", "key": "secret-test", "model": "fast"}
        body = {"connection": options, "material": "用于核对实验结果的项目测试材料"}
        with patch.object(server.provider_store, "get", return_value=config), patch.object(
            server, "chat_completion", return_value='{"action":"new"}'
        ) as chat:
            for role, model, timeout in [("judge", "fast", 12), ("analyst", "deep", 60)]:
                server.infer(role, body)
                sent, messages = chat.call_args.args
                self.assertEqual(sent["model"], model)
                self.assertEqual(chat.call_args.kwargs["timeout"], timeout)
                self.assertNotIn("connection", messages[1]["content"])
                self.assertNotIn("secret-test", messages[1]["content"])
        self.assertEqual(config["model"], "fast")
        self.assertIn("connection", body)

    def test_screening_run_detects_face_and_pose_in_parallel(self):
        import screening

        barrier = threading.Barrier(2)

        def lm(x, y):
            return SimpleNamespace(x=x, y=y, visibility=1.0)

        landmarks = [lm(0.5, 0.5)] * 33
        landmarks[11] = lm(0.40, 0.30)
        landmarks[12] = lm(0.60, 0.30)
        landmarks[23] = lm(0.43, 0.70)
        landmarks[24] = lm(0.57, 0.70)
        landmarks[0] = lm(0.50, 0.10)
        landmarks[15] = lm(0.20, 0.60)
        landmarks[16] = lm(0.80, 0.60)
        identity = [[1.0 if i == j else 0.0 for j in range(4)] for i in range(4)]

        class FaceModel:
            def __init__(self):
                self.calls = 0

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def detect(self, picture):
                self.calls += 1
                # 若两个模型被串行调用，先到的这一侧会超时失败。
                barrier.wait(timeout=5)
                return SimpleNamespace(facial_transformation_matrixes=[identity])

        class PoseModel:
            def __init__(self):
                self.calls = 0

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def detect(self, picture):
                self.calls += 1
                barrier.wait(timeout=5)
                return SimpleNamespace(pose_landmarks=[landmarks])

        face_model, pose_model = FaceModel(), PoseModel()

        class Landmarker:
            def __init__(self, model):
                self.model = model

            def create_from_options(self, options):
                return self.model

        options = lambda **kwargs: SimpleNamespace(**kwargs)
        fake_mp = SimpleNamespace(
            ImageFormat=SimpleNamespace(SRGB="srgb"),
            Image=lambda image_format, data: SimpleNamespace(image_format=image_format, data=data),
            tasks=SimpleNamespace(
                BaseOptions=options,
                vision=SimpleNamespace(
                    FaceLandmarkerOptions=options,
                    PoseLandmarkerOptions=options,
                    FaceLandmarker=Landmarker(face_model),
                    PoseLandmarker=Landmarker(pose_model),
                ),
            ),
        )

        class Frame:
            def __init__(self, t):
                self.time = t

            def to_ndarray(self, format=None):
                return "rgb-bytes"

        class Stream:
            def __init__(self):
                self.streams = SimpleNamespace(video=[object()])

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def decode(self, video=0):
                return [Frame(0.0), Frame(1.0), Frame(2.0)]

        fake_av = SimpleNamespace(open=Mock(return_value=Stream()))
        # Both landmarkers are doubles. Run independently of installed models and host performance tier.
        for name in ("face_landmarker.task", "pose_landmarker_lite.task"):
            (self.db.home / name).write_bytes(b"fixture")
        with patch.dict(sys.modules, {"av": fake_av, "mediapipe": fake_mp}), patch.object(sys, "path", sys.path.copy()):
            result = screening.run("fake.webm", interval_ms=950, parallel=True, vision_dir=self.db.home)
        # 两模型都在线程池中被调用，且每帧结果与 frame_state 直接计算一致。
        self.assertEqual(face_model.calls, 3)
        self.assertEqual(pose_model.calls, 3)
        state = screening.frame_state([landmarks], [identity])
        self.assertEqual(result["samples"], 3)
        self.assertEqual(result["to"], 2000)
        self.assertEqual(result["multi"], 0)
        self.assertEqual(result["pose"], True)
        self.assertEqual(result["ranges"], screening.ranges([(0, state), (1000, state), (2000, state)])[:40])

    def test_provider_store_separates_purposes_and_never_returns_secrets(self):
        from providers import ProviderStore

        with tempfile.TemporaryDirectory() as tmp, patch("providers.public_address", return_value=True):
            store = ProviderStore(Path(tmp) / "providers.json")
            saved = store.save(
                {
                    "preset": "moonshot",
                    "key": "secret-not-for-browser",
                    "use_training": True,
                    "use_research": True,
                }
            )
            self.assertNotIn("key", saved)
            self.assertNotIn("key", store.state()["saved"][0])
            self.assertEqual(store.active("training")["model"], "kimi-k3.2-flash")
            self.assertEqual(store.active("research")["id"], "moonshot")
            store.select("local", "training")
            self.assertIsNone(store.read()["active"]["training"])
            self.assertEqual(store.active("research")["id"], "moonshot")
            raw = store.path.read_text(encoding="utf-8")
            self.assertIn("secret-not-for-browser", raw)
            store.delete("moonshot")
            self.assertIsNone(store.active("research"))

    def test_saved_provider_key_stays_with_original_endpoint(self):
        from providers import ProviderError, ProviderStore
        with tempfile.TemporaryDirectory() as tmp, patch("providers.chat_completion") as send:
            store = ProviderStore(Path(tmp) / "settings.json")
            cfg = {"preset": "custom", "url": "http://localhost:11000/v1", "model": "fast"}
            store.save({**cfg, "key": "local-test-key"})
            store.save({**cfg, "model": "new"})
            self.assertEqual(store.get("custom")["key"], "local-test-key")
            other = {**cfg, "url": "http://localhost:11001/v1"}
            for action in (store.test, store.save):
                with self.assertRaisesRegex(ProviderError, "重新填写"):
                    action(other)
            send.assert_not_called()
            store.save({**other, "key": "new-local-key"})
            self.assertEqual(store.get("custom")["key"], "new-local-key")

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

        def fake_chat(connection, messages, *, json_mode=False, timeout=60):
            sent.update(connection=connection, messages=messages, json_mode=json_mode)
            return '```json\n{"summary": "表现稳健", "findings": []}\n```'

        with patch("server.chat_completion", side_effect=fake_chat):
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
        self.assertTrue(sent["json_mode"])
        system_prompt = sent["messages"][0]["content"]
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
        with patch.object(server, "studio", self.db):
            tls_http.enable_https(server.ensure_tls_certificate())
        thread = threading.Thread(target=tls_http.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(tls_http.shutdown)
        # A speculative connection without a handshake must not block other clients.
        with (
            patch.dict(os.environ, {"DAL_MOBILE_PORT": str(tls_http.server_port)}),
            patch.object(server, "studio", self.db),
            socket.create_connection(("127.0.0.1", tls_http.server_port), timeout=3),
        ):
            found = server.lan_info(http)
        self.assertTrue(found["lan"])
        self.assertEqual(found["scheme"], "https")
        self.assertTrue(all(u.startswith("https://") for u in found["urls"]))
        self.assertTrue(found.get("companion"))


    def test_device_profile_tiers_and_limits(self):
        self.addCleanup(setattr, booth, "_DEVICE_PROFILE", booth._DEVICE_PROFILE)
        expected = {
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
        cases = [
            (4, 8, True, "high"),
            (12, 16, False, "high"),
            (6, 8, False, "standard"),
            (12, 8, False, "standard"),
            (4, 4, False, "eco"),
        ]
        for cores, ram, gpu, tier in cases:
            with self.subTest(cores=cores, ram=ram, gpu=gpu), patch.dict(
                os.environ, {"DAL_PERF_TIER": ""}
            ), patch.object(booth.os, "cpu_count", return_value=cores), patch.object(
                booth, "_ram_gb", return_value=ram
            ), patch.object(booth, "_gpu_available", return_value=gpu):
                profile = booth.device_profile(force=True)
                self.assertEqual(profile["tier"], tier)
                self.assertEqual(profile["limits"], expected[tier])
        for tier in ("high", "standard", "eco"):
            with self.subTest(override=tier), patch.dict(
                os.environ, {"DAL_PERF_TIER": tier}
            ), patch.object(booth.os, "cpu_count", return_value=4), patch.object(
                booth, "_ram_gb", return_value=4
            ), patch.object(booth, "_gpu_available", return_value=False):
                self.assertEqual(booth.device_profile(force=True)["tier"], tier)

    def test_slides_ocr_runs_only_on_image_sparse_pages_and_marks_ocr(self):
        import io
        import zipfile
        import slides as slide_module

        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("[Content_Types].xml", "<Types/>")
            z.writestr("ppt/slides/slide1.xml", "sparse")
            z.writestr("ppt/slides/slide2.xml", "dense")
        dense = "正常文字页包含足够内容，不需要进行图片文字识别。" * 2

        def export(data, pages):
            for page in pages:
                page["image"] = "data:image/png;base64,AA=="
            return True

        with patch.object(slide_module, "local_export", side_effect=export), patch.object(
            slide_module.ocr, "available", return_value=True
        ), patch.object(
            slide_module.ocr, "extract_text", return_value="实验结果 42%"
        ) as extract_text, patch.object(
            booth, "device_profile", return_value={"limits": {"ocr_workers": 1, "ocr_max_pages": 24}}
        ):
            result = slide_module.document(
                buf.getvalue(),
                "pptx",
                None,
                lambda z: ["ppt/slides/slide1.xml", "ppt/slides/slide2.xml"],
                lambda raw: ["图"] if raw == b"sparse" else [dense],
            )
        self.assertEqual(extract_text.call_count, 1)
        self.assertIn("实验结果 42%", result["pages"][0]["text"])
        self.assertTrue(result["pages"][0]["ocr"])
        self.assertNotIn("ocr", result["pages"][1])
        self.assertIn("第 1 页含图片文字，已由本机 OCR 提取（建议人工核对关键数字）。", result["warnings"])

    def test_capabilities_includes_ocr_and_profile(self):
        import json
        from urllib.request import urlopen

        http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        thread = threading.Thread(target=http.serve_forever, daemon=True)
        thread.start()
        try:
            with urlopen(f"http://127.0.0.1:{http.server_port}/capabilities", timeout=5) as response:
                payload = json.load(response)
            self.assertIn("ocr", payload)
            self.assertIn("profile", payload)
            self.assertEqual(payload["ocr"], booth.has_ocr())
            self.assertIn(payload["profile"]["tier"], ("high", "standard", "eco"))
        finally:
            http.shutdown()
            http.server_close()
            thread.join(timeout=5)

    def test_paths_separate_writable_data_from_app_root_with_legacy_fallback(self):
        import json
        import os
        import tempfile
        from pathlib import Path
        from urllib.request import urlopen

        import paths

        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as legacy_tmp:
            legacy_root = Path(legacy_tmp)
            legacy_ocr = legacy_root / ".ocr"
            (legacy_ocr / "rapidocr_onnxruntime").mkdir(parents=True)
            with patch.dict(os.environ, {"DAL_HOME": tmp, "RESEARCH_HOME": ""}), patch.object(
                paths, "APP_ROOT", legacy_root
            ):
                for name in ("media", "vision", "ocr"):
                    install_dir = paths.engine_install_dir(name)
                    self.assertEqual(install_dir, Path(tmp) / "engines" / name)
                    self.assertFalse(install_dir.is_relative_to(legacy_root))

                self.assertEqual(paths.ocr_dir(), legacy_ocr)
                self.assertTrue(booth.has_ocr())

                user_ocr = Path(tmp) / "engines" / "ocr"
                (user_ocr / "rapidocr_onnxruntime").mkdir(parents=True)
                self.assertEqual(paths.ocr_dir(), user_ocr)
                self.assertTrue(booth.has_ocr())
                self.assertEqual(paths.providers_file(), Path(tmp) / "model-providers.json")
                self.assertEqual(paths.research_home(), Path(tmp) / "research")

                http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
                thread = threading.Thread(target=http.serve_forever, daemon=True)
                thread.start()
                try:
                    with urlopen(f"http://127.0.0.1:{http.server_port}/capabilities", timeout=5) as response:
                        payload = json.load(response)
                    self.assertEqual(payload["storage"]["data_home"], str(Path(tmp)))
                    self.assertEqual(payload["storage"]["ocr"], str(user_ocr))
                    self.assertTrue(payload["storage"]["readonly_app_root"])
                finally:
                    http.shutdown()
                    http.server_close()
                    thread.join(timeout=5)


    def test_utterances_preserves_word_and_segment_confidence(self):
        import math
        from types import SimpleNamespace

        from speech import utterances

        segments = [
            SimpleNamespace(
                text="清晰",
                start=0.0,
                end=1.0,
                avg_logprob=math.log(0.2),
                words=[
                    SimpleNamespace(word="清", start=0.0, end=0.5, probability=0.8),
                    SimpleNamespace(word="晰", start=0.5, end=1.0, probability=0.9),
                ],
            ),
            SimpleNamespace(
                text="回落",
                start=1.0,
                end=2.0,
                avg_logprob=math.log(0.6),
                words=[SimpleNamespace(word="回落", start=1.0, end=2.0)],
            ),
            SimpleNamespace(text="整句", start=2.0, end=3.0, avg_logprob=math.log(0.7), words=[]),
            SimpleNamespace(text="旧格式", start=3.0, end=4.0, words=[]),
            SimpleNamespace(
                text="兼容",
                start=4.0,
                end=5.0,
                words=[SimpleNamespace(word="兼容", start=4.0, end=5.0)],
            ),
        ]
        rows = list(utterances(segments))
        self.assertEqual(rows[0]["conf"], 0.85)
        self.assertEqual([piece["conf"] for piece in rows[0]["pieces"]], [0.8, 0.9])
        self.assertEqual(rows[1]["conf"], 0.6)
        self.assertNotIn("conf", rows[1]["pieces"][0])
        self.assertEqual(rows[2]["conf"], 0.7)
        self.assertEqual(rows[3], {"at": 3.0, "end": 4.0, "text": "旧格式"})
        self.assertNotIn("conf", rows[4])
        self.assertNotIn("conf", rows[4]["pieces"][0])

    def test_transcribe_without_model_says_how_to_install(self):
        with patch.object(booth, "ready", return_value=False), patch.dict(
            booth.ASR_INSTALL, {"error": "安装未完成，请检查网络"}
        ):
            with self.assertRaises(StateError) as raised:
                booth.transcribe(b"RIFF" + bytes(36) + b"WAVE")
        self.assertIn("安装本机语音识别", str(raised.exception))
        self.assertIn("安装未完成，请检查网络", str(raised.exception))

    def test_ocr_self_check_adds_the_engine_folder_inside_the_child(self):
        commands = []
        with patch.object(
            prepare_ocr.subprocess,
            "check_call",
            side_effect=lambda command, **options: commands.append((command, options)),
        ):
            prepare_ocr.install("rapidocr-onnxruntime", "rapidocr_onnxruntime")
        check, options = commands[1]
        self.assertIn("sys.path.insert", check[-1])
        self.assertNotIn("env", options)

    def test_mirror_switch_rewrites_the_frozen_download_template(self):
        frozen = "https://huggingface.co/{repo_id}/resolve/{revision}/{filename}"
        constants = SimpleNamespace(
            ENDPOINT="https://huggingface.co",
            HF_ENDPOINT="https://huggingface.co",
            HUGGINGFACE_CO_URL_TEMPLATE=frozen,
        )
        hub = ModuleType("huggingface_hub")
        hub.constants = constants
        with patch.dict(sys.modules, {"huggingface_hub": hub, "huggingface_hub.constants": constants}):
            with patch.dict(os.environ):
                os.environ.pop("HF_ENDPOINT", None)
                self.assertTrue(prepare_media.use_mirror())
                self.assertEqual(os.environ["HF_ENDPOINT"], "https://hf-mirror.com")
                self.assertEqual(constants.ENDPOINT, "https://hf-mirror.com")
                self.assertEqual(
                    constants.HUGGINGFACE_CO_URL_TEMPLATE,
                    frozen.replace("huggingface.co", "hf-mirror.com"),
                )
                self.assertFalse(prepare_media.use_mirror())


import http.client
import http.server
import threading
import urllib.parse

import benchmark
import server as server_module


class EngineRemoteBenchmarkTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), server_module.Handler)
        cls.httpd.daemon_threads = True
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()
        cls.origin = f"http://127.0.0.1:{cls.httpd.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.thread.join(timeout=3)

    def request(self, method, path, payload=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.httpd.server_port, timeout=5)
        body = None
        headers = {}
        if payload is not None:
            body = json.dumps(payload).encode("utf-8")
            headers = {"Content-Type": "application/json", "Origin": self.origin}
        connection.request(method, path, body=body, headers=headers)
        response = connection.getresponse()
        result = json.loads(response.read().decode("utf-8"))
        status = response.status
        connection.close()
        return status, result

    def test_engines_inventory_endpoint(self):
        status, result = self.request("GET", "/engines")
        self.assertEqual(status, 200)
        self.assertIn("profile", result)
        self.assertIn("storage", result)
        engines = {engine["id"]: engine for engine in result["engines"]}
        self.assertEqual(set(engines), {"asr", "vision", "ocr"})
        for engine in engines.values():
            self.assertIsInstance(engine["size_mb"], float)
            self.assertIn("install_url", engine)
            self.assertIn("status_url", engine)

    def test_mobile_remote_pairing_state_and_commands(self):
        with patch.object(
            server_module,
            "lan_info",
            return_value={"url": self.origin + "/", "lan": True},
        ):
            status, session = self.request("POST", "/remote/session", {})
        self.assertEqual(status, 200, session)
        self.assertEqual(len(session["token"]), 24)
        self.assertIn("remote?token=", session["url"])
        self.assertIn("<svg", session["qr"])
        self.assertTrue(session["lan"])
        token = session["token"]

        state = {
            "title": "软创冲刺",
            "page": 2,
            "total": 8,
            "outline": ["端侧识别", "无线遥控"],
            "speaker": "小王",
            "speakers": ["小王", "小李"],
            "phase": "现场演示",
            "remaining_sec": 95,
            "demo_active": True,
            "ignored": "不下发",
        }
        status, result = self.request(
            "POST", "/remote/state", {"token": token, "state": state}
        )
        self.assertEqual((status, result), (200, {"ok": True}))
        query = urllib.parse.urlencode({"token": token})
        status, result = self.request("GET", "/remote/state?" + query)
        self.assertEqual(status, 200)
        self.assertEqual(result["state"]["title"], "软创冲刺")
        self.assertEqual(result["state"]["page"], 2)
        self.assertNotIn("ignored", result["state"])

        status, result = self.request(
            "POST", "/remote/cmd", {"token": token, "action": "next", "value": "3"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(result["seq"], 1)
        status, result = self.request("GET", "/remote/poll?" + query + "&after=0")
        self.assertEqual(status, 200)
        self.assertEqual(result["seq"], 1)
        self.assertEqual(result["commands"][0]["action"], "next")
        self.assertEqual(result["commands"][0]["value"], "3")

        status, result = self.request("GET", "/remote/state?token=wrong-token")
        self.assertEqual(status, 403)
        self.assertEqual(result["error"], "遥控配对码无效或已过期")
        status, _ = self.request(
            "POST", "/remote/cmd", {"token": "wrong-token", "action": "prev"}
        )
        self.assertEqual(status, 403)

    def test_remote_advance_requires_current_stage_and_turn_id(self):
        with patch.object(server, "lan_info", return_value={"url": self.origin + "/", "lan": False}):
            _, data = self.request("POST", "/remote/session", {})
        token = data["token"]
        self.request("POST", "/remote/state", {"token": token, "state": {"phase": "answer", "turn_id": "b"}})
        for action, value, code in [("reply", "a", 409), ("end_talk", "b", 409), ("reply", "b", 200)]:
            self.assertEqual(self.request("POST", "/remote/cmd", {"token": token, "action": action, "value": value})[0], code)
        _, data = self.request("GET", "/remote/poll?token=" + token)
        self.assertEqual(len(data["commands"]), 1)

    def test_remote_expiry_and_close(self):
        with patch.object(server, "lan_info", return_value={"url": self.origin + "/", "lan": False}):
            _, first = self.request("POST", "/remote/session", {})
            _, second = self.request("POST", "/remote/session", {})
            self.assertEqual(self.request("POST", "/remote/close", {"token": first["token"]})[0], 403)
            self.assertEqual(self.request("POST", "/remote/close", {"token": second["token"]})[0], 200)
            self.assertEqual(self.request("GET", "/remote/state?token=" + second["token"])[0], 403)
            _, third = self.request("POST", "/remote/session", {})
            self.httpd.remote_session["updated"] -= server.REMOTE_TTL + 1
            self.assertEqual(self.request("POST", "/remote/cmd", {"token": third["token"], "action": "next"})[0], 403)
            self.assertIsNone(self.httpd.remote_session)

    def test_benchmark_report_markdown(self):
        report = {
            "generated_at": "2026-01-01T10:00:00+08:00",
            "profile": {
                "cpu_cores": 8,
                "ram_gb": 16.0,
                "gpu": False,
                "tier": "standard",
                "label": "标准档",
                "limits": {
                    "ocr_workers": 2,
                    "ocr_max_pages": 24,
                    "vision_interval_ms": 950,
                    "vision_parallel": True,
                    "sync_concurrency": 3,
                },
            },
            "bigint": [
                {"pairs": 1000, "elapsed_ms": 2.5},
                {"pairs": 5000, "elapsed_ms": 12.5},
            ],
            "vision": {
                "threads": 2,
                "serial_ms": 100.0,
                "parallel_ms": 53.5,
                "speedup": 1.87,
            },
            "inventory": {
                "storage": {"free_gb": 42.0},
                "engines": [
                    {
                        "name": "本机语音识别（Whisper base）",
                        "path": ".media",
                        "size_mb": 148.2,
                        "ready": True,
                    }
                ],
            },
        }
        markdown = benchmark.format_markdown(report)
        self.assertIn("标准档（standard）", markdown)
        self.assertIn("BigInt 配对敏感性复算", markdown)
        self.assertIn("5,000 对", markdown)
        self.assertIn("1.87×", markdown)
        self.assertIn("已装体积（MB）", markdown)

    def test_benchmark_live_measurements(self):
        report = benchmark.run_benchmark()
        self.assertEqual([row["pairs"] for row in report["bigint"]], [1000, 5000])
        for row in report["bigint"]:
            self.assertGreaterEqual(row["elapsed_ms"], 0)
        self.assertEqual(report["vision"]["threads"], 2)
        self.assertGreater(report["vision"]["speedup"], 0)
        self.assertIn(report["profile"]["label"], benchmark.format_markdown(report))


if __name__ == "__main__":
    unittest.main()
