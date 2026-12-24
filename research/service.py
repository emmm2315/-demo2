"""Loopback application boundary, bounded workers and durable research history."""

from __future__ import annotations

import ipaddress
import json
import os
import re
import socket
import sqlite3
import threading
import time
import urllib.parse
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path

from .engine import Research, check_watch, consider_changes
from .media import ready
from .provider import Model, ResearchError, Stopped, settings
from .sources import fingerprint

ROOT = Path(__file__).resolve().parent
ASSETS = {"research.mjs": "text/javascript; charset=utf-8", "research.css": "text/css; charset=utf-8"}
LIVE = {"running", "checking", "stopping"}


class Service:
    def __init__(self, app, task, database=None):
        self.app = app
        self.task = task
        home = Path(
            os.getenv("RESEARCH_HOME") or Path(os.getenv("LOCALAPPDATA") or Path.home()) / "LocalResearch"
        )
        self.database = Path(database) if database else home / f"{app}.sqlite3"
        self.workers = {}
        self.lock = threading.RLock()
        self.initialized = False

    def open(self):
        self.database.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.database, timeout=7)
        if not self.initialized:
            db.execute(
                "CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,scope TEXT,stamp REAL,body TEXT)"
            )
            db.commit()
            self.initialized = True
        return db

    def save(self, job):
        with self.lock, closing(self.open()) as db:
            db.execute(
                "INSERT OR REPLACE INTO runs VALUES(?,?,?,?)",
                (job["id"], job["scope"], job["created"], json.dumps(job, ensure_ascii=False)),
            )
            db.commit()

    def recover(self, row):
        job = json.loads(row[0])
        if job["state"] in LIVE and job["id"] not in self.workers:
            job.update(state="interrupted", message="服务已经重启，上一轮没有完成。可用原材料重试。")
        return job

    def get(self, scope, uid):
        with self.lock, closing(self.open()) as db:
            row = db.execute("SELECT body FROM runs WHERE id=? AND scope=?", (uid, scope)).fetchone()
            if not row:
                raise ResearchError("未找到该条研究。")
            return self.recover(row)

    def history(self, scope):
        with self.lock, closing(self.open()) as db:
            jobs = [
                self.recover(row)
                for row in db.execute(
                    "SELECT body FROM runs WHERE scope=? ORDER BY stamp DESC LIMIT 30", (scope,)
                )
            ]
            return [
                {k: j.get(k) for k in ("id", "goal", "state", "created", "counts", "project")}
                for j in jobs
            ]

    def submit(self, scope, data, recheck=False):
        with self.lock:
            if self.workers:
                raise ResearchError("当前已有研究任务，请等待完成或先停止。")
            if recheck:
                job = self.get(scope, data.get("id", ""))
                if not job.get("watches"):
                    raise ResearchError("没有可复查的线索。")
                if time.time() - job.get("checked", 0) < 45:
                    raise ResearchError("刚刚复查过，请稍后再试。")
                job["state"] = "checking"
                job["review_changes"] = data.get("review") is True
                material = ""
            else:
                goal = data.get("goal")
                material = data.get("material")
                if not isinstance(goal, str) or not 4 <= len(goal.strip()) <= 800:
                    raise ResearchError("请写下 4 到 800 字的研究目标。")
                if not isinstance(material, str) or not 10 <= len(material.strip()) <= 500000:
                    raise ResearchError("请先导入或填写项目材料（至少 10 字）。")
                if not settings()["available"]:
                    raise ResearchError("研究模型未配置。请登录 Codex CLI 或配置兼容接口。")
                material = material.strip()
                job = {
                    "id": uuid.uuid4().hex,
                    "app": self.app,
                    "scope": scope,
                    "goal": goal.strip(),
                    "project": fingerprint(material),
                    "chars": len(material),
                    "created": time.time(),
                    "state": "running",
                    "events": [],
                    "provider": settings()["provider"],
                    "stage": 0,
                }
                if data.get("parent"):
                    parent = self.get(scope, data["parent"])
                    job["parent"] = parent["id"]
                    job["revised"] = parent["project"] != job["project"]
            job.pop("message", None)
            cancel = threading.Event()
            self.save(job)
            worker = threading.Thread(
                target=self._work, args=(job, material, cancel, recheck), daemon=True
            )
            self.workers[job["id"]] = (cancel, worker)
            worker.start()
            return {"id": job["id"]}

    def _work(self, job, material, cancel, recheck):
        def event(kind, label, **meta):
            if cancel.is_set():
                raise Stopped()
            if "stage" in meta:
                job["stage"] = meta["stage"]
            job["events"].append({"kind": kind, "label": label, "time": time.time(), **meta})
            job["events"] = job["events"][-170:]
            self.save(job)

        runner = None
        try:
            if recheck:
                event("phase", "复查已选来源与发现式查询，保留失败项的原基线。")
                with ThreadPoolExecutor(max_workers=4) as pool:
                    watches = list(pool.map(check_watch, job["watches"]))
                if cancel.is_set():
                    raise Stopped()
                different = sum(x["state"] == "changed" for x in watches)
                errors = sum(x["state"] == "failed" for x in watches)
                if different and job.get("review_changes"):
                    model = Model(event, cancel)
                    event("watch", "发现变化，核对新证据与已有结论。")
                    leads = consider_changes(job, watches, model)
                    known = {v["url"] + v["quote"] for v in job.get("leads", [])}
                    job["leads"] = (
                        [v for v in leads if v["url"] + v["quote"] not in known] + job.get("leads", [])
                    )[:20]
                    job["usage"].extend(model.uses)
                    event("watch", f"筛出 {len(leads)} 条值得复查的线索。")
                job["watches"] = watches
                job["checked"] = time.time()
                event("watch", f"{different} 项有变化，{errors} 项暂不可用。")
            else:
                task = self.task
                if job.get("parent"):
                    parent = self.get(job["scope"], job["parent"])
                    changes = [
                        {
                            "title": w["title"],
                            "signal": w["signal"],
                            "delta": w.get("delta", [])[:4],
                            "url": w.get("url", ""),
                        }
                        for w in parent.get("watches", [])
                        if w.get("state") == "changed"
                    ]
                    task += (
                        "\n这是一次后续研究。优先复核本轮变化与上次尚未解决的事项，丢弃过时建议。"
                        + json.dumps(
                            {
                                "previous": parent.get("summary", ""),
                                "unknown": parent.get("limitations", []),
                                "changes": changes,
                                "material_updated": job["revised"],
                            },
                            ensure_ascii=False,
                        )
                    )
                if len(material) > 26000:
                    event("notice", "项目较长，本轮读取首 18000 字和末 8000 字。")
                    material = material[:18000] + "\n[…中间省略…]\n" + material[-8000:]
                runner = Research(job["goal"], material, task, event, cancel)
                result = runner.run()
                if cancel.is_set():
                    raise Stopped()
                job.update(result)
                event(
                    "done",
                    f"已核对 {len(result['findings'])} 项发现，保留 {len(result['watches'])} 条观察线索。",
                    stage=5,
                )
            job.update(state="complete")
        except Stopped:
            job.update(state="complete" if recheck else "stopped", message="已停止。")
        except Exception as exc:  # noqa: BLE001 - persist a terminal state for every worker
            label = (
                str(exc)
                if isinstance(exc, ResearchError)
                else f"研究执行中断（{type(exc).__name__}）。可重新开始。"
            )
            job.update(state="complete" if recheck else "error", message=label)
        finally:
            if runner:
                job.update(runner.evidence())
            job["finished"] = time.time()
            with self.lock:
                try:
                    self.save(job)
                finally:
                    self.workers.pop(job["id"], None)

    def api(self, action, data):
        scope = str(data.get("scope", "default"))
        if not re.fullmatch(r"[a-zA-Z0-9_-]{1,40}", scope):
            raise ResearchError("应用范围无效。")
        uid = str(data.get("id", ""))
        if action == "list":
            return {**settings(), "media": ready(), "history": self.history(scope)}
        if action == "start":
            return self.submit(scope, data)
        if action == "check":
            return self.submit(scope, data, True)
        job = self.get(scope, uid)
        if action == "get":
            return job
        if action == "stop":
            with self.lock:
                if uid in self.workers:
                    self.workers[uid][0].set()
            return {"ok": True}
        if action == "forget":
            with self.lock, closing(self.open()) as db:
                if uid in self.workers:
                    raise ResearchError("请先停止研究。")
                db.execute("DELETE FROM runs WHERE id=? AND scope=?", (uid, scope))
                db.commit()
            return {"ok": True}
        raise ResearchError("未知请求。")

    def handle(self, handler):
        path = handler.path.split("?", 1)[0]
        if not path.startswith("/research/"):
            return False
        action = path[len("/research/") :]
        mime = "application/json; charset=utf-8"

        def send(data, status=200, content=mime):
            raw = data if isinstance(data, bytes) else json.dumps(data, ensure_ascii=False).encode()
            handler.send_response(status)
            handler.send_header("Content-Type", content)
            handler.send_header("Cache-Control", "no-store")
            handler.send_header("X-Content-Type-Options", "nosniff")
            handler.send_header("Content-Length", str(len(raw)))
            handler.end_headers()
            handler.wfile.write(raw)
            return True

        if handler.command == "GET" and action in ASSETS:
            return send((ROOT / action).read_bytes(), content=ASSETS[action])
        host = handler.headers.get("Host", "")
        port = handler.server.server_port
        origin = handler.headers.get("Origin", "")
        scheme = "https" if getattr(handler.server, "secure", False) else "http"
        try:
            h = urllib.parse.urlsplit("//" + host)
            o = urllib.parse.urlsplit(origin)
            h_name = (h.hostname or "").lower().rstrip(".")
            o_name = (o.hostname or "").lower().rstrip(".")
            h_port = h.port or (443 if scheme == "https" else 80)
            o_port = o.port or (443 if o.scheme == "https" else 80)
            try:
                ip = ipaddress.ip_address(h_name)
                local_host = bool(ip.is_loopback or ip.is_private or ip.is_link_local)
            except ValueError:
                local_host = h_name in ("localhost", socket.gethostname().lower())
            valid_origin = (
                local_host
                and bool(h_name)
                and o_name == h_name
                and o.scheme == scheme
                and o_port == h_port
                and h_port == port
            )
        except ValueError:
            valid_origin = False
        if (
            handler.command != "POST"
            or not valid_origin
            or handler.headers.get_content_type() != "application/json"
        ):
            return send({"error": "仅限本机同源请求。"}, 403)
        try:
            size = int(handler.headers.get("Content-Length", 0))
            if not 1 <= size <= 2400000:
                raise ValueError()
            data = json.loads(handler.rfile.read(size))
            if not isinstance(data, dict):
                raise TypeError()
            return send(self.api(action, data))
        except ResearchError as exc:
            return send({"error": str(exc)}, 400)
        except (ValueError, TypeError, sqlite3.Error, OSError):
            return send({"error": "无法读取本地记录或请求格式不正确。"}, 400)
