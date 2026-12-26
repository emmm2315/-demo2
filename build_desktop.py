import argparse
import hashlib
import os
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
APP_VERSION = paths.APP_VERSION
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
    files = [root / name for name in paths.RUNTIME_FILES]
    missing = [path.name for path in files if not path.is_file()]
    if missing:
        raise FileNotFoundError("缺少发行文件：" + "、".join(missing))
    return files


def make_ico(target: Path):
    if str(paths.deps_dir()) not in sys.path:
        sys.path.insert(0, str(paths.deps_dir()))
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

[assembly: System.Reflection.AssemblyTitle("答练")]
[assembly: System.Reflection.AssemblyProduct("DaLian")]
[assembly: System.Reflection.AssemblyVersion("__VERSION__.0")]
[assembly: System.Reflection.AssemblyFileVersion("__VERSION__.0")]
[assembly: System.Reflection.AssemblyInformationalVersion("__VERSION__")]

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
        string executable = Path.Combine(baseDir, "runtime", "python", "pythonw.exe");
        string script = Path.Combine(baseDir, "app", "desktop.py");
        if (!File.Exists(executable))
        {
            if (!check) MessageBox.Show("未找到内嵌 Python 运行时，请重新解压完整答练便携包。", "答练", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
        if (!File.Exists(script))
        {
            if (!check) MessageBox.Show("未找到 app\\desktop.py，请重新解压完整答练便携包。", "答练", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }

        ProcessStartInfo info = new ProcessStartInfo();
        info.FileName = executable;
        info.Arguments = "-B " + Quote(script) + " " + String.Join(" ", Array.ConvertAll(args, new Converter<string, string>(Quote)));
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
            if (!check) MessageBox.Show("答练启动失败：" + ex.Message, "答练", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
'''.replace("__VERSION__", APP_VERSION)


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


def generate_inno_script(target: Path, version=None):
    version = version or APP_VERSION
    content = f'''#define MyAppVersion "{version}"

[Setup]
AppId={{{{B05A28B2-50F4-4A19-9C20-DA41A1003A10}}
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
Source: "DaLian\\start-mobile.bat"; DestDir: "{{app}}"; Flags: ignoreversion
Source: "DaLian\\使用说明.txt"; DestDir: "{{app}}"; Flags: ignoreversion

[Icons]
Name: "{{autodesktop}}\\DaLian"; Filename: "{{app}}\\DaLian.exe"
Name: "{{group}}\\DaLian"; Filename: "{{app}}\\DaLian.exe"
'''
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8-sig")
    return target



def _copy_app(output_dir: Path):
    app_dir = output_dir / "app"
    app_dir.mkdir(parents=True)
    for source in _collect_app_files(APP_ROOT):
        target = app_dir / source.relative_to(APP_ROOT)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)


def _install_dependencies(output_dir: Path, pip_args=()):
    """Install production wheels for the bundled interpreter, never the host ABI."""
    runtime_python = output_dir / "runtime" / "python" / "python.exe"
    app_dir = output_dir / "app"
    if not runtime_python.is_file():
        raise RuntimeError(f"未找到嵌入式 Python：{runtime_python}")
    subprocess.run(
        [
            str(runtime_python),
            "-m",
            "pip",
            "install",
            "--disable-pip-version-check",
            "--no-compile",
            *pip_args,
            "--no-warn-script-location",
            "--target",
            str(app_dir / ".deps"),
            "-r",
            str(app_dir / "requirements.txt"),
            "-r",
            str(app_dir / "requirements-desktop.txt"),
        ],
        check=True,
    )
    subprocess.run(
        [
            str(runtime_python),
            "-c",
            "from PIL import Image; import webview, pystray, pypdf, pypdfium2, cryptography, qrcode, edge_tts, opencc, imageio_ffmpeg, bs4, pip",
        ],
        cwd=app_dir,
        check=True,
    )


def build(output_dir: Path, *, skip_embed_download=False, python_version=DEFAULT_PYTHON_VERSION, wheelhouse=None):
    output_dir = Path(output_dir).resolve()
    if output_dir.exists() and any(output_dir.iterdir()):
        raise FileExistsError(f"输出目录已有文件，请指定新的 --output 目录以保留现有版本：{output_dir}")
    runtime = output_dir / "runtime" / "python"
    if skip_embed_download:
        archive = CACHE_DIR / f"python-{python_version}-embed-amd64.zip"
        get_pip = CACHE_DIR / "get-pip.py"
        for required in (archive, get_pip):
            if not required.is_file():
                raise FileNotFoundError(f"本地缓存缺失：{required}，请去掉 --skip-embed-download 后重试。")
    else:
        archive = _download_embed(python_version)
        get_pip = _download_get_pip()
    pip_args = []
    if wheelhouse:
        location = Path(wheelhouse).resolve(strict=True)
        pip_args = ["--no-index", "--find-links", str(location), "--only-binary=:all:"]
    with zipfile.ZipFile(archive) as bundle:
        if not {"python.exe", "pythonw.exe"} <= set(bundle.namelist()):
            raise ValueError("嵌入式 Python 缓存不完整。")
        runtime.mkdir(parents=True)
        bundle.extractall(runtime)
    pth = next(runtime.glob("python*._pth"))
    pth.write_text(_patch_pth_content(pth.read_text(encoding="utf-8-sig")), encoding="utf-8")
    # Skipping a download must never skip installing pip for optional engines.
    subprocess.run(
        [str(runtime / "python.exe"), str(get_pip), "--no-compile", "--no-warn-script-location", *pip_args],
        check=True,
    )
    _copy_app(output_dir)
    _install_dependencies(output_dir, pip_args)
    (output_dir / "start-mobile.bat").write_text(
        '@echo off\ncd /d "%~dp0"\n"runtime\\python\\python.exe" -B "app\\server.py" '
        '--lan --https --port 18766 %*\nif errorlevel 1 pause\n',
        encoding="ascii",
    )
    icon = make_ico(output_dir / "app.ico")
    compile_launcher(output_dir / "DaLian.exe", icon)
    (output_dir / "使用说明.txt").write_text(
        f"答练 v{APP_VERSION} 绿色便携版\n\n"
        "完整解压到新目录，核对文件来源后双击 DaLian.exe。升级前先从托盘彻底退出旧版。\n"
        "本应用依赖 Windows 10/11 的 Edge WebView2 Runtime；若系统未安装，请先安装该运行时。\n"
        "语音、姿态与 OCR 引擎可在应用内按需一键下载，安装位置为 "
        "%LOCALAPPDATA%\\DalStudio\\engines\\。\n"
        "点关闭会将窗口最小化到系统托盘并保持后台 Watch 运行；双击桌面图标会直接唤回原窗口，"
        "不会另开浏览器。在托盘选择“彻底退出”即可完全关闭。\n"
        "项目与问答日志使用当前 Windows 用户的 WebView2 本地存储，按端口隔离。外部浏览器有独立项目库。\n"
        "手机遥控或手机独立练习可在可信 Wi-Fi 下双击 start-mobile.bat。使用后关闭手机服务窗口。\n"
        "问答日志可从复盘页导出，包含发言与引文。请核对后再分享。\n"
        "启动或运行日志位于 %LOCALAPPDATA%\\DalStudio\\logs\\desktop.log。\n"
        "命令行执行 DaLian.exe --check 可进行无界面自检。\n",
        encoding="utf-8-sig",
    )
    generate_inno_script(output_dir.parent / "installer.iss")
    return output_dir


def portable_archive(output_dir: Path):
    """Archive only the newly assembled package, excluding build-machine caches."""
    archive = output_dir.parent / f"DaLian-v{APP_VERSION}-win64-portable.zip"
    with tempfile.TemporaryDirectory(prefix="dal-check-") as home:
        env = {**os.environ, "DAL_HOME": home, "RESEARCH_HOME": home}
        env.pop("DAL_DEPS", None)
        subprocess.run([str(output_dir / "DaLian.exe"), "--check"], cwd=output_dir,
                       env=env, check=True, timeout=60)
    with zipfile.ZipFile(archive, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as bundle:
        for path in sorted(output_dir.rglob("*")):
            relative = path.relative_to(output_dir)
            # pip-generated console wrappers refer to the build machine's absolute path.
            # The portable app invokes pip and the other helpers as Python modules.
            if relative.parts[:3] in (("app", ".deps", "bin"), ("runtime", "python", "Scripts")):
                continue
            if path.is_file() and "__pycache__" not in relative.parts and path.suffix != ".pyc":
                bundle.write(path, Path("DaLian") / relative)
    with zipfile.ZipFile(archive) as bundle:
        broken = bundle.testzip()
        if broken:
            raise RuntimeError(f"压缩包校验失败：{broken}")
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    archive.with_suffix(".zip.sha256").write_text(f"{digest}  {archive.name}\n", encoding="ascii")
    return archive


def main(argv=None):
    parser = argparse.ArgumentParser(description="组装答练原生桌面便携包")
    parser.add_argument("--output", type=Path, default=APP_ROOT / "dist" / APP_VERSION / "DaLian")
    parser.add_argument("--python-version", default=DEFAULT_PYTHON_VERSION)
    parser.add_argument("--skip-embed-download", action="store_true")
    parser.add_argument("--wheelhouse", type=Path, help="使用已下载的 pip 和全部运行依赖 wheel 离线组装")
    parser.add_argument("--portable-zip", action="store_true", help="生成便携 ZIP 和 SHA-256 文件")
    args = parser.parse_args(argv)
    result = build(
        args.output,
        skip_embed_download=args.skip_embed_download,
        python_version=args.python_version,
        wheelhouse=args.wheelhouse,
    )
    print(portable_archive(result) if args.portable_zip else result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
