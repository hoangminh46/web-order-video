@echo off
chcp 65001 >nul
title Tat Web Order Video

set "ACTIVE=0"
for /f %%n in ('node "%~dp0app\scripts\count-active.mjs" 2^>nul') do set "ACTIVE=%%n"
if not "%ACTIVE%"=="0" (
  echo Dang co %ACTIVE% order hoac tro ly AI dang chay.
  echo Neu tat bay gio, order dang chay se bi dung va bao loi; luot AI dang sua project se bi huy va khoi phuc khi bat lai server.
  choice /m "Van tat server"
  if errorlevel 2 exit /b 0
)

set "PORT=3210"
if exist "%~dp0app\.env" for /f "usebackq tokens=1,* delims==" %%a in ("%~dp0app\.env") do if /i "%%a"=="PORT" set "PORT=%%b"

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0app\scripts\stop-server.ps1"
ping -n 3 127.0.0.1 >nul

netstat -ano | findstr /r /c:"127.0.0.1:%PORT% .*LISTENING" >nul
if %errorlevel%==0 (
  echo Chua tat duoc server.
  pause
  exit /b 1
)
echo Da tat server. Server se tu bat lai khi ban dang nhap Windows lan sau.
ping -n 4 127.0.0.1 >nul
exit /b 0
