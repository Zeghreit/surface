@echo off
cd /d "%~dp0"
echo Surface (static, like Kubik): http://localhost:8000/
echo For Banana prompt editing start server.py instead: run.bat
py -m http.server 8000 --bind 127.0.0.1
