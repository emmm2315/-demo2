"""Deterministic tests for the shared engine. No network, credentials or canned production results."""

from __future__ import annotations

import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent / ".deps"))
from research.engine import Research, affinity, check_watch, consider_changes
from research.media import parse_tracks
from research.provider import ResearchError, Stopped
from research.service import Service
from research.sources import clean_url, html_page, public_address


def page(url):
    body = "屋顶试验记录显示多云时段电压波动，建议记录每小时天气和输出。" * 5
    if url.endswith("/manual"):
        body = "手册建议在相同照射条件下比较不同组件的功率。" * 6
    return {
        "title": "试验手册",
        "url": url,
        "text": body,
        "level": "page",
        "tracks": [],
        "videos": [],
        "links": [("照射条件手册", "https://docs.example.net/manual")],
    }


class ScriptedModel:
    provider = "chat"
    observations = ()

    def __init__(self):
        self.uses = []

    def ask(self, instruction, data, schema, **kwargs):
        self.uses.append({"web": kwargs.get("web", False)})
        if len(self.uses) == 1:
            return {
                "brief": "研究光伏组件的实测方法",
                "angles": ["照射条件"],
                "anchors": ["光伏组件", "屋顶试验"],
                "sources": [],
                "lookups": [{"channel": "web", "query": "屋顶试验"}],
            }
        if len(self.uses) == 2:
            ref = next(row["id"] for row in data["candidates"] if row["title"] == "照射条件手册")
            return {"picks": [{"id": ref, "purpose": "交叉核验"}], "lookups": [], "gaps": ["方法核对"]}
        source = next(b for x in data["evidence"] for b in x["blocks"] if "相同照射" in b["text"])
        valid = {
            "source": source["id"],
            "quote": "相同照射条件下比较不同组件的功率",
            "title": "控制变量",
            "fact": "需要相同照射条件",
            "project_quote": "对比两种光伏组件",
            "relevance": "需要排除天气",
            "action": "记录天气",
            "test": "保持同样光照",
            "question": "如何控制光照？",
            "hint": "对照",
            "priority": "high",
        }
        return {
            "summary": "照射条件",
            "findings": [valid, {**valid, "quote": "并不存在的原文数字", "question": "错误?"}],
            "watch": [{"source": source["id"], "reason": "追踪", "signal": "照射方法发生变化"}],
            "next_goal": "进一步研究天气",
            "limitations": [],
        }


def run():
    return Research(
        "寻找可复现的光伏组件实验",
        "项目目标是对比两种光伏组件的实际输出功率。",
        "对照方法",
        lambda *a, **k: None,
        threading.Event(),
        model=ScriptedModel(),
    )


class TestResearch(unittest.TestCase):
    def test_discover_follow_link_and_require_both_quotes(self):
        with (
            patch(
                "research.engine.search", return_value=[("屋顶试验", "https://docs.example.net/test", "")]
            ),
            patch("research.engine.read_page", side_effect=page),
        ):
            agent = run()
            result = agent.run()
        self.assertEqual(result["counts"]["reads"], 2)
        self.assertEqual(len(result["findings"]), 1)
        self.assertEqual(result["findings"][0]["url"], "https://docs.example.net/manual")
        self.assertTrue(result["watches"])
        self.assertIsNone(
            agent.match({**result["findings"][0], "source": "S2.1", "project_quote": "伪造的项目原文"})
        )
        self.assertIsNone(agent.match({**result["findings"][0], "source": "S404.3"}))

    def test_video_title_cannot_supply_a_quote(self):
        agent = run()
        row = agent.add("https://media.example.org/demo", "演示", "检索", "video")
        with patch("research.media.sample", return_value=None):
            agent.index(row, dict(page(row["url"]), level="metadata"))
        self.assertEqual(agent.blocks, {})
        self.assertEqual(agent.read["S1"]["level"], "metadata")

    def test_scoring_handles_multiple_channels_and_unrelated_same_prefix(self):
        agent = run()
        agent.anchors = ["南方公园图书研究院"]
        for i in range(99):
            agent.add(
                f"https://sample.example.com/{i}",
                f"南方公园图书研究院第{i}期",
                "研究院",
                "video" if i % 3 == 0 else "web",
            )
        self.assertEqual(len(agent.candidates(15, require_match=True)), 15)
        self.assertEqual(affinity("南方公园图鉴合集", agent.anchors), 0)

    def test_form_wrapped_article_and_millisecond_track(self):
        doc = '<html><title>样例</title><form><div id="vsb_content">全文在这里</div></form></html>'
        self.assertIn("全文在这里", html_page(doc.encode(), "https://docs.example.org/a")["text"])
        self.assertEqual(parse_tracks("WEBVTT\n\n00:01:32.310 --> 00:01:34.000\n对照方法")[0]["at"], 92)
        lobby = html_page(
            b"<html><title>live room</title><body>Generic lobby text</body></html>",
            "https://live.bilibili.com/1234",
        )
        self.assertEqual(lobby["level"], "metadata")

    def test_read_order_preserves_selected_priority(self):
        agent = run()
        candidates = [agent.add("https://test.org/" + str(i), str(i), "abc", "video") for i in range(5)]
        hits = []

        def get(url):
            return dict(page(url), level="metadata", text="Metadata for " + url)

        def preview(doc, *args):
            hits.append(doc["url"])
            return "sample", [{"at": 1, "text": "这是可以用于核验的演示片段。"}]

        with (
            patch("research.engine.read_page", side_effect=get),
            patch("research.media.sample", side_effect=preview),
        ):
            agent.collect(candidates)
        self.assertEqual(hits, [x["url"] for x in candidates[:3]])
        self.assertEqual(len(agent.blocks), 3)

    def test_example_free_application_boundary_and_resume(self):
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch("research.service.settings", return_value={"available": True, "provider": "chat"}),
            patch("research.engine.Model", side_effect=lambda *args: ScriptedModel()),
            patch(
                "research.engine.search", return_value=[("屋顶试验", "https://docs.example.net/test", "")]
            ),
            patch("research.engine.read_page", side_effect=page),
        ):
            path = Path(tmp) / "db.sqlite3"
            service = Service("one", "对比", path)
            data = {"goal": "光伏组件实测", "material": "项目目标是对比两种光伏组件的实际输出功率。"}
            uid = service.api("start", data)["id"]
            for _, worker in list(service.workers.values()):
                worker.join(timeout=6)
            other = Service("one", "对比", path)
            job = other.api("get", {"id": uid})
            self.assertEqual(job["state"], "complete")
            self.assertNotIn("material", job)
            self.assertNotIn("parent", job)
            self.assertEqual(len(job["findings"]), 1)
            other.api("forget", {"id": uid})
            self.assertEqual(other.history("default"), [])

    def test_private_and_credential_urls(self):
        for url in (
            "file:///x",
            "https://localhost/",
            "http://127.0.0.1/x",
            "http://[::1]/",
            "https://a:b@site.org",
            "javascript:alert(1)",
            "https://test.org/?api_key=123",
            "https://site.org:8137/",
        ):
            self.assertFalse(clean_url(url))
        with (
            patch("socket.getaddrinfo", return_value=[(0, 0, 0, 0, ("192.168.0.1", 443))]),
            self.assertRaises(ValueError),
        ):
            public_address("https://fake.example.org")

    def test_check_noisy_and_failed_probes(self):
        baseline = {"channel": "web", "query": "solar", "urls": ["https://a.org/"], "signal": "new data"}
        with patch("research.engine.search", return_value=[("new data", "https://a.org/", "")]):
            self.assertEqual(check_watch(baseline)["state"], "same")
        with patch("research.engine.search", side_effect=TimeoutError()):
            failed = check_watch(baseline)
        self.assertEqual(failed["state"], "failed")
        self.assertEqual(failed["urls"], baseline["urls"])
        with patch("research.engine.search", return_value=[("new data", "https://b.org/", "")]):
            changed = check_watch(failed)
            self.assertEqual(changed["delta"], ["https://b.org/"])
            self.assertEqual(check_watch(changed)["state"], "same")
        fake = ScriptedModel()
        fake.ask = lambda *args: {
            "leads": [
                {"quote": q, "id": "W0.0", "goal": "review", "why": "change"}
                for q in ("new data", "fabricated")
            ]
        }
        leads = consider_changes({"goal": "study", "summary": "notes"}, [changed], fake)
        self.assertEqual([x["quote"] for x in leads], ["new data"])

    def test_saved_cloud_provider_drives_research_and_watch(self):
        import research.provider as provider
        from providers import ProviderStore

        with tempfile.TemporaryDirectory() as tmp, patch("providers.public_address", return_value=True):
            store = ProviderStore(Path(tmp) / "providers.json")
            store.save({"preset": "deepseek", "key": "local-test-secret", "use_research": True})
            with (
                patch.object(provider, "provider_store", store),
                patch.object(provider.shutil, "which", return_value=None),
                patch.object(provider, "chat_completion", return_value='{"ok": true}') as call,
            ):
                info = provider.settings()
                self.assertTrue(info["available"])
                self.assertEqual(info["provider"], "chat")
                model = provider.Model(lambda *args: None, threading.Event())
                result = model.ask("测试", {"goal": "软创往年提问"}, {"type": "object"})
                self.assertEqual(result, {"ok": True})
                self.assertEqual(call.call_args.args[0]["id"], "deepseek")
                self.assertTrue(call.call_args.kwargs["json_mode"])

    def test_environment_key_drives_research_and_watch_without_saved_provider(self):
        import research.provider as provider
        from providers import ProviderStore

        with tempfile.TemporaryDirectory() as tmp:
            store = ProviderStore(Path(tmp) / "providers.json")
            with (
                patch.object(provider, "provider_store", store),
                patch.object(provider.shutil, "which", return_value=None),
                patch.dict(os.environ, {"LLM_API_KEY": "env-test-secret", "LLM_MODEL": "gpt-4o-mini"}),
                patch.object(provider, "chat_completion", return_value='{"ok": true}') as call,
            ):
                info = provider.settings()
                self.assertTrue(info["available"])
                self.assertEqual(info["provider"], "chat")
                self.assertEqual(info["model"], "gpt-4o-mini")
                model = provider.Model(lambda *args: None, threading.Event())
                result = model.ask("测试", {"goal": "软创往年提问"}, {"type": "object"})
                self.assertEqual(result, {"ok": True})
                connection = call.call_args.args[0]
                self.assertEqual(connection["id"], "environment")
                self.assertEqual(connection["key"], "env-test-secret")
                self.assertTrue(call.call_args.kwargs["json_mode"])

    def test_research_and_watch_do_not_block_each_other(self):
        import threading
        import time
        from unittest.mock import patch

        with tempfile.TemporaryDirectory() as tmp:
            svc = Service("x", "test", Path(tmp) / "queue.db")
            svc.save(
                {
                    "id": "watch",
                    "scope": "default",
                    "created": 1,
                    "state": "complete",
                    "events": [],
                    "watches": [{"id": "source"}],
                }
            )
            svc.research_workers["busy-research"] = (threading.Event(), None)
            started = threading.Event()
            release = threading.Event()

            def check(_watch):
                started.set()
                self.assertTrue(release.wait(2))
                return {"state": "same"}

            with patch("research.service.check_watch", side_effect=check) as call:
                try:
                    svc.submit("default", {"id": "watch"}, recheck=True)
                    self.assertTrue(started.wait(2))
                    self.assertIn("busy-research", svc.research_workers)
                finally:
                    release.set()
                deadline = time.time() + 2
                while svc.watch_workers and time.time() < deadline:
                    time.sleep(0.01)
                self.assertFalse(svc.watch_workers)
                call.assert_called_once()

    def test_watch_policy_persistence_and_due_trigger(self):
        import time
        from unittest.mock import patch

        with tempfile.TemporaryDirectory() as tmp:
            database = Path(tmp) / "queue.db"
            svc = Service("x", "test", database)
            svc.save(
                {
                    "id": "watch",
                    "scope": "default",
                    "created": 1,
                    "state": "complete",
                    "events": [],
                    "watches": [{"id": "source"}],
                }
            )
            result = svc.api(
                "watch_policy",
                {"id": "watch", "enabled": True, "interval_sec": 1800, "auto_triage": False},
            )
            self.assertTrue(result["watch_policy"]["enabled"])

            restored = Service("x", "test", database)
            policy = restored.get("default", "watch")["watch_policy"]
            self.assertEqual(policy["interval_sec"], 1800)
            due = policy["next_check_at"] + 1
            with patch("research.service.check_watch", return_value={"state": "changed"}) as call:
                self.assertEqual(restored.check_due_watches(now=due), ["watch"])
                deadline = time.time() + 2
                while restored.watch_workers and time.time() < deadline:
                    time.sleep(0.01)
                call.assert_called_once()
            saved = restored.get("default", "watch")
            self.assertEqual(saved["watch_policy"]["next_check_at"], due + 1800)
            self.assertEqual(saved["watch_policy"]["unread_changes"], 1)
            self.assertEqual(restored.history("default")[0]["watch_policy"], saved["watch_policy"])

    def test_engine_media_sampling_runs_in_parallel_without_blocking_pages(self):
        import threading
        from unittest.mock import patch
        from research.engine import Research

        agent = Research.__new__(Research)
        agent.attempted = set()
        agent.seen_text = set()
        agent.read = {}
        agent.blocks = {}
        agent.media_count = 0
        agent.media_tried = 0
        agent.keys = {"研究"}
        agent.cancel = threading.Event()
        agent.model = object()
        agent.event = lambda *args, **kwargs: None
        rows = [
            {
                "id": f"R{i}",
                "url": f"https://example.test/{i}",
                "title": f"页面 {i}",
                "via": "test",
                "purpose": "test",
            }
            for i in range(2)
        ]
        pages = {
            row["url"]: {
                "url": row["url"],
                "title": row["title"],
                "text": "研究正文" * 30 + row["id"],
                "level": "page",
                "videos": ["video"],
                "tracks": [],
                "links": [],
            }
            for row in rows
        }
        both_started = threading.Event()
        release = threading.Event()
        lock = threading.Lock()
        active = 0
        peak = 0

        def sample(*_args):
            nonlocal active, peak
            with lock:
                active += 1
                peak = max(peak, active)
                if active == 2:
                    both_started.set()
            try:
                self.assertTrue(release.wait(2))
                return "video", [{"text": "研究媒体转录", "at": 0}]
            finally:
                with lock:
                    active -= 1

        errors = []

        def collect():
            try:
                with (
                    patch("research.engine.read_page", side_effect=lambda url: pages[url]),
                    patch("research.engine.media.sample", side_effect=sample),
                ):
                    agent.collect(rows)
            except Exception as exc:
                errors.append(exc)

        worker = threading.Thread(target=collect)
        worker.start()
        self.assertTrue(both_started.wait(2))
        self.assertEqual(len(agent.read), 2)
        self.assertTrue(all(info["quotes"] for info in agent.read.values()))
        release.set()
        worker.join(2)
        self.assertFalse(worker.is_alive())
        self.assertEqual(errors, [])
        self.assertEqual(peak, 2)
        self.assertEqual(agent.media_count, 2)
        self.assertTrue(all(info["level"] == "video" for info in agent.read.values()))

    def test_recovery_isolation_and_stop(self):
        with tempfile.TemporaryDirectory() as tmp:
            svc = Service("x", "test", Path(tmp) / "queue.db")
            svc.save({"id": "abc", "state": "running", "scope": "a", "created": 100})
            self.assertEqual(svc.get("a", "abc")["state"], "interrupted")
            with self.assertRaises(ResearchError):
                svc.get("b", "abc")
            with self.assertRaises(ResearchError):
                svc.api("start", {"material": "", "goal": "no"})
            agent = run()
            agent.cancel.set()
            with self.assertRaises(Stopped):
                agent.check()


if __name__ == "__main__":
    unittest.main()
