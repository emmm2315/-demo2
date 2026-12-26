import argparse
import ctypes
import json
import os
import socket
import sys
import threading
import time
import traceback
import urllib.request
import uuid
import webbrowser
from datetime import datetime
from pathlib import Path

import paths

DEPS = str(paths.deps_dir())
if DEPS not in sys.path:
    sys.path.insert(0, DEPS)

import booth
import server


DESKTOP_PORT = 18765
MUTEX_NAME = r"Local\DalStudioDesktopInstance"


def log_file() -> Path:
    return paths.data_home() / "logs" / "desktop.log"


def show_message(title, text, icon=0x30):
    if os.name == "nt":
        ctypes.windll.user32.MessageBoxW(None, str(text), str(title), icon)
    else:
        print(f"{title}: {text}", file=sys.stderr)


def enable_dpi_awareness():
    if os.name != "nt":
        return
    try:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        set_context = kernel32.SetProcessDpiAwarenessContext
        set_context.argtypes = [ctypes.c_void_p]
        set_context.restype = ctypes.c_bool
        if set_context(ctypes.c_void_p(-4)):
            return
        raise OSError(ctypes.get_last_error())
    except (AttributeError, OSError):
        try:
            ctypes.windll.user32.SetProcessDPIAware()
        except (AttributeError, OSError):
            pass


def fallback_port():
    try:
        port = int((paths.data_home() / "desktop-fallback-port.txt").read_text("ascii"))
        return port if 1024 <= port <= 65535 and port not in (DESKTOP_PORT, 18766) else None
    except (ValueError, OSError):
        return None


def choose_port(preferred=DESKTOP_PORT, host="127.0.0.1"):
    for candidate in (preferred, fallback_port(), 0):
        if candidate is None:
            continue
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            try:
                sock.bind((host, candidate))
                return sock.getsockname()[1]
            except OSError:
                if not candidate:
                    raise


class SingleInstance:
    def __init__(self):
        self.handle = None
        self.is_primary = True
        self._kernel32 = None

    @property
    def instance_file(self):
        return paths.data_home() / "desktop-instance.json"

    def acquire(self):
        if os.name != "nt":
            return True
        self._kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        create_mutex = self._kernel32.CreateMutexW
        create_mutex.argtypes = [ctypes.c_void_p, ctypes.c_bool, ctypes.c_wchar_p]
        create_mutex.restype = ctypes.c_void_p
        self.handle = create_mutex(None, False, MUTEX_NAME)
        error = ctypes.get_last_error()
        if not self.handle:
            raise OSError(error, "CreateMutexW failed")
        self.is_primary = error != 183
        return self.is_primary

    def write(self, url, wake_port=None, wake_token=None):
        if not self.is_primary:
            return
        target = self.instance_file
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(
            json.dumps(
                {
                    "pid": os.getpid(),
                    "url": url,
                    "wake_port": wake_port,
                    "wake_token": wake_token,
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )

    def existing_url(self):
        try:
            payload = json.loads(self.instance_file.read_text(encoding="utf-8"))
        except (OSError, ValueError, TypeError):
            return None
        url = payload.get("url") if isinstance(payload, dict) else None
        return url if isinstance(url, str) and url.startswith(("http://", "https://")) else None

    def activate_existing(self):
        if wake_existing(self.instance_file):
            return True
        print("答练已在运行，但暂时无法唤回原窗口，请从系统托盘打开主窗口。")
        return False

    def close(self):
        if self.is_primary:
            try:
                self.instance_file.unlink()
            except FileNotFoundError:
                pass
        if self.handle and self._kernel32:
            self._kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
            self._kernel32.CloseHandle(self.handle)
            self.handle = None


class WakeListener:
    def __init__(self, callback, token=None):
        self.callback = callback
        self.wake_token = token or uuid.uuid4().hex
        self.socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.socket.bind(("127.0.0.1", 0))
        self.socket.listen(8)
        self.socket.settimeout(0.2)
        self.wake_port = self.socket.getsockname()[1]
        self.thread = threading.Thread(
            target=self._serve,
            name="dalian-desktop-wake",
            daemon=True,
        )

    def start(self):
        self.thread.start()
        return self

    def _serve(self):
        while True:
            try:
                connection, _ = self.socket.accept()
            except socket.timeout:
                continue
            except OSError:
                return
            with connection:
                connection.settimeout(2)
                response = b"DENIED\n"
                try:
                    payload = json.loads(connection.recv(4096).decode("utf-8"))
                    accepted = (
                        isinstance(payload, dict)
                        and payload.get("token") == self.wake_token
                    )
                    if accepted:
                        self.callback()
                        response = b"OK\n"
                except Exception:  # noqa: BLE001 - invalid wake requests must not stop the listener
                    response = b"DENIED\n"
                try:
                    connection.sendall(response)
                except OSError:
                    pass

    def close(self):
        self.socket.close()
        if self.thread.is_alive() and threading.current_thread() is not self.thread:
            self.thread.join(timeout=2)


def wake_existing(instance_file=None, *, token=None, timeout=2):
    target = Path(instance_file) if instance_file is not None else paths.data_home() / "desktop-instance.json"
    try:
        payload = json.loads(target.read_text(encoding="utf-8"))
        wake_port = payload["wake_port"]
        wake_token = token if token is not None else payload["wake_token"]
        if not isinstance(wake_port, int) or not 0 < wake_port <= 65535:
            return False
        if not isinstance(wake_token, str) or not wake_token:
            return False
        request = json.dumps({"token": wake_token}).encode("utf-8")
        with socket.create_connection(("127.0.0.1", wake_port), timeout=timeout) as connection:
            connection.sendall(request)
            return connection.recv(1024).strip() == b"OK"
    except (OSError, ValueError, TypeError, KeyError):
        return False


def start_backend(host="127.0.0.1", port=None):
    selected = choose_port(host=host) if port is None else port
    httpd = server.ThreadingHTTPServer((host, selected), server.Handler)
    actual_port = httpd.server_address[1]
    if port is None and actual_port != DESKTOP_PORT:
        # WebView2's IndexedDB is per origin. Reuse the first alternate project
        # library on later conflicts instead of creating a new one every launch.
        if fallback_port() is None:
            try:
                paths.data_home().mkdir(parents=True, exist_ok=True)
                (paths.data_home() / "desktop-fallback-port.txt").write_text(str(actual_port), encoding="ascii")
            except OSError:
                pass
        httpd.desktop_origin = {"normal": DESKTOP_PORT, "current": actual_port}
    thread = threading.Thread(
        target=httpd.serve_forever,
        name="dalian-desktop-backend",
        daemon=True,
    )
    thread.start()
    return httpd, thread, f"http://{host}:{actual_port}/", actual_port


def stop_backend(httpd):
    try:
        httpd.shutdown()
    finally:
        try:
            httpd.server_close()
        finally:
            transcriber = (
                booth.transcriber if hasattr(booth, "transcriber") else booth.ASR_WORKER
            )
            transcriber.close()
            research = getattr(server, "research", None)
            if research is not None:
                research.scheduler_stop.set()


def make_tray_icon():
    from PIL import Image, ImageDraw

    image = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((2, 2, 61, 61), radius=14, fill="#172033")
    draw.line((23, 18, 23, 46), fill="white", width=6)
    draw.arc((20, 18, 46, 46), start=-90, end=90, fill="white", width=6)
    return image


def app_icon():
    """Icon for the window and taskbar. The package ships app.ico next to the
    launcher; without it pywebview falls back to the pythonw.exe logo."""
    for candidate in (paths.APP_ROOT / "app.ico", paths.APP_ROOT.parent / "app.ico"):
        if candidate.is_file():
            return candidate
    target = paths.data_home() / "app.ico"
    if not target.is_file():
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            make_tray_icon().save(target, format="ICO", sizes=[(16, 16), (32, 32), (48, 48)])
        except (OSError, ValueError):
            return None
    return target


def _check(port):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(f"http://127.0.0.1:{port}/capabilities", timeout=10) as response:
        payload = json.loads(response.read().decode("utf-8"))
        if response.status != 200:
            raise RuntimeError(f"capabilities returned HTTP {response.status}")
    if not isinstance(payload, dict) or "storage" not in payload or "profile" not in payload:
        raise RuntimeError("capabilities response is missing storage or profile")
    if payload.get("version") != paths.APP_VERSION or payload.get("build") != server.SERVER_BUILD:
        raise RuntimeError("前后端版本不匹配。")
    for asset in (*server.STATIC_ASSETS, "research/research.mjs", "research/research.css", "remote"):
        route = "" if asset == "index.html" else asset
        with opener.open(f"http://127.0.0.1:{port}/{route}", timeout=5) as response:
            if response.status != 200 or not response.read(1):
                raise RuntimeError(f"缺少应用资源 {asset}")
    if (paths.APP_ROOT.parent / "DaLian.exe").is_file():
        import pip
        import pystray
        from webview.platforms import edgechromium

        if not (paths.APP_ROOT.parent / "start-mobile.bat").is_file():
            raise RuntimeError("缺少手机端启动脚本。")


def _main(argv=None):
    parser = argparse.ArgumentParser(description="答练原生桌面应用")
    parser.add_argument("--check", action="store_true", help="启动后端并执行无界面自检")
    parser.add_argument("--no-tray", action="store_true", help="关闭窗口时直接退出")
    parser.add_argument("--port", type=int, default=None)
    args = parser.parse_args(argv)

    if args.check:
        httpd, thread, _, _ = start_backend(port=args.port or 0)
        result = 0
        try:
            _check(httpd.server_address[1])
        except Exception as exc:  # noqa: BLE001 - report packaged startup failures cleanly
            raise RuntimeError(f"桌面自检失败：{exc}") from exc
        finally:
            stop_backend(httpd)
            thread.join(timeout=5)
        if thread.is_alive():
            print("桌面自检失败：后端线程未退出", file=sys.stderr)
            return 1
        return result

    enable_dpi_awareness()
    instance = SingleInstance()
    if not instance.acquire():
        instance.activate_existing()
        instance.close()
        return 0

    httpd = None
    thread = None
    tray = None
    tray_thread = None
    wake = None
    try:
        httpd, thread, url, _ = start_backend(port=args.port)

        import webview

        # WebView2 otherwise cancels Blob downloads (logs, reports and recordings).
        webview.settings["ALLOW_DOWNLOADS"] = True
        window = webview.create_window(
            f"答练 {paths.APP_VERSION} · 本地答辩陪练工作台",
            url,
            width=1360,
            height=860,
            min_size=(1024, 680),
            text_select=True,
        )

        def wake_window():
            window.restore()
            window.show()
            window.on_top = True
            try:
                time.sleep(0.15)
            finally:
                window.on_top = False

        wake = WakeListener(wake_window).start()
        instance.write(url, wake.wake_port, wake.wake_token)
        exiting = {"requested": False}
        tray_enabled = not args.no_tray

        def on_closing():
            if tray_enabled and not exiting["requested"]:
                window.hide()
                return False
            return True

        window.events.closing += on_closing

        if tray_enabled:
            import pystray

            def show_window(icon, item):
                window.show()

            def open_browser(icon, item):
                webbrowser.open(url)

            def quit_app(icon, item):
                exiting["requested"] = True
                window.destroy()

            tray = pystray.Icon(
                "DaLian",
                make_tray_icon(),
                "答练",
                menu=pystray.Menu(
                    pystray.MenuItem("显示主窗口", show_window, default=True),
                    pystray.MenuItem("在浏览器打开", open_browser),
                    pystray.MenuItem("彻底退出", quit_app),
                ),
            )
            tray_thread = threading.Thread(
                target=tray.run,
                name="dalian-desktop-tray",
                daemon=True,
            )
            tray_thread.start()

        icon_path = app_icon()
        webview.start(
            gui="edgechromium",
            private_mode=False,
            storage_path=str(paths.data_home() / "webview2"),
            **({"icon": str(icon_path)} if icon_path else {}),
        )
        return 0
    finally:
        if wake is not None:
            wake.close()
        if tray is not None:
            tray.stop()
        if tray_thread is not None:
            tray_thread.join(timeout=3)
        if httpd is not None:
            stop_backend(httpd)
        if thread is not None:
            thread.join(timeout=5)
        instance.close()


def main(argv=None):
    arguments = sys.argv[1:] if argv is None else argv
    try:
        return _main(arguments)
    except Exception as exc:  # noqa: BLE001 - packaged startup must expose the cause and log path
        target = log_file()
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("a", encoding="utf-8") as stream:
                stream.write(f"\n[{datetime.now().astimezone().isoformat(timespec='seconds')}]\n")
                stream.write(traceback.format_exc())
        except OSError as log_error:
            print(f"无法写入桌面日志 {target}：{log_error}", file=sys.stderr)
        if "--check" in arguments:
            print(f"桌面自检失败：{exc}；日志：{target}", file=sys.stderr)
        else:
            show_message(
                "答练启动失败",
                f"答练未能正常启动：{exc}\n请查看日志：{target}",
                icon=0x10,
            )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
