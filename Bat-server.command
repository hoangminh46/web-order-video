#!/bin/bash
# Starts the web server in the background (it restarts itself if it stops) and opens it in the browser.
ROOT="$(cd "$(dirname "$0")" && pwd)"
. "$ROOT/app/scripts/mac-env.sh"
PORT=$(grep -m1 '^PORT=' "$ROOT/app/.env" 2>/dev/null | cut -d= -f2- | tr -d ' \r')
PORT="${PORT:-3210}"
URL="http://127.0.0.1:$PORT"

listening() { lsof -Pi :"$PORT" -sTCP:LISTEN -t >/dev/null 2>&1; }
open_url() { if [ "$(uname)" = "Darwin" ]; then open "$URL"; else xdg-open "$URL" >/dev/null 2>&1; fi; }

if listening; then
  echo "Web Order Video server đang chạy sẵn."
  open_url
  exit 0
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Chưa có Node.js. Hãy chạy Cai-dat.command trước."
  exit 1
fi

echo "Đang bật Web Order Video server..."
mkdir -p "$ROOT/app/data"
chmod +x "$ROOT/app/scripts/start-server.sh" 2>/dev/null || true
nohup "$ROOT/app/scripts/start-server.sh" </dev/null >/dev/null 2>&1 &

for i in $(seq 1 15); do
  sleep 1
  if listening; then
    echo "Đã bật server tại $URL"
    open_url
    exit 0
  fi
done

echo "Server chưa phản hồi sau 15 giây. Hãy kiểm tra lỗi trong app/data/server.log"
exit 1
