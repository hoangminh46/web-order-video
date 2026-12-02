#!/bin/bash
# Runs the web server and brings it back if it stops (macOS/Linux twin of start-server.ps1). Started by Bat-server.command.
cd "$(dirname "$0")/.." || exit 1
. scripts/mac-env.sh
mkdir -p data
while true; do
  node src/server.js >> data/server.log 2>&1
  sleep 10
done
