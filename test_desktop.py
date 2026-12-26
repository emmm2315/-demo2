import json
import socket
import sys
import tempfile
import threading
import types
import unittest
from pathlib import Path
from unittest.mock import patch

import build_desktop
import desktop
import ocr
import paths


class DesktopCase(unittest.TestCase):
    def test_deps_dir_respects_override_and_compatible_pillow(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(paths, "APP_ROOT", Path(tmp)), patch.dict(
            "os.environ", {"DAL_DEPS": ""}
        ):
            base = Path(tmp) / ".deps"
            pil = base / "PIL"
            pil.mkdir(parents=True)
            (pil / "_imaging.cp000-win_amd64.pyd").touch()
            tagged = base / f"cp{sys.version_info.major}{sys.version_info.minor}"
            self.assertEqual(paths.deps_dir(), tagged)
            (pil / ("_imaging" + paths.EXTENSION_SUFFIXES[0])).touch()
            self.assertEqual(paths.deps_dir(), base)
            tagged.mkdir()
            self.assertEqual(paths.deps_dir(), tagged)
            with patch.dict("os.environ", {"DAL_DEPS": tmp}):
                self.assertEqual(paths.deps_dir(), Path(tmp).resolve())

    def test_choose_port_falls_back_when_preferred_occupied(self):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as occupied:
            occupied.bind(("127.0.0.1", 0))
            occupied.listen(1)
            preferred = occupied.getsockname()[1]
            selected = desktop.choose_port(preferred)
        self.assertNotEqual(selected, preferred)
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.bind(("127.0.0.1", selected))

    def test_portable_output_protects_existing_release_and_requires_bootstrap_cache(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(build_desktop, "CACHE_DIR", Path(tmp)):
            root = Path(tmp)
            (root / "old.zip").write_bytes(b"previous")
            with self.assertRaises(FileExistsError):
                build_desktop.build(root, skip_embed_download=True)
            self.assertEqual((root / "old.zip").read_bytes(), b"previous")
            (root / "python-3.13.5-embed-amd64.zip").touch()
            with self.assertRaisesRegex(FileNotFoundError, "get-pip"):
                build_desktop.build(root / "new", skip_embed_download=True)

    def test_reuses_fallback_library_on_repeated_port_conflict(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict("os.environ", {"DAL_HOME": tmp}):
            with socket.socket() as occupied:
                occupied.bind(("127.0.0.1", 0))
                occupied.listen(1)
                preferred = occupied.getsockname()[1]
                alternate = desktop.choose_port(preferred)
                (Path(tmp) / "desktop-fallback-port.txt").write_text(str(alternate), encoding="ascii")
                self.assertEqual(desktop.choose_port(preferred), alternate)
            self.assertEqual(desktop.choose_port(preferred), preferred)

    def test_desktop_check_mode_starts_and_stops_cleanly(self):
        started = {}
        real_start = desktop.start_backend

        def record_start(*args, **kwargs):
            started["backend"] = real_start(*args, **kwargs)
            return started["backend"]

        with tempfile.TemporaryDirectory() as temp:
            with patch.dict("os.environ", {"DAL_HOME": temp}):
                with patch.object(desktop, "start_backend", side_effect=record_start), patch.object(sys, "stderr", None):
                    result = desktop.main(["--check"])
        self.assertEqual(result, 0)
        httpd, thread, _, _ = started["backend"]
        self.assertFalse(thread.is_alive())
        self.assertEqual(httpd.fileno(), -1)

    def test_patch_pth_enables_site_and_app_paths(self):
        original = (
            "python313.zip\n.\n#import site\n"
            "../../app\n../../app\n../../app/.deps\n"
        )
        patched = build_desktop._patch_pth_content(original)
        self.assertIn("Lib\\site-packages", patched.splitlines())
        self.assertIn("import site", patched.splitlines())
        self.assertNotIn("#import site", patched.splitlines())
        self.assertEqual(patched.splitlines().count("../../app"), 1)
        self.assertEqual(patched.splitlines().count("../../app/.deps"), 1)
        repeated = build_desktop._patch_pth_content(patched)
        self.assertEqual(repeated.splitlines().count("import site"), 1)
        self.assertEqual(repeated.splitlines().count("../../app"), 1)
        self.assertEqual(repeated.splitlines().count("../../app/.deps"), 1)

    def test_wake_existing_accepts_only_the_primary_token(self):
        calls = []
        awakened = threading.Event()

        def wake_window():
            calls.append("wake")
            awakened.set()

        listener = desktop.WakeListener(wake_window).start()
        try:
            with tempfile.TemporaryDirectory() as temp:
                instance_file = Path(temp) / "desktop-instance.json"
                instance_file.write_text(
                    json.dumps(
                        {
                            "pid": 123,
                            "url": "http://127.0.0.1:18765/",
                            "wake_port": listener.wake_port,
                            "wake_token": listener.wake_token,
                        }
                    ),
                    encoding="utf-8",
                )
                self.assertTrue(desktop.wake_existing(instance_file))
                self.assertTrue(awakened.wait(2))
                self.assertFalse(desktop.wake_existing(instance_file, token="wrong-token"))
                self.assertEqual(calls, ["wake"])
        finally:
            listener.close()

    def test_app_icon_prefers_the_shipped_file_and_otherwise_draws_one(self):
        from PIL import Image

        with tempfile.TemporaryDirectory() as temp:
            root, home = Path(temp) / "app", Path(temp) / "home"
            root.mkdir()
            with patch.dict("os.environ", {"DAL_HOME": str(home)}), patch.object(paths, "APP_ROOT", root):
                drawn = desktop.app_icon()
                self.assertEqual(drawn, home / "app.ico")
                with Image.open(drawn) as image:
                    self.assertEqual(image.format, "ICO")
                self.assertEqual(desktop.app_icon(), drawn)
                (Path(temp) / "app.ico").write_bytes(b"shipped")
                self.assertEqual(desktop.app_icon(), Path(temp) / "app.ico")

    def test_ocr_adds_engine_path_before_importing_numpy(self):
        with tempfile.TemporaryDirectory() as temp:
            with patch.dict("os.environ", {"DAL_HOME": temp}):
                engine_dir = str(paths.ocr_dir())
                original_path = sys.path[:]
                sys.path[:] = [entry for entry in sys.path if entry != engine_dir]
                observed = []
                real_import = __import__

                def tracked_import(name, *args, **kwargs):
                    if name == "numpy":
                        observed.append(engine_dir in sys.path)
                        return types.SimpleNamespace(asarray=lambda value: value)
                    return real_import(name, *args, **kwargs)

                try:
                    with patch("builtins.__import__", side_effect=tracked_import):
                        ocr.extract_text(b"not-an-image")
                finally:
                    sys.path[:] = original_path
        self.assertEqual(observed, [True])

    def test_collect_app_files_excludes_tests_and_runtime_caches(self):
        files = build_desktop._collect_app_files(paths.APP_ROOT)
        relative = {str(path.relative_to(paths.APP_ROOT)).replace("\\", "/") for path in files}
        self.assertTrue(
            {"desktop.py", "server.py", "paths.py", "index.html", "package.json", "coaching.mjs", "remote.html", "research/service.py"}
            <= relative
        )
        self.assertNotIn("test_studio.py", relative)
        self.assertNotIn("smoke.py", relative)
        self.assertNotIn("benchmark.py", relative)
        self.assertEqual(relative, set(paths.RUNTIME_FILES))
        self.assertFalse(any(part.endswith("_e2e.py") or part.endswith(".test.mjs") for part in relative))
        self.assertFalse(any(part.startswith(".media/") for part in relative))
        self.assertFalse(any("__pycache__" in part for part in relative))

    @unittest.skipUnless(build_desktop._find_csc(), "需要 .NET Framework csc.exe")
    def test_compile_launcher_produces_native_exe(self):
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp) / "DaLian.exe"
            icon = build_desktop.make_ico(Path(temp) / "app.ico")
            build_desktop.compile_launcher(target, icon)
            self.assertTrue(target.is_file())
            self.assertGreater(target.stat().st_size, 2 * 1024)


if __name__ == "__main__":
    unittest.main()
