#!/bin/sh
# Game Night offline server (Mac / Linux / Android Termux)
cd "$(dirname "$0")"
command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock   # keep Android awake with the screen off
exec node server.js
