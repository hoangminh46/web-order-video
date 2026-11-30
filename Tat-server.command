#!/bin/bash
# Stops the web server and its restart loop, warning first if orders are still running.
ROOT="$(cd "$(dirname "$0")" && pwd)"
. "$ROOT/app/scripts/mac-env.sh"

ACTIVE=0
if command -v node >/dev/null 2>&1; then
  ACTIVE=$(node "$ROOT/app/scripts/count-active.mjs" 2>/dev/null || echo 0)
fi

if [ "$ACTIVE" != "0" ] && [ "$ACTIVE" != "" ]; then
  echo "CẢNH BÁO: Đang có $ACTIVE order đang chạy hoặc xếp hàng."
  echo "Nếu tắt bây giờ, order đang chạy sẽ bị dừng và báo lỗi."
  read -p "Bạn vẫn muốn tắt server? (y/N): " choice
  case "$choice" in
    y|Y ) ;;
    * ) echo "Đã huỷ thao tác tắt."; exit 0;;
  esac
fi

# Stop the loop first, or it brings node back 10 seconds later.
pkill -f "$ROOT/app/scripts/start-server.sh" 2>/dev/null

PID=$(lsof -ti :3210 -sTCP:LISTEN 2>/dev/null)
if [ -n "$PID" ]; then
  pkill -P "$PID" 2>/dev/null  # the Claude run of an active order
  kill "$PID" 2>/dev/null
  echo "Đã tắt Web Order Video server."
else
  echo "Server hiện không chạy."
fi
