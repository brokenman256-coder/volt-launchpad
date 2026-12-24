@echo off
cd /d "%~dp0"
set VELT_SUPERVISED=1
:again
node server.js
echo Velt stopped. Starting again in 5 seconds. Close this window to stop it.
timeout /t 5 >nul
goto again
