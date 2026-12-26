"""Two offline Chat Completions endpoints, real Edge, fresh storage. No paid calls."""
import json
import os
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from smoke import Studio, Service, server, sync_playwright
from providers import ProviderStore

FIRST = "96%来自旧版测试，99%是团队的新目标。"
BEFORE = "99%只是预期结果，我们尚未验证。"
AFTER = "我们使用同一组100个样本复测，实测准确率为96%，已经修订演示稿。"
EVIDENCE = "补充实验记录：同一组100个样本复测，实测准确率为96%。"


class FakeModel(BaseHTTPRequestHandler):
    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        data = json.loads(req["messages"][1]["content"])
        role = req["model"]
        self.server.calls.append((role, data, self.headers.get("Authorization")))
        if self.server.fail and role == "fast":
            self.send_error(503)
            return
        if role == "fast":
            src = data["evidence"][0]
            last = data["context"][-1]
            result = {"action": "new", "source": src["id"], "anchor": src["example"][:8],
                      "q": "材料写的是96%，汇报中却是99%，这两组结果如何测量？", "gap": "核对测试口径"}
            if last["text"] == FIRST:
                result.update(action="follow", source=last["source"], anchor="团队的新目标",
                              q="你说99%是团队的新目标，这一数字是否已经过独立验证？", gap="区分实测和预期",
                              assessment={"segment": last["id"], "quote": "99%是团队的新目标", "status": "delivery",
                                          "reason": "未交代目标值是否经过复测", "action": "说明是否有独立验证。"})
            elif last["kind"] == "qa":
                result.update(action="finish", q="", anchor="", assessment={
                    "segment": last["id"], "quote": last["text"][:9], "status": "resolved",
                    "reason": "模拟模型认为已回答", "action": "核查样本"})
        else:
            result = {"summary": "伪造摘要不得显示", "findings": [{
                "segment": data["segments"][0]["id"], "quote": "这句话从未在本场出现",
                "type": "project", "title": "伪造发现", "impact": "模拟影响", "action": "模拟行动"}]}
            if data["retest"]:
                result["retest"] = {"status": "improved", "beforeQuote": BEFORE, "answerQuote": AFTER[:15],
                                     "materialQuote": EVIDENCE[7:21], "reason": "已新增样本数和实测记录，仍需人工核对。"}
        raw = json.dumps({"choices": [{"message": {"content": json.dumps(result, ensure_ascii=False)}}]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(raw)


def check(browser, base, fake):
    t = browser.new_page(viewport={"width": 1366, "height": 900})
    t.set_default_timeout(8500)
    errors = []
    t.on("pageerror", lambda e: errors.append(str(e)))
    t.goto(base)

    def begin():
        t.select_option("#capture-mode", "text")
        t.click("#more-settings > summary")
        t.uncheck("#read-q")
        t.check("#consent")
        t.click("#begin-take")

    def finish():
        t.click("#end-defense")
        with t.expect_response("**/studio/report") as pending:
            t.click("#modal-submit")
        assert pending.value.ok, pending.value.text()
        t.wait_for_function("document.querySelector('#turn-journal')?.textContent.includes('会后复核')")
        assert "伪造" not in t.inner_text("body")

    def latest():
        return t.evaluate("async () => (await (await import('./library.mjs')).list('sessions')).sort((a,b)=>b.created-a.created)[0]")

    t.click('[data-op=entry][data-key=text]')
    t.fill("#source", "我们的检索工具在实验样本中实测准确率为96%。")
    t.fill("#project-name", "端云联调")
    t.click("#create")
    t.locator('[data-op=model]').first.click()
    t.click(".model-options > summary")
    t.check('input[name=mode][value="saved:custom"]')
    t.select_option("#analyst-mode", "saved:deepseek")
    t.click("#modal-submit")
    t.click("#direct")
    begin()
    t.fill("#manual-answer", "我们的实测准确率为99%。")
    t.click("#end-talk")
    t.wait_for_selector("#question")
    assert "如何测量" in t.inner_text("#question"), t.inner_text("#question")
    t.fill("#manual-answer", FIRST)
    t.click("#reply")
    t.wait_for_function("document.querySelector('#question')?.textContent.includes('独立验证')")
    t.fill("#manual-answer", BEFORE)
    t.click("#reply")
    t.wait_for_function("() => document.querySelector('#reply') && !document.querySelector('#question').textContent.includes('独立验证')")
    assert not any(role == "deep" for role, *_ in fake.calls)
    finish()
    first = latest()
    assert first["segments"][2]["parent"] == first["segments"][1]["id"]
    assert first["segments"][2]["judgment"]["status"] == "project"
    assert first["segments"][2]["assessment"]["status"] == "resolved"
    assert not first["analysis"]["findings"]
    assert fake.calls[2][1]["context"][-1]["text"] == BEFORE
    assert any(e["event"] == "提交回答" for e in fake.calls[1][1]["journal"])
    assert fake.calls[-1][0] == "deep"
    t.click("#turn-journal summary")
    with t.expect_download() as job:
        t.click("[data-op=export-log]")
    raw = job.value.path().read_text("utf-8")
    log = json.loads(raw)
    assert "fixture-secret" not in raw and "fixture-secret" not in json.dumps(first)
    assert [e["seq"] for e in log["events"]] == list(range(1, len(log["events"]) + 1))
    assert log["turns"][2]["text"] == BEFORE
    if os.getenv("DAL_SAMPLE_DIR"):
        (Path(os.environ["DAL_SAMPLE_DIR"]) / "demo2-v1.json").write_text(raw, encoding="utf-8")
    for width in [375, 1366]:
        t.set_viewport_size({"width": width, "height": 850})
        assert t.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
    t.click('#navigation [data-key=home]')
    with t.expect_file_chooser() as chooser:
        t.locator("[data-op=more-files]").first.click()
    chooser.value.set_files({"name": "实测记录.txt", "mimeType": "text/plain", "buffer": EVIDENCE.encode()})
    t.wait_for_function("document.querySelector('.retest-board')?.textContent.includes('V2')")
    t.locator(".retest-board [data-op=retest]").first.click()
    t.wait_for_selector("#retest-evidence")
    choice = t.locator("#retest-evidence option").filter(has_text="实测记录.txt").first
    t.select_option("#retest-evidence", choice.get_attribute("value"))
    t.click("#modal-submit")
    begin()
    t.wait_for_selector("#question")
    assert "独立验证" in t.inner_text("#question")
    t.fill("#manual-answer", AFTER)
    t.click("#reply")
    t.wait_for_selector(".procedural-actions [data-op=end-defense]")
    finish()
    second = latest()
    assert second["versionNumber"] == 2 and second["target"]["sid"] == first["id"]
    assert second["analysis"]["retest"]["status"] == "improved", second["analysis"]
    assert fake.calls[-1][1]["retest"]["before"] == BEFORE
    assert any(e["event"] == "合并判断" for e in fake.calls[-1][1]["retest"]["priorEvents"])
    assert not second.get("confirmation")
    t.click("[data-op=confirm-retest]")
    t.fill("textarea[name=note]", "已对照同一组样本的实测记录。")
    t.click("#modal-submit")
    t.wait_for_selector("[data-op=undo-retest]")
    if os.getenv("DAL_SAMPLE_DIR"):
        t.click("#turn-journal summary")
        with t.expect_download() as job:
            t.click("[data-op=export-log]")
        job.value.save_as(Path(os.environ["DAL_SAMPLE_DIR"]) / "demo2-v2.json")
    t.reload()
    t.wait_for_function("document.querySelector('.retest-board')?.textContent.includes('已确认通过 1 场')")
    t.click('#navigation [data-key=records]')
    t.locator(".retest-board + article [data-op=open-record]:visible").first.click()
    t.wait_for_selector("[data-op=undo-retest]")
    t.click("[data-op=correct]")
    t.click("#modal-submit")
    t.wait_for_selector("#panel", state="hidden")
    assert latest().get("confirmation"), "a no-op correction must preserve human approval"
    t.click("[data-op=correct]")
    t.fill("textarea[name=word0]", "99%仍未验证，需要补充实测记录。")
    t.click("#modal-submit")
    t.wait_for_function("document.querySelector('.retest-result')?.textContent.includes('待补材料')")
    t.wait_for_function("document.querySelectorAll('#turn-journal .journal-event').length && document.querySelector('#turn-journal').textContent.split('会后复核').length>=3")
    assert not latest().get("confirmation")
    assert not latest()["analysis"].get("retest")
    t.click('#navigation [data-key=home]')
    t.locator('[data-op=model]').first.click()
    t.select_option("#analyst-mode", "same")
    t.fill("[name=analystModel]", "deep-same-account")
    t.click("#modal-submit")
    t.wait_for_selector("#panel", state="hidden")
    t.reload()
    t.wait_for_selector("#direct")
    fake.fail = True
    t.click("#direct")
    t.wait_for_selector(".judge-model-row", state="attached")
    assert "deep-same-account" in t.text_content(".judge-model-row")
    begin()
    t.fill("#manual-answer", "演示系统的检索过程。")
    t.click("#end-talk")
    t.wait_for_selector("#question")
    t.fill("#manual-answer", "这个环节还需要更多解释。")
    t.click("#reply")
    t.wait_for_function("() => document.querySelector('#reply') && document.querySelector('#manual-answer').value === ''")
    count = len(fake.calls)
    t.fill("#manual-answer", "这个环节还需要更多解释。")
    t.click("#reply")
    t.wait_for_function("() => document.querySelector('#reply') && document.querySelector('#manual-answer').value === ''")
    assert len(fake.calls) == count
    finish()
    assert len([e for e in latest()["journal"] if e["event"] == "本地接管"]) == 2
    assert fake.calls[-1][0] == "deep-same-account"
    for role, data, auth in fake.calls:
        assert auth == "Bearer fixture-secret-" + ("fast" if role == "deep-same-account" else role)
        assert "connection" not in data and "fixture-secret" not in json.dumps(data)
        assert "baselineId" not in data
    t.click('#navigation [data-key=records]')
    t.locator(f'[data-op=delete-record][data-key="{first["id"]}"]:visible').first.click()
    t.click("#modal-submit")
    t.wait_for_selector("#panel", state="hidden")
    child = t.evaluate("async id => (await import('./library.mjs')).get('sessions', id)", second["id"])
    assert child["baselineInvalidated"] and child["target"]["removed"]
    assert child["target"]["sid"] is None and child.get("analysis") is None
    assert child["segments"][0]["text"] and child["journal"][-1]["event"] == "复测基准已删除"
    assert not errors, errors
    t.close()
    print("PASS: role routing, logger, unverified answer, versioned retest, confirmation, correction, fallback")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {"DAL_HOME": tmp, "RESEARCH_HOME": tmp}), \
         ThreadingHTTPServer(("127.0.0.1", 0), FakeModel) as fake, \
         server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler) as http, sync_playwright() as pw:
        server.studio = Studio(Path(tmp))
        server.provider_store = ProviderStore(Path(tmp) / "models.json")
        server.research = Service("test", "test")
        fake.calls = []
        fake.fail = False
        for preset, role in [("custom", "fast"), ("deepseek", "deep")]:
            server.provider_store.save({"preset": preset, "url": f"http://127.0.0.1:{fake.server_port}/v1",
                                        "model": role, "key": "fixture-secret-" + role})
        for h in (fake, http):
            threading.Thread(target=h.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(channel="msedge", headless=True)
        try:
            check(browser, f"http://127.0.0.1:{http.server_port}", fake)
        finally:
            browser.close()
            http.shutdown()
            fake.shutdown()
