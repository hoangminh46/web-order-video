#!/bin/bash
# One-time setup on a Mac: installs what is missing (Homebrew, Node, Python, ffmpeg, Claude Code) and the app's packages,
# then starts the server. Safe to run again; it skips what is already there.
set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"
APP="$ROOT/app"
# Restore execute bits in case the repo was downloaded as a ZIP on macOS.
chmod +x "$ROOT"/*.command "$APP/scripts/start-server.sh" 2>/dev/null || true
. "$APP/scripts/mac-env.sh"

step() { printf '\n\033[33m%s\033[0m\n' "$1"; }
fail() { printf '\n\033[31mLỖI: %s\033[0m\n' "$1"; exit 1; }

step "[1/6] Homebrew"
if ! command -v brew >/dev/null 2>&1; then
  echo "==> Đang cài Homebrew (máy sẽ hỏi mật khẩu đăng nhập Mac)..."
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
  . "$APP/scripts/mac-env.sh"
fi
command -v brew >/dev/null 2>&1 || fail "Chưa cài được Homebrew. Xem https://brew.sh rồi chạy lại Cai-dat.command."

step "[2/6] Node.js >= 24"
node_ok() { node -e 'process.exit(+process.versions.node.split(".")[0] >= 24 ? 0 : 1)' >/dev/null 2>&1; }
node_ok || brew install node || true
node_ok || brew upgrade node || true
node_ok || fail "Node.js trên máy cũ hơn bản 24 (có thể do nvm). Hãy dùng Node 24 trở lên rồi chạy lại."

step "[3/6] Python 3.10-3.13"
py_ok() { "$1" -c 'import sys; sys.exit(0 if (3, 10) <= sys.version_info < (3, 14) else 1)' >/dev/null 2>&1; }
if [ ! -d "$APP/.venv" ]; then
  PY=""
  for cand in python3 python3.12 python3.11 python3.13; do
    if command -v "$cand" >/dev/null 2>&1 && py_ok "$cand"; then PY="$cand"; break; fi
  done
  if [ -z "$PY" ]; then
    brew install python@3.12
    PY="$(brew --prefix python@3.12)/bin/python3.12"
  fi
  py_ok "$PY" || fail "Chưa có Python 3.10-3.13 (onnxruntime/faster-whisper cần Python <= 3.13)."
  "$PY" -m venv "$APP/.venv"
fi

step "[4/6] ffmpeg"
command -v ffprobe >/dev/null 2>&1 || brew install ffmpeg

step "[5/6] Claude Code"
if ! command -v claude >/dev/null 2>&1; then
  curl -fsSL https://claude.ai/install.sh | bash || echo "Không cài được Claude Code, xem https://docs.claude.com/claude-code"
  . "$APP/scripts/mac-env.sh"
fi

step "[6/6] Thư viện của app (Node + Python, Whisper)"
cd "$APP"
SKIP_PYTHON_SETUP=1 npm install --no-fund --no-audit || fail "npm install thất bại (kiểm tra mạng rồi chạy lại)."
node scripts/setup-python.mjs || fail "Cài thư viện Python thất bại (kiểm tra mạng rồi chạy lại)."
# Video renderer (Remotion) and the headless Chromium it draws frames with.
(cd "$APP/renderer" && npm ci --no-fund --no-audit && npx remotion browser ensure) || fail "Cài bộ render video thất bại (kiểm tra mạng rồi chạy lại)."

if [ ! -d "$HOME/Movies/CapCut/User Data/Projects/com.lveditor.draft" ] && \
   [ ! -d "$HOME/Library/Containers/com.lemon.lvoverseas/Data/Movies/CapCut/User Data/Projects/com.lveditor.draft" ]; then
  echo "Không thấy CapCut (không bắt buộc): web vẫn làm, sửa và xuất MP4 đầy đủ. Muốn xuất thêm project CapCut thì cài CapCut cho Mac, mở nó 1 lần rồi tắt/bật lại server."
fi

"$ROOT/Bat-server.command" || true

PORT=$(grep -m1 '^PORT=' "$APP/.env" 2>/dev/null | cut -d= -f2- | tr -d ' \r')
PORT="${PORT:-3210}"
PASSWORD=$(grep -m1 '^APP_PASSWORD=' "$APP/.env" 2>/dev/null | cut -d= -f2- | tr -d '\r')
printf '\n\033[32m==================== CÀI ĐẶT XONG ====================\033[0m\n'
echo "Web:       http://127.0.0.1:$PORT"
echo "Tài khoản: admin"
echo "Mật khẩu:  $PASSWORD   (lưu trong app/.env)"
command -v claude >/dev/null 2>&1 || echo "CHÚ Ý: chưa có lệnh claude, order sẽ không chạy được cho tới khi cài Claude Code."
echo "Nếu chưa đăng nhập Claude: mở Terminal, gõ  claude  và đăng nhập 1 lần."
echo "Lần sau: nhấp đúp Bat-server.command để bật, Tat-server.command để tắt."
