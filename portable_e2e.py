"""Windows portable acceptance. Runs a hidden WebView2 with a disposable profile."""
import argparse
import hashlib
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import traceback
import uuid
import zipfile
from pathlib import Path


def webview_probe(mode, port):
    # Invoked only by the packaged pythonw.exe. Keep the real application's
    # single-instance mutex and profile entirely separate from this probe.
    home = Path(os.environ["DAL_HOME"])
    result = home / (mode + ".txt")
    try:
        assert sys.stderr is None and sys.stdout is None, repr((sys.stderr, sys.stdout))
        import desktop
        import webview
        from webview.platforms.edgechromium import EdgeChrome

        desktop.MUTEX_NAME = "Local\\DaLianProbe-" + uuid.uuid4().hex
        desktop.show_message = lambda *_args, **_kw: None
        create = webview.create_window
        output = home / "log.json"

        def save_without_dialog(self, sender, args):
            # Exercise the actual download rather than opening a native file picker.
            if not webview.settings["ALLOW_DOWNLOADS"]:
                args.Cancel = True
                return
            args.ResultFilePath = str(output)
            args.Handled = True

        EdgeChrome.on_download_starting = save_without_dialog

        def create_hidden(*args, **kwargs):
            window = create(*args, **kwargs, hidden=True, focus=False)

            def probe():
                js = window.evaluate_js

                def wait(condition):
                    end = time.monotonic() + 14
                    while time.monotonic() < end:
                        if js("Boolean(" + condition + ")"):
                            return
                        time.sleep(0.12)
                    raise AssertionError(condition + " | " + js("document.body.innerText.slice(-700)"))

                def click(selector):
                    el = "document.querySelector(" + json.dumps(selector) + ")"
                    wait(el + " && !" + el + ".disabled")
                    js(el + ".click()")

                def fill(selector, value):
                    el = "document.querySelector(" + json.dumps(selector) + ")"
                    wait(el)
                    js(el + ".value=" + json.dumps(value))
                    js(el + ".dispatchEvent(new Event('input',{bubbles:true}))")

                try:
                    if mode != "legacy":
                        assert webview.settings["ALLOW_DOWNLOADS"]
                    if mode in ("create", "legacy"):
                        click("[data-op=entry][data-key=quick]")
                        click("[data-op=quick-sample]")
                        fill("#project-name", "绿色版验收测试")
                        click("#create")
                        wait("document.querySelector('#capture-mode')")
                        js("document.querySelector('#capture-mode').value='text'")
                        js("document.querySelector('#capture-mode').dispatchEvent(new Event('change'))")
                        if js("document.querySelector('#more-settings') !== null"):
                            click("#more-settings > summary")
                        if js("document.querySelector('#read-q').checked"):
                            click("#read-q")
                        click("#consent")
                        click("#begin-take")
                        fill("#manual-answer", "我们汇报的合并准确率为95%。")
                        click("#end-talk")
                        wait("document.querySelector('#question')")
                        fill("#manual-answer", "实际数据为90%，刚才的说法有误。")
                        click("#end-defense")
                        click("#modal-submit")
                    else:
                        wait("document.querySelector('#direct')")
                        assert "绿色版验收测试" in js("document.body.innerText")
                        click(".home-records [data-op=open-record]")
                    if mode == "legacy":
                        wait("document.querySelector('#assessment')")
                    else:
                        click("#turn-journal summary")
                    if mode in ("reopen", "upgrade"):
                        click("[data-op=export-log]")
                        for _ in range(100):
                            if output.exists() and output.stat().st_size > 0:
                                break
                            time.sleep(0.1)
                        log = json.loads(output.read_text("utf-8"))
                        assert log["turns"][-1]["text"] == "实际数据为90%，刚才的说法有误。"
                        assert log["format"] == "dal-session-v1"
                        if mode == "reopen":
                            assert log["events"]
                        else:
                            assert not log["events"], "Old records must not acquire invented events"
                    result.write_text("ok", encoding="utf-8")
                except Exception:
                    result.write_text(traceback.format_exc(), encoding="utf-8")
                finally:
                    window.destroy()

            window.events.loaded += probe
            return window

        webview.create_window = create_hidden
        code = desktop.main(["--no-tray", "--port", str(port)])
        if code:
            result.write_text((home / "logs" / "desktop.log").read_text("utf-8"), encoding="utf-8")
    except Exception:
        result.write_text(traceback.format_exc(), encoding="utf-8")


def verify(root, upgrade_from=None):
    root = root.resolve()
    version = json.loads((root / "app" / "package.json").read_text("utf-8"))["version"]
    for name in ("DaLian.exe", "start-mobile.bat", "app/remote.html", "app/coaching.mjs", "app.ico"):
        assert (root / name).is_file(), name
    assert version in (root / "使用说明.txt").read_text("utf-8-sig")
    with tempfile.TemporaryDirectory(prefix="DaLian-验收 ") as temp:
        env = {**os.environ, "DAL_HOME": temp, "RESEARCH_HOME": temp}
        for var in ("DAL_DEPS", "PYTHONPATH", "RESEARCH_ASR_MODEL", "LLM_API_KEY", "TTS_API_KEY"):
            env.pop(var, None)
        def run(*args):
            subprocess.run(args, cwd=root, env=env, timeout=75, check=True,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))

        run(root / "DaLian.exe", "--check")
        run(root / "runtime/python/python.exe", "-B", "-m", "pip", "--version")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        for mode in ("create", "reopen"):
            run(root / "runtime/python/pythonw.exe", "-B", Path(__file__).resolve(), "--probe", mode, str(port))
            note = (Path(temp) / (mode + ".txt")).read_text("utf-8")
            assert note == "ok", note
            print("WebView2", mode, "OK", flush=True)
        print("PASS: portable", version, "launcher, WebView2, local rehearsal, restart, JSON download")
        if upgrade_from:
            old_dir = Path(temp) / "旧版"
            with zipfile.ZipFile(upgrade_from) as bundle:
                bundle.extractall(old_dir)
            home = Path(temp) / "upgrade"
            home.mkdir()
            env.update(DAL_HOME=str(home), RESEARCH_HOME=str(home))
            for mode, directory in (("legacy", old_dir / "DaLian"), ("upgrade", root)):
                subprocess.run(
                    [directory / "runtime/python/pythonw.exe", "-B", Path(__file__).resolve(),
                     "--probe", mode, str(port)],
                    env=env, cwd=directory, timeout=75, check=True,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
                note = (home / (mode + ".txt")).read_text("utf-8")
                assert note == "ok", note
                print("WebView2", mode, "OK", flush=True)
            print("PASS: old workspace retained its project and answer after upgrade")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("package", type=Path, nargs="?")
    parser.add_argument("--upgrade-from", type=Path, help="用可信的旧版 ZIP 验证跨版本记录读取")
    parser.add_argument("--probe", nargs=2)
    args = parser.parse_args()
    if args.probe:
        webview_probe(args.probe[0], int(args.probe[1]))
    elif not args.package:
        parser.error("需要便携包路径")
    elif args.package.is_dir():
        verify(args.package, args.upgrade_from)
    else:
        archive = args.package
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        assert archive.with_suffix(".zip.sha256").read_text("ascii").split()[0] == digest
        with zipfile.ZipFile(archive) as bundle, tempfile.TemporaryDirectory(prefix="答练 便携版 ") as folder:
            assert bundle.testzip() is None
            assert not any(n.startswith(("DaLian/app/test_", "DaLian/app/.review/")) or
                           n.endswith(("_e2e.py", ".test.mjs", ".sqlite3", ".pyc", "/model-providers.json"))
                           for n in bundle.namelist())
            bundle.extractall(folder)
            verify(Path(folder) / "DaLian", args.upgrade_from)


if __name__ == "__main__":
    main()
