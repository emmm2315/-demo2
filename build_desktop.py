import argparse
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

import paths

APP_ROOT = paths.APP_ROOT
CACHE_DIR = APP_ROOT / ".build-cache"
DEFAULT_PYTHON_VERSION = "3.13.5"
EMBED_URL = (
    "https://www.python.org/ftp/python/3.13.5/python-3.13.5-embed-amd64.zip"
)


def _embed_url(version):
    return f"https://www.python.org/ftp/python/{version}/python-{version}-embed-amd64.zip"


def _download_embed(version):
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    target = CACHE_DIR / f"python-{version}-embed-amd64.zip"
    if not target.exists():
        urllib.request.urlretrieve(_embed_url(version), target)
    return target


def _download_get_pip():
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    target = CACHE_DIR / "get-pip.py"
    if not target.exists():
        urllib.request.urlretrieve("https://bootstrap.pypa.io/get-pip.py", target)
    return target


def _patch_pth_content(text: str) -> str:
    required = ("Lib\\site-packages", "../../app", "../../app/.deps", "import site")
    seen = set()
    lines = []
    for original in text.splitlines():
        stripped = original.strip()
        if stripped.lower() == "#import site":
            original = "import site"
            stripped = "import site"
        if stripped in required:
            if stripped in seen:
                continue
            seen.add(stripped)
            lines.append(stripped)
        else:
            lines.append(original)
    for item in required:
        if item not in seen:
            lines.append(item)
            seen.add(item)
    return "\n".join(lines) + "\n"


def _collect_app_files(root: Path) -> list[Path]:
    excluded_py = {"smoke.py", "speech_e2e.py", "build_desktop.py"}
    files = []
    for path in root.glob("*.py"):
        if path.name.startswith("test_") or path.name in excluded_py:
            continue
        files.append(path)
    for path in root.glob("*.mjs"):
        if not path.name.endswith(".test.mjs"):
            files.append(path)
    for pattern in ("index.html", "*.js", "*.css", "requirements*.txt"):
        files.extend(root.glob(pattern))
    for pattern in ("*.py", "*.mjs", "*.css"):
        files.extend((root / "research").glob(pattern))
    return sorted({path for path in files if path.is_file()}, key=lambda path: str(path.relative_to(root)))


def make_ico(target: Path):
    from PIL import Image, ImageDraw

    image = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((8, 8, 247, 247), radius=56, fill="#172033")
    draw.line((92, 72, 92, 184), fill="white", width=24)
    draw.arc((80, 72, 184, 184), start=-90, end=90, fill="white", width=24)
    target.parent.mkdir(parents=True, exist_ok=True)
    image.save(target, format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (256, 256)])
    return target


def _find_csc() -> Path | None:
    framework = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "Microsoft.NET" / "Framework64"
    preferred = framework / "v4.0.30319" / "csc.exe"
    if preferred.is_file():
        return preferred
    candidates = [path for path in framework.glob("v*/csc.exe") if path.is_file()]

    def version_key(path):
        parts = []
        for part in path.parent.name.lstrip("vV").split("."):
            try:
                parts.append(int(part))
            except ValueError:
                parts.append(0)
        return parts

    return max(candidates, key=version_key) if candidates else None


def _launcher_cs_source() -> str:
    return r'''using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows.Forms;

internal static class Launcher
{
    private static string Quote(string value)
    {
        if (value.Length == 0) return "\"\"";
        bool needsQuotes = false;
        foreach (char c in value)
        {
            if (Char.IsWhiteSpace(c) || c == '"') needsQuotes = true;
        }
        if (!needsQuotes) return value;

        StringBuilder result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in value)
        {
            if (c == '\\')
            {
                slashes++;
                continue;
            }
            if (c == '"')
            {
                result.Append('\\', slashes * 2 + 1);
                result.Append('"');
            }
            else
            {
                result.Append('\\', slashes);
                result.Append(c);
            }
            slashes = 0;
        }
        result.Append('\\', slashes * 2);
        result.Append('"');
        return result.ToString();
    }

    [STAThread]
    private static int Main(string[] args)
    {
        string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        bool check = Array.Exists(args, delegate(string arg) {
            return String.Equals(arg, "--check", StringComparison.OrdinalIgnoreCase);
        });
        string executable = Path.Combine(baseDir, "runtime", "python", check ? "python.exe" : "pythonw.exe");
        string script = Path.Combine(baseDir, "app", "desktop.py");
        if (!File.Exists(executable))
        {
            MessageBox.Show("未找到内嵌 Python 运行时，请重新解压完整答练便携包。", "答练", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
        if (!File.Exists(script))
        {
            MessageBox.Show("未找到 app\\desktop.py，请重新解压完整答练便携包。", "答练", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }

        ProcessStartInfo info = new ProcessStartInfo();
        info.FileName = executable;
        info.Arguments = Quote(script) + " " + String.Join(" ", Array.ConvertAll(args, new Converter<string, string>(Quote)));
        info.WorkingDirectory = Path.GetDirectoryName(script);
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        try
        {
            using (Process process = Process.Start(info))
            {
                if (check)
                {
                    process.WaitForExit();
                    return process.ExitCode;
                }
                if (process.WaitForExit(1500) && process.ExitCode != 0)
                {
                    string logPath = Path.Combine(
                        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                        "DalStudio", "logs", "desktop.log");
                    MessageBox.Show(
                        "答练启动失败，Python 进程已异常退出（代码 " + process.ExitCode + "）。\n" +
                        "请查看日志：" + logPath + "\n" +
                        "或检查系统是否已安装 Edge WebView2 Runtime。",
                        "答练启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return process.ExitCode;
                }
            }
            return 0;
        }
        catch (Exception ex)
        {
            MessageBox.Show("答练启动失败：" + ex.Message, "答练", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
'''


def compile_launcher(target_exe: Path, icon_path: Path | None = None):
    csc = _find_csc()
    if csc is None:
        raise RuntimeError("未找到 .NET Framework csc.exe，无法编译 DaLian.exe")
    target_exe.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="dalian-launcher-") as temp:
        source = Path(temp) / "Launcher.cs"
        source.write_text(_launcher_cs_source(), encoding="utf-8-sig")
        command = [
            str(csc),
            "/nologo",
            "/target:winexe",
            "/optimize+",
            "/reference:System.Windows.Forms.dll",
            f"/out:{target_exe}",
        ]
        if icon_path is not None:
            command.append(f"/win32icon:{icon_path}")
        command.append(str(source))
        completed = subprocess.run(command, capture_output=True, text=True, check=False)
        if completed.returncode:
            raise RuntimeError((completed.stdout + "\n" + completed.stderr).strip())
    return target_exe


def generate_inno_script(target: Path, version="0.1.1"):
    content = f'''#define MyAppVersion "{version}"

[Setup]
AppId={{B05A28B2-50F4-4A19-9C20-DA41A1003A10}}
AppName=DaLian
AppVersion={{#MyAppVersion}}
DefaultDirName={{autopf}}\\DaLian
DefaultGroupName=DaLian
OutputDir=.
OutputBaseFilename=DaLianSetup
Compression=lzma2
SolidCompression=yes

[Files]
Source: "DaLian\\DaLian.exe"; DestDir: "{{app}}"; Flags: ignoreversion
Source: "DaLian\\app.ico"; DestDir: "{{app}}"; Flags: ignoreversion
Source: "DaLian\\app\\*"; DestDir: "{{app}}\\app"; Flags: recursesubdirs createallsubdirs
Source: "DaLian\\runtime\\*"; DestDir: "{{app}}\\runtime"; Flags: recursesubdirs createallsubdirs
Source: "DaLian\\使用说明.txt"; DestDir: "{{app}}"; Flags: ignoreversion

[Icons]
Name: "{{autodesktop}}\\DaLian"; Filename: "{{app}}\\DaLian.exe"
Name: "{{group}}\\DaLian"; Filename: "{{app}}\\DaLian.exe"
'''
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8-sig")
    return target


def _dist_info_identity(path: Path):
    stem = path.name[: -len(".dist-info")]
    name, separator, version = stem.rpartition("-")
    if not separator:
        return None
    normalized_name = re.sub(r"[-_.]+", "-", name).lower()
    version_key = tuple(
        (0, int(part)) if part.isdigit() else (1, part.lower())
        for part in re.findall(r"\d+|[A-Za-z]+", version)
    )
    return normalized_name, version_key


def _clean_duplicate_dist_infos(deps_dir: Path):
    packages = {}
    for path in deps_dir.glob("*.dist-info"):
        identity = _dist_info_identity(path)
        if identity is not None:
            packages.setdefault(identity[0], []).append((identity[1], path))
    for candidates in packages.values():
        if len(candidates) < 2:
            continue
        newest = max(candidates, key=lambda candidate: candidate[0])[1]
        for _, path in candidates:
            if path == newest:
                continue
            if path.is_dir():
                shutil.rmtree(path)
            else:
                path.unlink()


def _copy_app(output_dir: Path):
    app_dir = output_dir / "app"
    if app_dir.exists():
        shutil.rmtree(app_dir)
    app_dir.mkdir(parents=True)
    for source in _collect_app_files(APP_ROOT):
        target = app_dir / source.relative_to(APP_ROOT)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)
    deps = APP_ROOT / ".deps"
    if deps.is_dir():
        shutil.copytree(
            deps,
            app_dir / ".deps",
            ignore=shutil.ignore_patterns(
                "playwright*", "greenlet*", "pyee*", "__pycache__"
            ),
            dirs_exist_ok=True,
        )
        _clean_duplicate_dist_infos(app_dir / ".deps")


def build(output_dir: Path, *, skip_embed_download=False, python_version=DEFAULT_PYTHON_VERSION):
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    runtime = output_dir / "runtime" / "python"
    archive = CACHE_DIR / f"python-{python_version}-embed-amd64.zip"
    if not skip_embed_download:
        archive = _download_embed(python_version)
    if archive.is_file():
        if runtime.exists():
            shutil.rmtree(runtime)
        runtime.mkdir(parents=True)
        with zipfile.ZipFile(archive) as bundle:
            bundle.extractall(runtime)
        pth_files = list(runtime.glob("python*._pth"))
        for pth in pth_files:
            pth.write_text(
                _patch_pth_content(pth.read_text(encoding="utf-8-sig")),
                encoding="utf-8",
            )
        if not skip_embed_download:
            get_pip = _download_get_pip()
            subprocess.run(
                [
                    str(runtime / "python.exe"),
                    str(get_pip),
                    "--no-warn-script-location",
                ],
                check=True,
            )
    elif skip_embed_download:
        print(f"已跳过嵌入式 Python 下载，缓存不存在：{archive}")

    _copy_app(output_dir)
    icon = make_ico(output_dir / "app.ico")
    compile_launcher(output_dir / "DaLian.exe", icon)
    (output_dir / "使用说明.txt").write_text(
        "答练 v0.1.1 绿色便携版\n\n"
        "双击 DaLian.exe 启动。首次运行可能触发 Windows SmartScreen 警告，"
        "请点“更多信息”→“仍要运行”。\n"
        "本应用依赖 Windows 10/11 的 Edge WebView2 Runtime；若系统未安装，请先安装该运行时。\n"
        "语音、姿态与 OCR 引擎可在应用内按需一键下载，安装位置为 "
        "%LOCALAPPDATA%\\DalStudio\\engines\\。\n"
        "点关闭会将窗口最小化到系统托盘并保持后台 Watch 运行；双击桌面图标会直接唤回原窗口，"
        "不会另开浏览器。在托盘选择“彻底退出”即可完全关闭。\n"
        "项目与录音录像等数据保存在当前用户的 DalStudio 数据目录，更新便携包不会清除这些数据。\n"
        "启动或运行日志位于 %LOCALAPPDATA%\\DalStudio\\logs\\desktop.log。\n"
        "命令行执行 DaLian.exe --check 可进行无界面自检。\n",
        encoding="utf-8-sig",
    )
    generate_inno_script(output_dir.parent / "installer.iss")
    return output_dir


def main(argv=None):
    parser = argparse.ArgumentParser(description="组装答练原生桌面便携包")
    parser.add_argument("--output", type=Path, default=APP_ROOT / "dist" / "DaLian")
    parser.add_argument("--python-version", default=DEFAULT_PYTHON_VERSION)
    parser.add_argument("--skip-embed-download", action="store_true")
    args = parser.parse_args(argv)
    build(
        args.output,
        skip_embed_download=args.skip_embed_download,
        python_version=args.python_version,
    )
    print(args.output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
