@echo off
rem Free way online: runs Velt on this PC and opens a Cloudflare Quick Tunnel to it.
cd /d "%~dp0"
set TOOL=
where cloudflared >nul 2>nul && set TOOL=cloudflared
if exist cloudflared.exe set TOOL=cloudflared.exe
if exist cloudflared-windows-amd64.exe set TOOL=cloudflared-windows-amd64.exe
if "%TOOL%"=="" (
  echo cloudflared is missing. Download it into this folder, then run this file again:
  echo https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe
  pause
  exit /b 1
)
set HOST=127.0.0.1
set PORT=3000
set VELT_TRUST_PROXY=1
start "Velt server" cmd /c start.bat
echo.
echo First time? Open http://localhost:3000 and create your admin account.
echo Share the https://....trycloudflare.com address shown below. It changes every time.
echo.
%TOOL% tunnel --url http://127.0.0.1:3000
pause
