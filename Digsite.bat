@echo off
REM ===== Digsite launcher — double-click to start =====
cd /d "%~dp0"

where node >nul 2>nul || (echo Node.js not found. Run setup.bat first. & pause & exit /b 1)
if not exist node_modules (echo Dependencies not installed. Run setup.bat first. & pause & exit /b 1)

echo.
echo   Starting Digsite...
echo     Overlay (OBS Browser Source):  http://localhost:7373
echo     Backoffice:                    http://localhost:7374
echo.

REM open the backoffice a few seconds after the server comes up
start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep 4; Start-Process 'http://localhost:7374'"

call npm run live

echo.
echo   Digsite stopped. Press any key to close.
pause >nul
