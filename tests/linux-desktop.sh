#!/bin/sh
# Electron expects a desktop around it: a window manager (maximize) and a secret service (saved passwords).
printf '\n' | gnome-keyring-daemon --unlock --components=secrets >/dev/null
openbox >/dev/null 2>&1 &
exec "$@"
