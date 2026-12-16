@echo off
REM Starts the camera server, then opens the 4-camera wall.
cd /d "%~dp0"
if not exist go2rtc.exe (
  echo go2rtc.exe not found in this folder. See README.md, step 1.
  pause
  exit /b 1
)
start "" go2rtc.exe -config go2rtc.yaml
timeout /t 3 >nul
start "" "%~dp0index.html"
