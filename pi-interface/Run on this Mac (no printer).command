#!/bin/bash
# Double-click to start the Mud Printer interface on this Mac. It opens in your web browser.
# On the Mac there's no printer attached, so it runs without moving anything: use it to load and
# check .mudjob files (they live in "Mud Jobs", next to this file). On the printer itself it runs on the Pi.
cd "$(dirname "$0")" || exit 1
PORT="${MUD_PRINTER_PORT:-8000}"
URL="http://127.0.0.1:$PORT"

alive() { curl -s --max-time 1 "$URL/api/state" >/dev/null; }

if ! alive; then
  if [ ! -x .venv/bin/uvicorn ]; then
    echo "First start: setting up (about a minute)…"
    python3 -m venv .venv || { read -r -p "Python 3.9+ needed — press Return to close."; exit 1; }
    .venv/bin/python -m pip install -q -r requirements.txt || { read -r -p "Install failed — press Return to close."; exit 1; }
  fi
  # The Arduino shows up as a USB serial port when its cable is plugged into this Mac
  ARDUINO=$(ls /dev/cu.usbmodem* /dev/cu.usbserial* /dev/cu.wchusbserial* 2>/dev/null | head -1)
  if [ -n "$ARDUINO" ]; then echo "Arduino found on $ARDUINO"; else
    echo "No Arduino found: plug its USB cable into this Mac, then Stop and Start again."; ARDUINO=/dev/null-no-arduino; fi
  SERIAL_PORT="$ARDUINO" HOST=127.0.0.1 PORT="$PORT" HARDWARE_BACKEND=none \
    nohup .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port "$PORT" < /dev/null >> local-server.log 2>&1 &
  echo $! > .local-server.pid
  disown
  for _ in $(seq 60); do alive && break; sleep 0.25; done
  alive || { echo "The interface didn't start — see local-server.log"; tail -20 local-server.log; read -r -p "Press Return to close."; exit 1; }
fi

if [ -d "/Applications/Google Chrome.app" ]; then
  open -na "Google Chrome" --args --app="$URL"
elif [ -d "/Applications/Microsoft Edge.app" ]; then
  open -na "Microsoft Edge" --args --app="$URL"
else
  open "$URL"
fi
echo "Mud Printer interface is running at $URL — you can close this window."
