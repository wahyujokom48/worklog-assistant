@echo off
title WorkLog Assistant - Online via Cloudflare Tunnel
cd /d "%~dp0"

echo ========================================================
echo   WorkLog Assistant - Mode Online via Cloudflare Tunnel
echo ========================================================
echo.

REM 1. Pastikan Python venv siap
if not exist "venv\Scripts\python.exe" (
    echo [INFO] Menyiapkan virtual environment Python...
    python -m venv venv
    venv\Scripts\python.exe -m pip install -r requirements.txt
)

REM 2. Cek apakah cloudflared sudah terinstall
where cloudflared >nul 2>nul
if %errorlevel% neq 0 goto install_cf
goto start_app

:install_cf
echo [INFO] Cloudflare Tunnel / cloudflared belum terinstall.
echo [INFO] Menginstall cloudflared otomatis via winget...
winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements
echo.
echo [INFO] Selesai install! Silakan tutup jendela ini lalu jalankan ulang run_online.bat.
pause
exit /b

:start_app
REM 3. Jalankan Server FastAPI + Bot Telegram di jendela terpisah
echo [INFO] Menjalankan server lokal di http://localhost:8000 ...
start "WorkLog Server - Jangan Ditutup" cmd /k "cd /d "%~dp0" && venv\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000"

REM Tunggu 3 detik agar server siap
timeout /t 3 /nobreak >nul

REM 4. Jalankan Cloudflare Tunnel
echo.
echo [INFO] Membuka akses publik via Cloudflare Tunnel...
echo [INFO] Cari link berakhiran ".trycloudflare.com" di bawah ini lalu bagikan ke tim Anda!
echo [INFO] JANGAN TUTUP jendela ini selama dashboard ingin diakses online.
echo.
cloudflared tunnel --url http://localhost:8000
pause
