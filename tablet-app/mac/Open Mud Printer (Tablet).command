#!/bin/bash
# Double-click to open the mud printer's controls, served by the Galaxy Tab
# (the Mud Printer app). Same screen as the tablet; changes show on both.
# The Mac must be on the same Wi-Fi as the tablet (Dirtworks now, the tablet's
# hotspot in the field). The Mud Printer app must be open on the tablet.
#
# It remembers the tablet's last address and, if that stops answering,
# searches this Wi-Fi for it (a few seconds).
CACHE="$HOME/.mudprinter-tablet-address"

is_controller() {   # the tablet's controller answers /api/esp32
  curl -s -m 1 "http://$1:8000/api/esp32" 2>/dev/null | grep -q '"link"'
}

ADDR=""
if [ -f "$CACHE" ] && is_controller "$(cat "$CACHE")"; then
  ADDR="$(cat "$CACHE")"
else
  echo "Looking for the Mud Printer tablet on this Wi-Fi..."
  ME="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null)"
  if [ -z "$ME" ]; then
    osascript -e 'display alert "Mud Printer" message "This Mac is not on Wi-Fi. Join the same Wi-Fi as the tablet and try again."'
    exit 1
  fi
  BASE="${ME%.*}"
  ADDR="$(for i in $(seq 1 254); do echo "$BASE.$i"; done | grep -vx "$ME" |
    xargs -P 64 -I{} sh -c 'curl -s -m 1 "http://{}:8000/api/esp32" 2>/dev/null | grep -q "\"link\"" && echo {}' |
    head -1)"
  if [ -z "$ADDR" ]; then
    osascript -e 'display alert "Mud Printer" message "Could not find the tablet. Check that the Mud Printer app is open on it and that this Mac is on the same Wi-Fi. The address is also shown in the dark bar at the top of the app."'
    exit 1
  fi
  echo "$ADDR" > "$CACHE"
fi

URL="http://$ADDR:8000"
echo "Opening $URL"
if [ -d "/Applications/Google Chrome.app" ]; then
  open -na "Google Chrome" --args --app="$URL"
else
  open "$URL"
fi
