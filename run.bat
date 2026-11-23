@echo off
title WorkLog & Evidence Assistant
cd /d "%~dp0"

echo ========================================================
echo        WorkLog & Evidence Assistant (Bot + Web)
echo ========================================================
echo.

if not exist "venv\Scripts\python.exe" (
    echo [INFO] Menyiapkan lingkungan virtual environment Python...
    python -m venv venv
    venv\Scripts\python.exe -m pip install -r requirements.txt
)

echo [INFO] Menjalankan server aplikasi di http://localhost:8000 ...
echo [INFO] Tekan Ctrl+C di terminal ini untuk mematikan server.
echo.

start http://localhost:8000
venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
pause
