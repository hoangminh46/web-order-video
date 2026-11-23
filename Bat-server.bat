@echo off
chcp 65001 >nul
title Bat Web Order Video

netstat -ano | findstr /r /c:"127.0.0.1:3210 .*LISTENING" >nul
if %errorlevel%==0 (
  echo Web dang chay san.
  goto open
)

echo Dang bat server...
powershell -NoProfile -Command "Start-ScheduledTask -TaskName 'Web Order Video'"
if errorlevel 1 (
  echo Khong bat duoc. Tac vu "Web Order Video" co the da bi xoa.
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
