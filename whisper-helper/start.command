#!/bin/bash
# MD Desk Whisper helper for Mac. Double-click this file to start it.
cd "$(dirname "$0")" || exit 1

if ! command -v python3 >/dev/null 2>&1; then
  echo "Python isn't installed. Get it from python.org/downloads, then double-click this file again."
  read -r -p "Press Enter to close." _; exit 1
fi

if [ ! -f .env ]; then
  cp .env.example .env
  echo "First time: fill in the .env file that just opened (MD_DESK_URL and INBOX_API_KEY), save it, then double-click start.command again."
  open -e .env
  read -r -p "Press Enter to close." _; exit 0
fi

if [ ! -d .venv ]; then
  echo "Setting up (first time only, a few minutes)…"
  python3 -m venv .venv || { read -r -p "Couldn't create the Python environment. Press Enter to close." _; exit 1; }
fi
source .venv/bin/activate

# Install or update the Whisper library only when requirements.txt changes.
if [ ! -f .venv/.installed ] || [ requirements.txt -nt .venv/.installed ]; then
  python -m pip install --quiet --upgrade pip
  python -m pip install --quiet -r requirements.txt || { read -r -p "Install failed (check your internet). Press Enter to close." _; exit 1; }
  touch .venv/.installed
fi

python helper.py
read -r -p "The helper stopped. Press Enter to close." _
