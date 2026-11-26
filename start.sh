#!/bin/bash
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR/app" || exit 1
mkdir -p data

# Check if already listening on port 3210
if command -v lsof >/dev/null 2>&1; then
  if lsof -Pi :3210 -sTCP:LISTEN -t >/dev/null ; then
    echo "Web Order Video server đang chạy sẵn."
    if [ "$(uname)" = "Darwin" ]; then
      open "http://127.0.0.1:3210" 2>/dev/null
    else
      xdg-open "http://127.0.0.1:3210" 2>/dev/null
    fi
    exit 0
  fi
fi

echo "Đang bật Web Order Video server..."
nohup node src/server.js >> data/server.log 2>&1 &
SERVER_PID=$!
echo "Server đã khởi động ở background (PID: $SERVER_PID)"

for i in {1..15}; do
  sleep 1
  if command -v lsof >/dev/null 2>&1; then
    if lsof -Pi :3210 -sTCP:LISTEN -t >/dev/null ; then
      echo "Đã bật server thành công tại http://127.0.0.1:3210"
      if [ "$(uname)" = "Darwin" ]; then
        open "http://127.0.0.1:3210" 2>/dev/null
      else
        xdg-open "http://127.0.0.1:3210" 2>/dev/null
      fi
      exit 0
    fi
  fi
done

echo "Server chưa phản hồi sau 15 giây. Hãy kiểm tra lỗi trong app/data/server.log"
exit 1
