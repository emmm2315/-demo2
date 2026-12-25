import socket
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import build_desktop
import desktop
import paths


class DesktopCase(unittest.TestCase):
    def test_choose_port_falls_back_when_preferred_occupied(self):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as occupied:
            occupied.bind(("127.0.0.1", 0))
            occupied.listen(1)
            preferred = occupied.getsockname()[1]
            selected = desktop.choose_port(preferred)
        self.assertNotEqual(selected, preferred)
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.bind(("127.0.0.1", selected))

    def test_desktop_check_mode_starts_and_stops_cleanly(self):
        started = {}
        real_start = desktop.start_backend

        def record_start(*args, **kwargs):
            started["backend"] = real_start(*args, **kwargs)
            return started["backend"]

        with tempfile.TemporaryDirectory() as temp:
            with patch.dict("os.environ", {"DAL_HOME": temp}):
                with patch.object(desktop, "start_backend", side_effect=record_start):
                    result = desktop.main(["--check"])
        self.assertEqual(result, 0)
        httpd, thread, _ = started["backend"]
        self.assertFalse(thread.is_alive())
        self.assertEqual(httpd.fileno(), -1)

    def test_patch_pth_enables_site_and_app_paths(self):
        original = (
            "python313.zip\n.\n#import site\n"
            "../../app\n../../app\n../../app/.deps\n"
        )
        patched = build_desktop._patch_pth_content(original)
        self.assertIn("import site", patched.splitlines())
        self.assertNotIn("#import site", patched.splitlines())
        self.assertEqual(patched.splitlines().count("../../app"), 1)
        self.assertEqual(patched.splitlines().count("../../app/.deps"), 1)
        repeated = build_desktop._patch_pth_content(patched)
        self.assertEqual(repeated.splitlines().count("import site"), 1)
        self.assertEqual(repeated.splitlines().count("../../app"), 1)
        self.assertEqual(repeated.splitlines().count("../../app/.deps"), 1)

    def test_collect_app_files_excludes_tests_and_runtime_caches(self):
        files = build_desktop._collect_app_files(paths.APP_ROOT)
        relative = {str(path.relative_to(paths.APP_ROOT)).replace("\\", "/") for path in files}
        self.assertTrue(
            {"desktop.py", "server.py", "paths.py", "index.html", "research/service.py"}
            <= relative
        )
        self.assertNotIn("test_studio.py", relative)
        self.assertNotIn("smoke.py", relative)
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
