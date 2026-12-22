@echo off
rem MD Desk Whisper helper for Windows. Double-click this file to start it.
cd /d "%~dp0"

where python >nul 2>nul
if errorlevel 1 (
  echo Python isn't installed. Get it from python.org/downloads and tick "Add Python to PATH".
  pause & exit /b 1
)

if not exist .env (
  copy .env.example .env >nul
  echo First time: fill in the .env file that just opened, save it, then double-click start.bat again.
  notepad .env
  pause & exit /b 0
)

if not exist .venv (
  echo Setting up, first time only, a few minutes...
  python -m venv .venv
)
call .venv\Scripts\activate.bat

if not exist .venv\installed.txt (
  python -m pip install --quiet --upgrade pip
  python -m pip install --quiet -r requirements.txt || (echo Install failed. Check your internet. & pause & exit /b 1)
  echo ok > .venv\installed.txt
)

python helper.py
pause
