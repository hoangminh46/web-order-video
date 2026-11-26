#!/bin/bash
DIR="$(cd "$(dirname "$0")" && pwd)"

ACTIVE=0
if command -v node >/dev/null 2>&1; then
  ACTIVE=$(node "$DIR/app/scripts/count-active.mjs" 2>/dev/null || echo 0)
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

PID=""
if command -v lsof >/dev/null 2>&1; then
  PID=$(lsof -ti :3210)
fi

if [ -n "$PID" ]; then
  kill "$PID" 2>/dev/null
  echo "Đã tắt Web Order Video server (PID $PID)."
else
  echo "Server hiện không chạy."
fi
