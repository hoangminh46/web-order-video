@echo off
chcp 65001 >nul
title Cai dat Web Order Video
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0app\scripts\setup.ps1"
pause
