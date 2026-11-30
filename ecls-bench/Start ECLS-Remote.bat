@echo off
rem Double-click to start ECLS-Remote (Windows). It opens in its own window.
rem The first time, it sets itself up (about a minute; needs Python 3.10+ from python.org).
rem Keep this window open while you use ECLS-Remote; close it (or press the power button) to stop.
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo First start: setting up ECLS-Remote...
  python -m venv .venv || goto fail
  ".venv\Scripts\pip" install -q -r requirements.txt || goto fail
)
".venv\Scripts\python" -m ecls_remote %*
if errorlevel 1 pause
exit /b

:fail
echo Setup failed. Install Python 3.10 or newer from https://www.python.org/downloads/
echo (tick "Add python.exe to PATH" in the installer) and try again.
pause
