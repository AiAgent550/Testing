#!/bin/sh
# Starts the camera server, then opens the 4-camera wall.
cd "$(dirname "$0")"
BIN=$(ls go2rtc* 2>/dev/null | grep -v '\.yaml$' | head -n 1)
if [ -z "$BIN" ]; then
  echo "go2rtc not found in this folder. See README.md, step 1."
  exit 1
fi
chmod +x "$BIN"
"./$BIN" -config go2rtc.yaml &
sleep 3
if command -v open >/dev/null; then open index.html; else xdg-open index.html; fi
wait
