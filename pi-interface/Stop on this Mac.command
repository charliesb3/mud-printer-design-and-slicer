#!/bin/bash
# Double-click to stop the Mud Printer interface started by "Start Mud Printer".
cd "$(dirname "$0")" || exit 1
if [ -f .local-server.pid ] && kill "$(cat .local-server.pid)" 2>/dev/null; then
  echo "Stopped."
else
  pkill -f "uvicorn app.main:app --host 127.0.0.1" && echo "Stopped." || echo "It wasn't running."
fi
rm -f .local-server.pid
