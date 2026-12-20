"""Browser integration, using an isolated origin. No external model or microphone."""

import threading
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

from playwright.sync_api import sync_playwright

import server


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
    t = browser.new_page(viewport={"width": 1366, "height": 900})
    t.set_default_timeout(4500)
    errors = []
    t.on("pageerror", lambda e: errors.append(str(e)))
    network = []
    t.on("request", lambda req: network.append(req.url.split("/")[-1]))
    t.route("**/config", lambda r: r.fulfill(json={"codex": "ready", "configured": None}))
    t.goto(base)

    def fit():
        for width in (360, 390, 768, 1024, 1366):
            t.set_viewport_size({"width": width, "height": 850})
            assert t.evaluate("document.documentElement.scrollWidth<=innerWidth"), width

    def download(button):
        with t.expect_download() as dl:
            t.click(button)
        return dl.value.path().read_text(encoding="utf8")

    def submit(text):
        t.fill("#answer", text)
        old_box = t.query_selector("#answer")
        t.press("#answer", "Control+Enter")
        old_box.wait_for_element_state("hidden")

    fit()
    assert t.is_disabled("#advance") and t.locator(".question").count() == 0
    assert t.is_hidden("#research") and t.is_hidden("#audit-entry") and t.is_hidden("#observe")
    assert "知课" not in t.inner_text("body") and "专属题库" not in t.inner_text("body")
    t.click("#paste")
    t.fill("#source", "太短")
    assert t.is_disabled("#advance")
    assert "config" not in network
    t.fill("#source", "我们采用 RAG 检索增强生成，提供可核对的课件出处。\n平均检索时间缩短了 35%。")
    t.click("#advance")
    t.wait_for_selector("#provider-form")
    fit()
    assert "bank" not in network and t.is_hidden("#bank")
    assert t.is_checked("input[value=codex]")
    t.click("#edit-material")
    assert "35%" in t.input_value("#source")
    t.click("#advance")
    t.click("#offline")
    t.wait_for_selector("#start")
    assert not t.locator(".audit-summary").count() and "bank" not in network
    t.click("#audit-entry")
    assert t.input_value("#pairs") == ""
    t.fill(
        "#pairs",
        "编号,原值,新值\nA01,100,82\nA02,100,85\nA03,100,79\nA04,100,81\nA05,100,76\nA06,100,80\nA07,100,70\nA08,300,97",
    )
    t.click("#attach")
    t.wait_for_selector(".audit-summary")
    fit()
    assert "35%" in t.inner_text(".audit-summary")
    t.click("#bank .show-audit")
    assert "A08" in t.inner_text(".sensitivity") and "21%" in t.inner_text(".sensitivity")
    t.click('[data-probe="1"]')
    assert "A02" in t.inner_text(".probe")
    fit()
    t.keyboard.press("Escape")
    t.fill("#owner0", "技术组")
    booklet = download("#save")
    assert "技术组" in booklet and "第 2 行" in booklet
    t.click("#start")
    submit("我们采用 RAG 技术检索课件，统计了检索时间。")
    assert "8 对记录" in t.inner_text("#room h2")
    submit("我们测试的平均降幅是 67%。")
    assert "67%" in t.inner_text("#room h2")
    submit("原始测试记录显示降幅是 35%。")
    assert "A08" in t.inner_text("#room h2")
    submit("我还没做对照实验。")
    fit()
    report = download("#export")
    assert all(x in report for x in ("67%", "数字待核", "21%", "第 2 行", "A08"))
    t.click("#retry")
    assert "8 对记录" in t.inner_text("#room h2")
    t.once("dialog", lambda dlg: dlg.accept())
    t.click('nav [data-page="1"]')
    t.select_option("#selection", label="02 · 检索可靠性")
    t.click("#start")
    for idx, answer in enumerate(
        ["我们采用RAG检索增强生成", "我们设置相似度阈值为0.8", "还没有做过实验", "计划在100条样本上测试"]
    ):
        submit(answer)
        if idx == 1:
            assert "阈值" in t.inner_text("#room h2")
        if idx == 2:
            assert "最小验证" in t.inner_text("#room h2")
    assert "验证计划" in t.inner_text("#report")
    t.click("#again")
    t.click("#observe")
    assert not t.locator("#watch-demo").count()
    for expected in ("新增 3 句", "新增 0 句"):
        t.click("#load-cues")
        t.fill("#clip-label", "测试字幕")
        t.fill(
            "#cue-text",
            "1\n00:00:10,000 --> 00:00:12,000\n评委：检索怎么防止错引？\n\n2\n00:00:13,000 --> 00:00:15,000\n选手：拒答。\n\n3\n00:00:20,000 --> 00:00:23,000\n评委：如果换一门课还有效吗？\n\n4\n00:00:26,000 --> 00:00:29,000\n如何验证？",
        )
        t.click("#parse")
        assert expected in t.inner_text("#watch-status")

    t.click("#load-cues")
    t.fill("#clip-label", "")
    vtt = "WEBVTT\n\n00:00.200 --> 00:00.600\n<v 评委>为什么选择向量检索？"
    t.set_input_files("#subtitle", {"name": "时间轴.vtt", "mimeType": "text/vtt", "buffer": vtt.encode()})
    t.wait_for_function('document.getElementById("cue-text").value.includes("检索")')
    t.click("#parse")
    clip = t.locator(".watch-row").filter(has_text="导入字幕 · 时间轴")
    clip.locator("[data-inspect]").click()
    # One second of blank test video. No camera or capture of the user's screen.
    import subprocess

    import imageio_ffmpeg

    movie = subprocess.check_output(
        [
            imageio_ffmpeg.get_ffmpeg_exe(),
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=black:size=160x120:rate=25:duration=1",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "frag_keyframe+empty_moov",
            "-f",
            "mp4",
            "pipe:1",
        ]
    )
    t.set_input_files("#video-file", {"name": "test.mp4", "mimeType": "video/mp4", "buffer": movie})
    t.wait_for_function('document.querySelector("video").readyState >= 1')
    t.click("#seek")
    t.wait_for_function('Math.abs(document.querySelector("video").currentTime-.2)<.01')
    t.keyboard.press("Escape")
    clip.locator("[data-choose]").click()
    assert t.input_value("#owner1") == "技术组"
    t.click("#start")
    submit("我们采用向量检索。")
    assert "为什么选择向量检索" in t.inner_text("#room h2")
    t.once("dialog", lambda dlg: dlg.accept())
    t.click('nav [data-page="1"]')
    t.click("#observe")
    t.locator(".watch-row").filter(has_text="00:00:10").locator("[data-choose]").first.click()
    t.click("#start")
    submit("项目帮助学生检查引用。")
    t.click("#room [data-origin]")
    assert "提交后可在复盘" in t.inner_text("#origin")
    t.keyboard.press("Escape")
    submit("我们设置相似度阈值。")
    submit("目前还没做过实验。")
    submit("下一步计划补一个对照组。")
    assert "如果换一门课" in t.inner_text(".duel")
    t.click("#train-next")
    assert "如果换一门课" in t.locator(".question").first.inner_text()

    t.evaluate("""() => {
      window.testFile=new File(['1\\n00:00:02,100 --> 00:00:03,900\\n如何验证结果？'],'sample.srt')
      window.showDirectoryPicker=async()=>({name:'测试目录',async *entries(){
        yield ['sample.srt',{kind:'file',getFile:async()=>window.testFile}]
      }})
    }""")
    t.click("#observe")
    t.click("#folder")
    t.wait_for_function('document.querySelector("#watch-status").innerText.includes("新增 1 句")')
    t.click("#scan")
    t.wait_for_function('document.querySelector("#watch-status").innerText.includes("新增 0 句")')
    t.keyboard.press("Escape")
    t.evaluate("""() => {
      window.testFile=new File([window.testFile,'\\n\\n2\\n00:00:04,000 --> 00:00:04,500\\n数据来自哪里？'],'sample.srt')
      window.dispatchEvent(new Event('focus'))
    }""")
    t.wait_for_function('document.querySelector("#observe").textContent.includes("1")')
    t.click("#observe")
    t.click("#detach")
    t.keyboard.press("Escape")
    t.click("#back")
    assert t.locator(".question").count() == 0 and t.is_hidden("#research")
    t.set_input_files("#file", [fixture("pptx"), fixture("docx")])
    t.wait_for_function('document.getElementById("source").value.includes("92%")')
    t.click("#advance")
    t.click("#offline")
    assert t.locator(".case-source").count() == 0 and t.locator(".audit-summary").count() == 0
    card = t.locator(".question").filter(has_text="口径核对")
    assert "幻灯片 1" in card.inner_text() and "第 2 段" in card.inner_text()
    card.locator(".cite").first.click()
    assert "96%" in t.inner_text("#passage mark")
    t.click("#close")
    t.click("#back")
    t.click("#paste")
    t.fill("#source", "我们测试了两种算法，耗时缩短了35%。\n<script>throw 1</script>")
    t.click("#advance")
    t.click("#offline")
    t.click("#audit-entry")
    t.fill("#pairs", "A,1,1\nA,2,1")
    assert t.is_disabled("#attach")
    t.set_input_files(
        "#csv-file",
        {"name": "data.csv", "mimeType": "text/csv", "buffer": b"id,before,after\nA,100,75\nB,100,55"},
    )
    t.wait_for_selector("#attach:enabled")
    t.fill("#target", "40")
    assert "未达到" in t.inner_text("#out")
    t.click("#attach")
    t.wait_for_selector(".audit-summary")
    assert "自设目标" in t.inner_text("#bank")
    t.click("#back")
    t.set_input_files("#file", str(Path(__file__).with_name("ai.md")))
    t.wait_for_function('document.getElementById("source").value.includes("项目二")')
    t.set_input_files("#file", {"name": "invalid.pdf", "mimeType": "application/pdf", "buffer": b""})
    t.wait_for_selector("#notice:not(:empty)")
    assert "项目二" in t.input_value("#source")
    # Controlled model path. An invalid citation must not replace an original one.

    t.route(
        "**/bank",
        lambda r: r.fulfill(
            json={
                "items": [
                    {"id": 1, "quote": "虚构的来源", "q": "虚构问题", "hint": "hint", "follow": "follow"}
                ]
            }
        ),
    )
    t.route("**/ask", lambda r: r.fulfill(json={"q": "虚构追问", "anchor": "从未说过"}))
    t.reload()
    t.click("#paste")
    t.fill("#source", "课程项目采用 RAG 检索增强生成，降低错引。")
    t.click("#advance")
    t.click("#build")
    t.wait_for_selector("#notice:has-text('缺少可核对的原文')")
    assert t.is_visible("#connect") and not t.locator(".question").count()

    def valid_request(route):
        data = route.request.post_data_json
        assert data["connection"]["kind"] == "manual"
        first = data["candidates"][0]
        route.fulfill(
            json={"items": [{**first, "q": "模型提出的问题？", "hint": "准备依据", "follow": "证据？"}]}
        )

    t.unroute("**/bank")
    t.route("**/bank", valid_request)
    t.check("input[value=manual]")
    t.fill("#api-name", "test-model")
    t.fill("#api-url", "https://example.test/v1/chat/completions")
    t.fill("#api-key", "unit-test")
    t.click("#build")
    t.wait_for_selector("#start:visible")
    assert "模型提出的问题" in t.inner_text("#bank") and not t.input_value("#api-key")
    t.click("#start")
    submit("我们的系统使用RAG。")
    submit("阈值取0.8。")
    assert "阈值" in t.inner_text("#room h2")
    t.once("dialog", lambda d: d.accept())
    t.click('nav [data-page="0"]')
    t.once("dialog", lambda d: d.accept())
    t.click("#clear-material")
    assert not t.input_value("#source") and t.is_disabled("#advance")
    assert t.locator(".question").count() == 0 and not t.input_value("#api-key")
    assert not errors, errors
    t.close()


if __name__ == "__main__":
    server.key = None
    with server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler) as http, sync_playwright() as pw:
        threading.Thread(target=http.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(channel="msedge")
        try:
            run(browser, f"http://127.0.0.1:{http.server_port}")
        finally:
            browser.close()
            http.shutdown()
    print("PASS: D2 citations, paired audit, adaptive questions, retries, fallback and downloads")
