#!/bin/bash
# Double-click to start ECLS-Remote (macOS). It opens in its own window.
# The first time, it sets itself up (about a minute; needs Python 3.10+ from python.org).
# Keep this Terminal window open while you use ECLS-Remote; close it (or press ⏻) to stop.
cd "$(dirname "$0")" || exit 1
if [ ! -x .venv/bin/python ]; then
  echo "First start: setting up ECLS-Remote..."
  if ! python3 -m venv .venv || ! .venv/bin/pip install -q -r requirements.txt; then
    echo "Setup failed. Install Python 3.10 or newer from https://www.python.org/downloads/ and try again."
    read -r -p "Press Enter to close."
    exit 1
  fi
fi
.venv/bin/python -m ecls_remote "$@" || read -r -p "ECLS-Remote stopped with an error (above). Press Enter to close."
