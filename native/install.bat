@echo off
rem Double-click this file. It only runs install.ps1 from this folder.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
set RESULT=%ERRORLEVEL%
if not defined CI pause
exit /b %RESULT%
