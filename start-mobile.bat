@echo off
cd /d "%~dp0"
python -B -c "import paths,sys;sys.path.insert(0,str(paths.deps_dir()));import bs4,pypdf,pypdfium2,PIL.Image,imageio_ffmpeg,opencc,edge_tts,cryptography,qrcode" >nul 2>nul
if errorlevel 1 python -B -c "import paths,subprocess,sys;sys.exit(subprocess.call([sys.executable,'-m','pip','install','--upgrade','--target',str(paths.deps_dir()),'-r','requirements.txt']))"
if errorlevel 1 goto error
python -B server.py --lan --https --open --port 18766 %*
if not errorlevel 1 exit /b 0
:error
pause
exit /b 1
