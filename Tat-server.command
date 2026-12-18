#!/bin/bash
# Stops the web server and its restart loop, warning first if orders or AI chats are still running.
ROOT="$(cd "$(dirname "$0")" && pwd)"
. "$ROOT/app/scripts/mac-env.sh"

ACTIVE=0
if command -v node >/dev/null 2>&1; then
  ACTIVE=$(node "$ROOT/app/scripts/count-active.mjs" 2>/dev/null || echo 0)
fi

if [ "$ACTIVE" != "0" ] && [ "$ACTIVE" != "" ]; then
  echo "CẢNH BÁO: Đang có $ACTIVE order hoặc trợ lý AI đang chạy."
  echo "Nếu tắt bây giờ, order đang chạy sẽ bị dừng và báo lỗi; lượt AI đang sửa project sẽ bị huỷ và khôi phục khi bật lại server."
  read -p "Bạn vẫn muốn tắt server? (y/N): " choice
  case "$choice" in
    y|Y ) ;;
    * ) echo "Đã huỷ thao tác tắt."; exit 0;;
  esac
fi

# Stop the loop first (literal substring match so parentheses/dots in folder names work), or it brings node back 10 seconds later.
for lpid in $(ps -axo pid=,command= | awk -v pat="$ROOT/app/scripts/start-server.sh" 'index($0, pat) && !/awk/ {print $1}'); do
  kill "$lpid" 2>/dev/null || true
done

kill_tree() {
  for c in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$c"; done
  kill "$1" 2>/dev/null || true
}

PORT=$(grep -m1 '^PORT=' "$ROOT/app/.env" 2>/dev/null | cut -d= -f2- | tr -d ' \r')
PORT="${PORT:-3210}"
PIDS=$(lsof -ti :"$PORT" -sTCP:LISTEN 2>/dev/null | sort -u)
if [ -n "$PIDS" ]; then
  for pid in $PIDS; do
    kill_tree "$pid"
  done
  echo "Đã tắt Web Order Video server."
else
  echo "Server hiện không chạy."
fi
