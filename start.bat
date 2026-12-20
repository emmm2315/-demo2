@echo off
cd /d "%~dp0"
python -c "import sys;sys.path.insert(0,'.deps');import bs4,pypdf" >nul 2>nul
if errorlevel 1 python -m pip install --target .deps -r requirements.txt
if errorlevel 1 goto error
python server.py
:error
pause
