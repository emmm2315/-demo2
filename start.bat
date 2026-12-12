@echo off
cd /d "%~dp0"
if not exist .deps\pypdf python -m pip install --target .deps -r requirements.txt
python server.py
pause
