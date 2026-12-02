@echo off
chcp 65001 >nul
title Bat Web Order Video

netstat -ano | findstr /r /c:"127.0.0.1:3210 .*LISTENING" >nul
if %errorlevel%==0 (
  echo Web dang chay san.
  goto open
)

echo Dang bat server...
rem Without the autostart task (not installed yet, or removed), run the same background loop directly.
powershell -NoProfile -Command "if (Get-ScheduledTask -TaskName 'Web Order Video' -ErrorAction SilentlyContinue) { Start-ScheduledTask -TaskName 'Web Order Video' } else { Start-Process powershell -WindowStyle Hidden -WorkingDirectory '%~dp0app\scripts' -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File start-server.ps1' }"
if errorlevel 1 (
  echo Khong bat duoc server. Hay chay Cai-dat.bat truoc.
  pause
  exit /b 1
)

for /l %%i in (1,1,15) do (
  ping -n 2 127.0.0.1 >nul
  netstat -ano | findstr /r /c:"127.0.0.1:3210 .*LISTENING" >nul
  if not errorlevel 1 goto ready
)
echo Server chua len sau 15 giay. Xem loi trong app\data\server.log
pause
exit /b 1

:ready
echo Da bat server.

:open
start "" "http://127.0.0.1:3210"
exit /b 0
