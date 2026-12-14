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
ok_line() { printf '  \033[32m[OK]\033[0m %s\n' "$1"; }
err_line() { printf '  \033[31m[LỖI]\033[0m %s\n' "$1"; }
warn_line() { printf '  \033[33m[CHƯA CÓ]\033[0m %s\n' "$1"; }
opt_line() { printf '  \033[90m[TUỲ CHỌN]\033[0m %s\n' "$1"; }
pause_if_tty() { if [ -t 0 ]; then printf '\n'; read -r -p "Nhấn Enter để đóng cửa sổ..." _; fi; }
fail() {
  printf '\n\033[31m================================================================\n'
  printf '  LỖI CÀI ĐẶT: %s\n' "$1"
  printf '\033[33m  Hãy kiểm tra mạng/quyền rồi nhấp đúp lại Cai-dat.command\n'
  printf '  (các phần đã cài thành công sẽ tự động được bỏ qua).\n'
  printf '\033[31m================================================================\033[0m\n'
  pause_if_tty
  exit 1
}

printf '\033[36m================================================================\n'
printf '  CÀI ĐẶT WEB ORDER VIDEO (macOS)\n'
printf '  An toàn khi chạy lại - phần nào có rồi sẽ tự động bỏ qua.\n'
printf '================================================================\033[0m\n'

step "[1/6] Homebrew"
if ! command -v brew >/dev/null 2>&1; then
  echo "==> Đang cài Homebrew (máy sẽ hỏi mật khẩu đăng nhập Mac)..."
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" || fail "Chưa cài được Homebrew. Xem https://brew.sh rồi chạy lại Cai-dat.command."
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
    brew install python@3.12 || fail "Không cài được Python 3.12 qua Homebrew."
    PY="$(brew --prefix python@3.12)/bin/python3.12"
  fi
  py_ok "$PY" || fail "Chưa có Python 3.10-3.13 (onnxruntime/faster-whisper cần Python <= 3.13)."
  "$PY" -m venv "$APP/.venv" || fail "Không tạo được môi trường ảo app/.venv."
fi

step "[4/6] ffmpeg"
command -v ffprobe >/dev/null 2>&1 || brew install ffmpeg || fail "Không cài được ffmpeg qua Homebrew."

step "[5/6] Claude Code"
if ! command -v claude >/dev/null 2>&1; then
  curl -fsSL https://claude.ai/install.sh | bash || echo "Không cài được Claude Code, xem https://docs.claude.com/claude-code"
  . "$APP/scripts/mac-env.sh"
fi

step "[6/6] Thư viện của app (Node + Python, Whisper + Bộ render video)"
cd "$APP"
SKIP_PYTHON_SETUP=1 npm install --no-fund --no-audit || fail "npm install thất bại (kiểm tra mạng rồi chạy lại)."
node scripts/setup-python.mjs || fail "Cài thư viện Python thất bại (kiểm tra mạng rồi chạy lại)."
# Video renderer (Remotion) and the headless Chromium it draws frames with.
(cd "$APP/renderer" && npm ci --no-fund --no-audit && npx remotion browser ensure) || fail "Cài bộ render video thất bại (kiểm tra mạng rồi chạy lại)."
[ -f "$APP/node_modules/hyperframes/bin/hyperframes.mjs" ] && (node "$APP/node_modules/hyperframes/bin/hyperframes.mjs" browser ensure || echo "Chưa tải được Chromium cho HyperFrames (sẽ tự tải ở lần tạo hoạt họa đầu tiên).")

# From here on, never abort abruptly before showing the readiness checklist.
set +e
"$ROOT/Bat-server.command" || true

# Verify every component so the user sees a clear readiness checklist.
PORT=$(grep -m1 '^PORT=' "$APP/.env" 2>/dev/null | cut -d= -f2- | tr -d ' \r')
PORT="${PORT:-3210}"
PASSWORD=$(grep -m1 '^APP_PASSWORD=' "$APP/.env" 2>/dev/null | cut -d= -f2- | tr -d ' \r')
RUNNER=$(grep -m1 '^RUNNER=' "$APP/.env" 2>/dev/null | cut -d= -f2- | tr -d ' \r' | tr '[:upper:]' '[:lower:]')

NODE_OK=0; node_ok && NODE_OK=1
NODE_VER=$(node -v 2>/dev/null || echo "")
PY_WHISPER_OK=0
if [ -x "$APP/.venv/bin/python" ] && "$APP/.venv/bin/python" -c 'import PIL; import importlib.util as u; assert u.find_spec("mlx_whisper") or u.find_spec("faster_whisper")' >/dev/null 2>&1; then
  PY_WHISPER_OK=1
fi
FFMPEG_OK=0; command -v ffprobe >/dev/null 2>&1 && FFMPEG_OK=1
RENDERER_OK=0; [ -d "$APP/renderer/node_modules/@remotion/renderer" ] && RENDERER_OK=1
SERVER_OK=0; lsof -Pi :"$PORT" -sTCP:LISTEN -t >/dev/null 2>&1 && SERVER_OK=1
CLAUDE_OK=0; command -v claude >/dev/null 2>&1 && CLAUDE_OK=1
AI_OK=0; { [ "$CLAUDE_OK" = 1 ] || [ "$RUNNER" = "gemini" ]; } && AI_OK=1
CAPCUT_OK=0
if [ -d "$HOME/Movies/CapCut/User Data/Projects/com.lveditor.draft" ] || \
   [ -d "$HOME/Library/Containers/com.lemon.lvoverseas/Data/Movies/CapCut/User Data/Projects/com.lveditor.draft" ]; then
  CAPCUT_OK=1
fi

printf '\n\033[36m================ KIỂM TRA TRẠNG THÁI HỆ THỐNG ================\033[0m\n'
[ "$NODE_OK" = 1 ]       && ok_line "Node.js ($NODE_VER)"                                   || err_line "Node.js >= 24 chưa có"
[ "$PY_WHISPER_OK" = 1 ] && ok_line "Python (.venv) + Pillow + Whisper"                    || err_line "Thiếu thư viện Python/Whisper trong app/.venv"
[ "$FFMPEG_OK" = 1 ]     && ok_line "ffmpeg / ffprobe"                                     || err_line "Chưa có ffmpeg/ffprobe"
[ "$RENDERER_OK" = 1 ]   && ok_line "Bộ render video (Remotion + Chromium)"                || err_line "Chưa cài đủ bộ render trong app/renderer"
[ "$SERVER_OK" = 1 ]     && ok_line "Server web đang chạy tại http://127.0.0.1:$PORT"      || err_line "Server chưa lên (xem lỗi trong app/data/server.log)"
if [ "$CLAUDE_OK" = 1 ]; then
  ok_line "Claude Code (chỉ cần đăng nhập 1 lần nếu chưa đăng nhập)"
elif [ "$RUNNER" = "gemini" ]; then
  ok_line "AI Runner: Gemini (RUNNER=gemini)"
else
  warn_line "Claude Code chưa cài được (order AI chưa chạy được cho tới khi cài)"
fi
if [ "$CAPCUT_OK" = 1 ]; then
  ok_line "CapCut for Mac (hỗ trợ xuất project CapCut)"
else
  opt_line "Chưa thấy CapCut cho Mac (vẫn dùng web & xuất MP4 bình thường; muốn xuất CapCut thì cài và mở CapCut 1 lần)"
fi

if [ "$NODE_OK" = 1 ] && [ "$PY_WHISPER_OK" = 1 ] && [ "$FFMPEG_OK" = 1 ] && [ "$RENDERER_OK" = 1 ] && [ "$SERVER_OK" = 1 ] && [ "$AI_OK" = 1 ]; then
  printf '\n\033[32m================================================================\n'
  printf '  HỆ THỐNG ĐÃ CÀI ĐẶT ĐẦY ĐỦ VÀ SẴN SÀNG SỬ DỤNG!\n'
  printf '================================================================\033[0m\n'
else
  printf '\n\033[33m================================================================\n'
  printf '  CHƯA SẴN SÀNG HOÀN TOÀN - XEM MỤC [LỖI] / [CHƯA CÓ] Ở TRÊN\n'
  printf '  Hãy kiểm tra mạng rồi nhấp đúp lại Cai-dat.command.\n'
  printf '================================================================\033[0m\n'
fi

echo "Web:       http://127.0.0.1:$PORT"
echo "Tài khoản: admin"
echo "Mật khẩu:  $PASSWORD   (lưu trong app/.env)"
echo "Hằng ngày: nhấp đúp Bat-server.command để bật, Tat-server.command để tắt."

if [ "$CLAUDE_OK" = 1 ] && [ "$RUNNER" != "gemini" ] && [ -t 0 ]; then
  printf '\n'
  read -r -p "Nếu chưa đăng nhập Claude, gõ Y rồi nhấn Enter để mở đăng nhập ngay (Enter để bỏ qua): " ANS
  case "$ANS" in
    [yY]*) claude ;;
  esac
fi

pause_if_tty
