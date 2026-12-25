import argparse
import ctypes
import json
import os
import socket
import sys
import threading
import urllib.request
import webbrowser

import paths

DEPS = str(paths.APP_ROOT / ".deps")
if DEPS not in sys.path:
    sys.path.insert(0, DEPS)

import booth
import server


MUTEX_NAME = r"Local\DalStudioDesktopInstance"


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


def choose_port(preferred=18765, host="127.0.0.1"):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        try:
            sock.bind((host, preferred))
            return preferred
        except OSError:
            sock.bind((host, 0))
            return sock.getsockname()[1]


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

    def write(self, url):
        if not self.is_primary:
            return
        target = self.instance_file
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(
            json.dumps({"pid": os.getpid(), "url": url}, ensure_ascii=False),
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
        url = self.existing_url()
        if url:
            webbrowser.open(url)
        else:
            print("答练已在运行，请从系统托盘打开主窗口。")

    def close(self):
        if self.is_primary:
            try:
                self.instance_file.unlink()
            except FileNotFoundError:
                pass
        if self.handle and self._kernel32:
            if self.is_primary:
                self._kernel32.ReleaseMutex(self.handle)
            self._kernel32.CloseHandle(self.handle)
            self.handle = None


def start_backend(host="127.0.0.1", port=None):
    selected = choose_port(host=host) if port is None else port
    httpd = server.ThreadingHTTPServer((host, selected), server.Handler)
    actual_port = httpd.server_address[1]
    thread = threading.Thread(
        target=httpd.serve_forever,
        name="dalian-desktop-backend",
        daemon=True,
    )
    thread.start()
    return httpd, thread, f"http://{host}:{actual_port}/"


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


def _check(port):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(f"http://127.0.0.1:{port}/capabilities", timeout=10) as response:
        payload = json.loads(response.read().decode("utf-8"))
        if response.status != 200:
            raise RuntimeError(f"capabilities returned HTTP {response.status}")
    if not isinstance(payload, dict) or "storage" not in payload or "profile" not in payload:
        raise RuntimeError("capabilities response is missing storage or profile")


def main(argv=None):
    parser = argparse.ArgumentParser(description="答练原生桌面应用")
    parser.add_argument("--check", action="store_true", help="启动后端并执行无界面自检")
    parser.add_argument("--no-tray", action="store_true", help="关闭窗口时直接退出")
    parser.add_argument("--port", type=int, default=None)
    args = parser.parse_args(argv)

    if args.check:
        httpd, thread, _ = start_backend(port=args.port)
        result = 0
        try:
            _check(httpd.server_address[1])
        except Exception as exc:  # noqa: BLE001 - report packaged startup failures cleanly
            print(f"桌面自检失败：{exc}", file=sys.stderr)
            result = 1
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
    try:
        httpd, thread, url = start_backend(port=args.port)
        instance.write(url)

        import webview

        window = webview.create_window(
            "答练 · 本地答辩陪练工作台",
            url,
            width=1360,
            height=860,
            min_size=(1024, 680),
        )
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

        webview.start(
            gui="edgechromium",
            private_mode=False,
            storage_path=str(paths.data_home() / "webview2"),
        )
        return 0
    finally:
        if tray is not None:
            tray.stop()
        if tray_thread is not None:
            tray_thread.join(timeout=3)
        if httpd is not None:
            stop_backend(httpd)
        if thread is not None:
            thread.join(timeout=5)
        instance.close()


if __name__ == "__main__":
    raise SystemExit(main())
