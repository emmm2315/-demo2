@echo off
cd /d "%~dp0"
python -c "import sys;sys.path.insert(0,'.deps');import bs4,pypdf,pypdfium2,PIL,imageio_ffmpeg,opencc,edge_tts,cryptography,qrcode" >nul 2>nul
if errorlevel 1 python -m pip install --target .deps -r requirements.txt
if errorlevel 1 goto error
python -B server.py --lan --https --open --port 18766 %*
if not errorlevel 1 exit /b 0
:error
pause
exit /b 1
