@echo off
rem Is file par double-click karein. Sirf isi folder ka install.ps1 chalata hai.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
set RESULT=%ERRORLEVEL%
if not defined CI pause
exit /b %RESULT%
