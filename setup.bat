@echo off
REM ===== Digsite installer — double-click to set up =====
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js is not installed. Digsite needs Node 24 or newer.
  echo   Get it from  https://nodejs.org   then double-click this file again.
  echo.
  pause
  exit /b 1
)

node scripts\setup.mjs
echo.
pause
