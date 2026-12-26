"""Browser integration, using an isolated origin. No external model or microphone."""

import os
import subprocess
import sys
import tempfile
import threading
from io import BytesIO
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent
import paths

sys.path.insert(0, str(paths.deps_dir()))

from playwright.sync_api import sync_playwright

import server
from booth import Studio
from research.service import Service


def fixture(ext):
    buf = BytesIO()
    with ZipFile(buf, "w") as z:
        if ext == "docx":
            z.writestr(
                "word/document.xml",
                """<w:document xmlns:w="urn:w"><w:p/>
                <w:p><w:r><w:t>实测准确率达到 92%。</w:t></w:r></w:p></w:document>""",
            )
        else:
            z.writestr(
                "ppt/presentation.xml",
                """<p:presentation xmlns:p="urn:p" xmlns:r="urn:r">
                <p:sldIdLst><p:sldId r:id="B"/><p:sldId r:id="A"/></p:sldIdLst></p:presentation>""",
            )
            z.writestr(
                "ppt/_rels/presentation.xml.rels",
                """<Relationships>
                <Relationship Id="A" Type="type/slide" Target="slides/slide1.xml"/>
                <Relationship Id="B" Type="type/slide" Target="slides/slide2.xml"/></Relationships>""",
            )
            for j, phrase in enumerate(["我们采用 RAG 检索增强生成。", "实测准确率达到 96%。"], 1):
                z.writestr(f"ppt/slides/slide{j}.xml", f'<a:p xmlns:a="urn:a"><a:t>{phrase}</a:t></a:p>')
    return {"name": "材料." + ext, "mimeType": "application/octet-stream", "buffer": buf.getvalue()}


def run(browser, base):
    context = browser.new_context(
        viewport={"width": 1366, "height": 900}, permissions=["microphone", "camera"]
    )
    t = context.new_page()
    t.set_default_timeout(6500)
    errors = []
    calls = []
    t.on("pageerror", lambda e: errors.append(str(e)))
    t.on("request", lambda r: calls.append(r.url.split("/")[-1]))
    t.goto(base)

    def op(name):
        t.locator(f'[data-op="{name}"]:visible').first.click()

    def done():
        t.click("#modal-submit")
        t.wait_for_selector("#panel", state="hidden")

    def fit():
        for w in (360, 390, 760, 980, 1366):
            t.set_viewport_size({"width": w, "height": 850})
            assert t.evaluate("document.documentElement.scrollWidth<=innerWidth"), (
                w,
                t.inner_text("body")[:70],
            )

    def upload(button, files):
        with t.expect_file_chooser() as chooser:
            op(button)
        chooser.value.set_files(files)

    def recording():
        t.click("#test-device")
        # Headless Edge's fake camera driver can fail or hang on repeated open/close cycles.
        # Accept either a live video preview or the app's graceful audio-only fallback.
        t.wait_for_function(
            """() => {
                const feed = document.querySelector('#preview-feed')
                const info = document.querySelector('#device-info')?.textContent || ''
                return (feed && feed.videoWidth > 0) || (info.includes('已就绪') || info.includes('中断'))
            }""",
            timeout=18000,
        )
        if t.is_checked("#transcribe"):
            t.uncheck("#transcribe")
        if t.is_checked("#screening"):
            t.uncheck("#screening")
        t.uncheck("#read-q")
        assert t.is_disabled("#begin-take")
        t.check("#consent")
        t.click("#begin-take")
        t.wait_for_selector(".record-state.recording")

    def end():
        t.click("#end-defense")
        done()
        t.wait_for_selector("#assessment", timeout=20000)

    def answer(words):
        t.fill("#manual-answer", words)
        t.click("#reply")
        t.wait_for_selector("#question")

    def finished_sessions():
        return t.evaluate(
            """async()=>{ const {list}=await import('./library.mjs'); return list('sessions') }"""
        )

    t.wait_for_selector("#create")
    assert t.is_disabled("#create") and "bank" not in calls
    fit()
    upload("new-file", [fixture("docx"), fixture("pptx")])
    t.fill("#project-name", "演练项目")
    t.click("#create")
    t.wait_for_selector(".quick-check")
    assert not t.is_visible("#panel")
    assert "本地规则" in t.inner_text(".model-status")
    assert "96%" in t.inner_text(".quick-check")
    op("model")
    t.wait_for_selector("#modal-submit")
    assert not t.is_visible("#analyst-mode")
    t.click(".model-options > summary")
    t.check('[name=mode][value=manual]')
    assert t.is_visible("#provider-key") and not t.is_visible("#provider-url")
    assert not t.is_visible("#provider-model")
    t.click("#provider-advanced > summary")
    assert t.is_visible("#provider-url") and t.is_visible("#provider-model")
    op("closePanel")
    assert "96%" in t.inner_text("#deck-preview")
    fit()
    t.reload()
    t.wait_for_selector("#direct")
    assert not t.is_visible("#panel")
    op("direct")
    assert t.input_value("#people") == "1"
    assert not t.is_visible("#talk-limit") and not t.is_visible("#read-q")
    assert t.is_visible("#test-device") and t.is_visible("[data-op=quick-text]")
    t.click("#more-settings > summary")
    t.fill("#talk-limit", "4")
    op("lobby-model")
    t.wait_for_selector("#modal-submit")
    op("closePanel")
    assert t.input_value("#talk-limit") == "4"
    op("lobby-model")
    done()
    assert t.input_value("#talk-limit") == "4"
    recording()
    assert t.is_visible("#end-talk") and not t.is_visible("#question")
    assert "report" not in calls and "judge" not in calls
    assert not t.locator(".cite:visible").count()
    t.fill("#manual-answer", "准确率从 85% 提升至 95%。")
    t.wait_for_timeout(1100)
    op("next")
    t.fill("#manual-answer", "项目通过向量检索核对来源。")
    t.wait_for_timeout(850)
    op("prev")
    t.wait_for_timeout(520)
    op("end-talk")
    t.wait_for_selector("#question")
    assert "85%" in t.inner_text("#question")
    t.fill("#manual-answer", "草稿")
    op("projector")
    assert t.locator(".onair.projector").count() == 1
    op("projector")
    op("magnify")
    op("next")
    assert t.locator(".magnified").count() == 1
    op("magnify")
    assert t.input_value("#manual-answer") == "草稿"
    op("magnify")
    assert t.input_value("#page-select") == "0"
    op("magnify")
    answer("来源是一篇论文，我们自己测的是95%。")
    assert "同一组" in t.inner_text("#question")
    answer("不一样，但任务相同。")
    assert "结论" in t.inner_text("#question")
    t.fill("#manual-answer", "这两个数据集不能直接比较。")
    op("end-defense")
    op("closePanel")
    assert t.is_visible("#question") and "report" not in calls
    end()
    t.wait_for_function("Number.isFinite(document.querySelector('#player')?.duration)")
    t.wait_for_function("""async()=>{ const {list}=await import('./library.mjs'); return (await list('sessions'))[0]?.synced===true }""")
    assert calls.count("finish") == 1
    assert "材料待补" in t.inner_text(".judgment")
    history = finished_sessions()
    assert len(history) == 1 and history[0]["confirmed"] and history[0]["count"] >= 1
    assert [p["page"] for p in history[0]["pages"]] == [0, 1, 0, 1, 0]
    assert t.locator(".chapter").count() == 6
    op("toggle-transcript")
    assert "数据集不能直接比较" in t.inner_text("#dialogue-list")
    t.locator("#dialogue-list .speaker").last.click()
    assert "数据集不能直接比较" in t.inner_text("#assessment")
    op("toggle-transcript")
    t.locator(".chapter").nth(1).click()
    t.wait_for_function("document.getElementById('page-status').textContent.includes('幻灯片 2')")
    assert (
        abs(
            t.evaluate("document.getElementById('player').currentTime")
            - history[0]["pages"][1]["at"] / 1000
        )
        < 0.25
    )
    t.locator(".chapter").first.click()
    op("change-section")
    t.fill("input[name=goal]", "45")
    t.select_option("#edit-type", "split")
    done()
    t.wait_for_function("document.querySelectorAll('.chapter').length===7")
    op("change-section")
    t.select_option("#edit-type", "merge")
    done()
    t.wait_for_function("document.querySelectorAll('.chapter').length===6")
    fit()
    op("retry-piece")
    assert "45 秒" in t.inner_text(".prior")
    op("previous")
    t.wait_for_function("document.querySelector('#previous-take')?.readyState>0")
    assert "85%" in t.inner_text("#prior-media")
    t.select_option("#capture-mode", "text")
    assert not t.locator("#previous-take").count()
    t.check("#consent")
    t.click("#begin-take")
    t.fill("#manual-answer", "重新讲解研究目的与测试场景。")
    op("end-defense")
    done()
    t.wait_for_selector(".compare-takes")
    assert len(finished_sessions()) == 2
    op("correct")
    t.fill("textarea[name=word0]", "校对后的讲解内容。")
    done()
    assert "校对后" in t.inner_text(".spoken")
    op("all-takes")
    t.locator("[data-op=open-record]").last.click()
    t.wait_for_selector("#player")
    t.locator(".chapter").nth(3).click()
    op("retry-piece")
    t.select_option("#capture-mode", "text")
    t.click("#more-settings > summary")
    t.uncheck("#read-q")
    t.check("#consent")
    t.click("#begin-take")
    t.wait_for_selector("#question")
    assert "85%" in t.inner_text("#question")
    t.fill("#manual-answer", "数据集不同，不能比较，只能说明本组结果。")
    op("reply")
    end()
    assert "比较限制" in t.inner_text(".compare-takes")
    assert len(finished_sessions()) == 3
    t.locator("[data-key=home]").click()
    assert "2 场" in t.inner_text(".question-history")
    t.locator(".history-topic > summary").first.click()
    assert "数据集不同" in t.inner_text(".history-topic[open]")
    upload(
        "more-files", {"name": "新版.pptx", "mimeType": "application/octet-stream", "buffer": b"broken"}
    )
    t.wait_for_selector("#modal-submit")
    assert "未能读取" in t.inner_text("#panel")
    done()
    updated = fixture("pptx")
    updated["name"] = "V2.pptx"
    # Different content, same slide order. Keep the old version alive.
    updated["buffer"] += b"rev2"
    upload("more-files", updated)
    t.get_by_text("V2.pptx", exact=True).first.wait_for()
    assert "V2" in t.inner_text(".active-file")
    t.locator("#navigation [data-key=records]").click()
    t.locator("[data-op=open-record]").last.click()
    t.wait_for_selector("#player")
    assert "V1" in t.inner_text("#page-status")
    t.locator("[data-key=prep]").click()
    t.locator("[data-key=outline]").click()
    t.locator("#outline-form input").first.fill("保留这段")
    t.click("#outline-form button.primary")
    t.locator("[data-key=time]").click()
    t.fill("#time-form input[name=minutes]", "3")
    t.click("#time-form .primary")
    t.locator("[data-key=qa]").click()
    fit()
    t.locator("[data-op=filter][data-key=onsite]").click()
    assert not t.is_visible(".bank-list")
    assert t.locator("[data-op=go-to-question]").count() >= 4
    fit()
    t.locator("[data-op=go-to-question]").last.click()
    t.wait_for_selector("#player")
    t.wait_for_function("document.querySelector('#player').currentTime>0")
    assert "V1" in t.inner_text("#page-status")
    assert "追加追问" in t.inner_text("#assessment")
    assert "两个数据集" in t.inner_text(".spoken")
    t.locator("[data-key=prep]").click()
    t.locator("[data-key=qa]").click()
    t.locator("[data-op=filter][data-key=all]").click()
    t.click("#research")
    t.wait_for_selector("#research-goal")
    t.keyboard.press("Escape")
    t.click("#observe")
    t.click("#load-cues")
    t.fill("#clip-label", "实录")
    t.fill("#cue-text", "1\n00:00:01,000 --> 00:00:02,000\n评委：有哪些部署条件？")
    t.click("#parse")
    t.locator("[data-choose]").first.click()
    t.wait_for_selector('.bank-question:has-text("有哪些部署条件")')
    t.click("#audit-entry")
    t.fill("#target", "30")
    t.fill("#pairs", "A,100,70\nB,100,65")
    t.click("#attach")
    t.wait_for_selector('.bank-question:has-text("实验复算")')
    # Attaching an audit must never silently overwrite a deliberately selected first question.
    assert "有哪些部署条件" in t.inner_text(".bank-question.picked")
    t.locator(".bank-question.picked [data-op=pick]").click()
    assert not t.locator(".bank-question.picked").count()
    upload(
        "import-qa",
        {
            "name": "past.txt",
            "mimeType": "text/plain",
            "buffer": "评委：如何控制变量？\n答：固定样本。\n追问：能复算吗？".encode(),
        },
    )
    t.wait_for_selector('.bank-question:has-text("能复算吗")')
    assert "接续原题" in t.inner_text("main")
    op("direct")
    assert t.input_value("#talk-limit") == "3"
    t.select_option("#capture-mode", "video")
    t.click("#more-settings > summary")
    t.select_option("#people", "2")
    assert "全体成员" in t.inner_text("#consent-label")
    recording()
    assert not t.locator("#tools:visible").count()
    t.select_option("#speaker", "1")
    t.fill("#manual-answer", "有 500 名用户。")
    t.select_option("#speaker", "2")
    t.fill("#manual-answer", "其中有50人参加试用。")
    context.set_offline(True)
    t.wait_for_timeout(2100)
    t.click("#end-talk")
    t.wait_for_selector("#question")
    assert "500" in t.inner_text("#question")
    t.fill("#manual-answer", "500 人是注册用户，其中 50 人参与试用。")
    end()
    assert "尚未完成同步" in t.inner_text("main")
    context.set_offline(False)
    t.wait_for_selector("#sync-notice", state="detached", timeout=14000)
    assert "已解释" in t.inner_text(".log-row:last-child") or any(
        x.get("judgment", {}).get("status") == "resolved"
        for x in max(finished_sessions(), key=lambda s: s["created"])["segments"]
    )
    op("all-takes")
    topics = t.locator(".history-topic")
    count = topics.count()
    assert count >= 2
    topics.first.locator("summary").click()
    topics.first.locator('[data-op="link-topic"]').first.click()
    t.select_option("select[name=topic]", "0")
    done()
    assert topics.count() == count - 1
    t.reload()
    t.wait_for_selector(".history-topic")
    assert topics.count() == count - 1
    topics.first.locator("summary").click()
    topics.first.locator('[data-op="unlink-topic"]').first.click()
    t.wait_for_function("n => document.querySelectorAll('.history-topic').length === n", arg=count)
    t.click("#navigation [data-key=records]")
    t.locator(".retest-board + article [data-op=open-record]").first.click()
    op("remove-take")
    done()
    t.wait_for_selector("[data-op=open-record]")
    assert len(finished_sessions()) == 3
    t.click("#navigation [data-key=home]")
    op("direct")
    assert t.input_value("#people") == "2"
    assert not t.is_visible("#people")
    assert not errors, errors
    context.close()


def text_review_run(browser, base):
    context = browser.new_context(viewport={"width": 1366, "height": 900})
    t = context.new_page()
    t.set_default_timeout(6500)
    errors = []
    calls = []
    t.on("pageerror", lambda e: errors.append(str(e)))
    t.on("request", lambda r: calls.append(r.url))
    try:
        t.goto(base)
        assert "选择至少一份材料" in t.inner_text("#create-hint")
        t.click('[data-op="entry"][data-key="quick"]')
        t.select_option("#quick-talk", "5")
        t.select_option("#quick-ask", "1")
        t.fill("#source", "保留我输入的原稿")
        t.click('[data-op="quick-sample"]')
        t.keyboard.press("Escape")
        t.click('[data-op="entry"][data-key="text"]')
        t.click('[data-op="entry"][data-key="quick"]')
        assert t.input_value("#source") == "保留我输入的原稿"
        assert t.input_value("#quick-talk") == "5" and t.input_value("#quick-ask") == "1"
        t.fill("#source", "")
        t.click('[data-op="entry"][data-key="text"]')
        assert "再输入 10 字" in t.inner_text("#create-hint")
        t.fill(
            "#source",
            "智课助手\n问题与目标\n帮助教师及时了解学生疑问。\n解决方案\n使用检索增强生成并附讲义出处。\n验证成果\n两门课程四十组任务，平均耗时降低37.5%。",
        )
        t.fill("#project-name", "文字完整流程")
        t.click("#create")
        t.wait_for_selector(".quick-check")
        assert not t.is_visible("#panel")
        op_question = t.inner_text(".quick-check b").split(" · ", 1)[1]
        t.click(".quick-check [data-op=practice-item]")
        t.wait_for_selector("#qa-limit", state="attached")
        assert not t.locator("#talk-limit").count()
        t.evaluate("""() => {
            navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('denied', 'NotAllowedError') }
        }""")
        t.click("#test-device")
        t.wait_for_selector("#device-state:has-text('检测失败')")
        t.click("[data-op=quick-text]")
        assert t.input_value("#capture-mode") == "text" and t.is_disabled("#begin-take")
        t.click("#more-settings > summary")
        t.uncheck("#read-q")
        t.check("#consent")
        t.click("#begin-take")
        t.wait_for_selector("#question")
        assert op_question in t.inner_text("#question")
        t.fill("#manual-answer", "通过两门课程四十组任务做对照。")
        t.click("[data-op=end-defense]")
        t.click("#modal-submit")
        t.click("#navigation [data-key=home]")
        t.click("#direct")
        assert "汇报 5 分钟 + 问答 5 分钟" in t.inner_text("#session-summary")
        t.click("#more-settings > summary")
        t.fill("#talk-limit", "3")
        assert "汇报 3 分钟" in t.inner_text("#session-summary")
        t.select_option("#capture-mode", "text")
        t.uncheck("#read-q")
        t.check("#consent")
        t.click("#begin-take")
        t.fill("#manual-answer", "第一段说明课堂反馈问题。")
        t.press("#manual-answer", "Control+Enter")
        t.wait_for_function("document.querySelector('#typing-state')?.textContent==='已自动保存'")
        assert t.input_value("#manual-answer") == ""
        t.fill("#manual-answer", "第二段说明技术方案和验证结果。")
        t.click("#end-talk")
        t.wait_for_selector("#question")
        assert not t.locator("#live-voice").count()
        assert not t.locator("#reread").count()
        assert "文字作答中" in t.inner_text(".voice-text")
        t.fill("#manual-answer", "四十组任务均来自完整完成前后测试的同一批学生。")
        t.click("#reply")
        t.wait_for_function("document.querySelector('#manual-answer')?.value===''")
        t.click("#end-defense")
        t.click("#modal-submit")
        t.wait_for_selector("#assessment", timeout=20000)
        assert t.locator(".cinema-stage.text-only").count() == 1
        assert not t.locator("#playback").count()
        assert "文字练习复盘" in t.inner_text(".text-review-note")
        assert "未采集语音" in t.inner_text(".measurements")
        sessions = t.evaluate(
            """async()=>{ const {list}=await import('./library.mjs'); return list('sessions') }"""
        )
        assert len(sessions) == 2
        assert len(next(s for s in sessions if not s["target"])["cues"]) == 3
        for width in (360, 390, 760, 1366):
            t.set_viewport_size({"width": width, "height": 850})
            assert t.evaluate("document.documentElement.scrollWidth<=innerWidth"), width
        assert not any(url.endswith("/tts") for url in calls)
        assert not errors, errors
    finally:
        context.close()


def remote_run(browser, base, video=False):
    context = browser.new_context(viewport={"width": 1366, "height": 900}, permissions=["camera", "microphone"])
    mobile_context = browser.new_context(viewport={"width": 375, "height": 812}, ignore_https_errors=True)
    errors = []
    try:
        desktop = context.new_page()
        desktop.set_default_timeout(6500)
        desktop.on("pageerror", lambda error: errors.append(f"desktop: {error}"))
        desktop.goto(base, wait_until="domcontentloaded")
        with desktop.expect_file_chooser() as chooser:
            desktop.locator("[data-op=new-file]").first.click()
        chooser.value.set_files([fixture("docx"), fixture("pptx")])
        desktop.locator("#create").click()
        desktop.wait_for_selector("#direct")
        desktop.wait_for_selector("#panel", state="hidden")
        desktop.locator("#navigation [data-key=prep]").click()
        desktop.locator("[data-key=outline]").click()
        desktop.locator("#outline-form input").first.fill("第一张的提词")
        desktop.locator("#outline-form input").last.fill("第二张的提词")
        desktop.click("#outline-form button.primary")
        desktop.locator("[data-op=direct]:visible").first.click()
        desktop.wait_for_selector("#capture-mode")
        desktop.select_option("#capture-mode", "video" if video else "text")
        desktop.click("#more-settings > summary")
        if video:
            desktop.click("#test-device")
            desktop.wait_for_function("document.querySelector('#device-info')?.textContent.includes('就绪')")
            desktop.uncheck("#transcribe")
            desktop.uncheck("#screening")
        if desktop.locator("#read-q").is_checked():
            desktop.uncheck("#read-q")
        desktop.select_option("#people", "2")
        desktop.fill("#talk-limit", "4")
        desktop.check("#consent")
        desktop.locator("#begin-take").click()
        desktop.wait_for_selector("#page-select")
        with patch.dict(os.environ, {"DAL_MOBILE_PORT": "1"}):
            desktop.locator('[data-op="remote-pair"]').click()
            desktop.wait_for_selector("#modal-submit")
            assert "重新检测手机服务" in desktop.inner_text("#modal-submit")
            assert "遥控已开启" not in desktop.inner_text(".live-right")
        with desktop.expect_response(
            lambda response: response.url.endswith("/remote/session") and response.request.method == "POST"
        ) as pending:
            desktop.click("#modal-submit")
        session = pending.value.json()
        assert session["lan"] and session["url"].startswith("https://127.0.0.1:")
        desktop.wait_for_selector(".remote-qr svg")
        desktop.keyboard.press("Escape")

        mobile = mobile_context.new_page()
        mobile.on("pageerror", lambda error: errors.append(f"mobile: {error}"))
        mobile.on("requestfailed", lambda req: errors.append(f"module failed: {req.url.split('?')[0]}") if req.resource_type == "script" else None)
        mobile.goto(f"{base}/remote", wait_until="domcontentloaded")
        assert "缺少遥控配对码" in mobile.locator("#message").inner_text()
        mobile.goto(f"{base}/remote?token=invalid", wait_until="domcontentloaded")
        mobile.wait_for_function("document.querySelector('#message').textContent.includes('无效或已过期')")
        assert mobile.locator("#next").is_disabled() and mobile.locator("#demo").is_disabled()
        mobile.set_default_timeout(8000)
        # A remote-only QR never grants the full mobile workspace.
        mobile.goto(session["url"], wait_until="domcontentloaded")
        for route in ("/providers", "/config", "/lan-info"):
            assert mobile.evaluate("async url => (await fetch(url)).status", route) == 403
        assert mobile.evaluate("async () => (await fetch('/remote/session', {method:'POST', body:'{}'})).status") == 403
        mobile.wait_for_function("document.querySelector('#page').textContent.includes('第 1 / 2')")
        assert mobile.locator("#connection").inner_text() == "已连接主屏"
        assert mobile.locator("#prev").is_disabled() and not mobile.locator("#next").is_disabled()
        assert mobile.inner_text("#outline") == "第一张的提词"
        first_time = mobile.inner_text("#remaining")
        assert first_time == "04:00" or first_time.startswith("03:"), first_time
        mobile.wait_for_function("t => document.querySelector('#remaining').textContent !== t", arg=first_time)
        if video:
            desktop.fill("#manual-answer", "切换时保留这句")
            mobile.click("#view")
            desktop.wait_for_selector("#speaker-view #self:visible")
            mobile.wait_for_function("document.querySelector('#view').textContent.includes('演示视角')")
            mobile.click("#view")
            desktop.wait_for_selector(".stage-material:visible")
            assert desktop.input_value("#manual-answer") == "切换时保留这句"
            desktop.fill("#manual-answer", "")
        else:
            assert not mobile.is_visible("#view")
        mobile.locator("#speakers button").last.click()
        desktop.wait_for_function("document.querySelector('#speaker').value === '2'")
        mobile.locator("#next").click()
        desktop.wait_for_function("document.querySelector('#page-select')?.value === '1'")
        mobile.wait_for_function("document.querySelector('#page').textContent.includes('第 2 / 2')")
        assert mobile.inner_text("#outline") == "第二张的提词"
        assert mobile.locator("#next").is_disabled() and not mobile.locator("#prev").is_disabled()
        mobile.locator("#prev").click()
        desktop.wait_for_function("document.querySelector('#page-select')?.value === '0'")
        mobile.wait_for_function("document.querySelector('#page').textContent.includes('第 1 / 2')")
        mobile.locator("#demo").click()
        mobile.wait_for_function("document.querySelector('#demo').textContent.includes('结束')")
        mobile.locator("#demo").click()
        mobile.wait_for_function("document.querySelector('#demo').textContent.includes('开始')")
        for width in (375, 390):
            mobile.set_viewport_size({"width": width, "height": 812})
            assert mobile.evaluate("document.documentElement.scrollWidth<=innerWidth"), width
        desktop.fill("#manual-answer", "我们的准确率是99%。")
        assert mobile.inner_text("#advance") == "进入问答"
        mobile.click("#advance")
        desktop.wait_for_selector("#question")
        question = desktop.inner_text("#question")
        assert "96%" in question and "99%" in question, question
        mobile.wait_for_function("document.querySelector('#phase').textContent === '回答评委'")
        assert mobile.locator("#demo").is_disabled()
        desktop.fill("#manual-answer", "99% 是预期结果，我们尚未验证。")
        assert mobile.inner_text("#outline") == question
        assert mobile.inner_text("#advance") == "回答完毕"
        mobile.click("#advance")
        desktop.wait_for_function("q => document.querySelector('#question') && document.querySelector('#question').innerText !== q", arg=question)
        desktop.click("#end-defense")
        desktop.click("#modal-submit")
        mobile.wait_for_function("document.querySelector('#message').textContent.includes('无效或已过期')")
        assert mobile.locator("#next").is_disabled()
        assert "第一张的提词" not in mobile.inner_text("#outline")
        info = desktop.evaluate("async () => (await fetch('/lan-info')).json()")
        assert "/connect?ticket=" in info["url"] and info["url"] != session["url"]
        assert mobile.goto(info["url"].split("?")[0] + "?ticket=expired").status == 403
        landing = mobile.goto(info["url"])
        assert landing.status == 200, (landing.status, mobile.inner_text("body")[:150])
        mobile.wait_for_selector("#create")
        assert "ticket=" not in mobile.url and "dal_mobile" not in mobile.evaluate("document.cookie")
        assert mobile.evaluate("async () => (await fetch('/capabilities')).status") == 200
        # Repeated cold module loads must not lose a dependency to TLS backlog pressure.
        for _ in range(5):
            assert mobile.reload().status == 200
            mobile.wait_for_selector("#create")
        desktop.wait_for_selector("#assessment")
        assert "给出了具体说明" not in desktop.inner_text(".judgment")
        desktop.locator(".problem").filter(has_text="数据尚未验证").click()
        citations = desktop.locator("#assessment .cite").all_inner_texts()
        assert any("96%" in c for c in citations) and any("99%" in c for c in citations), citations
        assert not errors, errors
    finally:
        mobile_context.close()
        context.close()


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory() as tmp,
        patch.dict(os.environ, {"DAL_HOME": tmp, "RESEARCH_HOME": tmp}),
    ):
        server.studio = Studio(Path(tmp))
        server.provider_store = server.ProviderStore(Path(tmp) / 'models.json')
        server.research = Service("test", "test")
        import imageio_ffmpeg

        y4m = Path(tmp) / "fake-camera.y4m"
        subprocess.run(
            [
                imageio_ffmpeg.get_ffmpeg_exe(),
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=320x180:rate=15",
                "-t",
                "6",
                "-pix_fmt",
                "yuv420p",
                str(y4m),
            ],
            check=True,
        )
        with server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler) as http, sync_playwright() as p:
            threading.Thread(target=http.serve_forever, daemon=True).start()
            browser = p.chromium.launch(
                channel="msedge",
                headless=True,
                args=[
                    "--use-fake-device-for-media-stream",
                    "--use-fake-ui-for-media-stream",
                    f"--use-file-for-fake-video-capture={y4m}",
                ],
            )
            try:
                base = f"http://127.0.0.1:{http.server_port}"
                run(browser, base)
                text_review_run(browser, base)
                # Advertise a LAN companion while keeping TLS bound to loopback for the test.
                class PhoneHandler(server.Handler):
                    def local_client(self):
                        # Browser requests stand in for the phone, the local relay stays trusted.
                        return not self.headers.get("User-Agent", "").startswith("Mozilla/")

                with server.ThreadingHTTPServer(("127.0.0.1", 0), PhoneHandler) as phone:
                    phone.enable_https(server.ensure_tls_certificate())
                    phone.server_address = ("0.0.0.0", phone.server_port)
                    threading.Thread(target=phone.serve_forever, daemon=True).start()
                    try:
                        with patch.dict(os.environ, {"DAL_MOBILE_PORT": str(phone.server_port)}), patch.object(
                            server, "lan_addresses", return_value=["127.0.0.1"]
                        ):
                            remote_run(browser, base)
                            remote_run(browser, base, video=True)
                    finally:
                        phone.shutdown()
            finally:
                browser.close()
                http.shutdown()
    print(
        "PASS: both routes, consent, recording, multi-speaker questions, seeking, report, practice, versions, offline sync, deletion, Watch, phone remote"
    )
