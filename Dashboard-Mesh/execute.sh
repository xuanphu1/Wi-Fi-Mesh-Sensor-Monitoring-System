#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# Ensure user-local node/npm binaries are on PATH (e.g. ~/.local/bin, nvm)
export PATH="$HOME/.local/bin:/usr/local/bin:$PATH"
if [ -s "$HOME/.nvm/nvm.sh" ] && ! command -v node >/dev/null 2>&1; then
  # shellcheck disable=SC1091
  source "$HOME/.nvm/nvm.sh"
fi

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "[ERROR] Không tìm thấy node/npm trong PATH."
  exit 1
fi

PID_FILE="$SCRIPT_DIR/.msms-dev.pid"
LOG_FILE="$SCRIPT_DIR/.msms-dev.log"
BG_MODE=0

for arg in "$@"; do
  case "$arg" in
    --bg|-d|--daemon)
      BG_MODE=1
      ;;
    --help|-h)
      echo "Cách dùng: ./execute.sh [--bg]"
      echo "  (mặc định) : Chạy trực tiếp trên terminal hiện tại (Ctrl+C để dừng)"
      echo "  --bg       : Chạy nền, ghi log vào .msms-dev.log (dùng ./stop.sh để dừng)"
      exit 0
      ;;
  esac
done

# Kiểm tra phiên đang chạy
if [ -f "$PID_FILE" ]; then
  OLD_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    echo "MSMS Dashboard đang chạy rồi (PID: $OLD_PID)."
    echo "Hãy chạy ./stop.sh trước khi khởi động phiên mới."
    exit 1
  fi
  rm -f "$PID_FILE"
fi

# Kiểm tra port 3000 / 9090 có bị chiếm không
for PORT in 3000 9090; do
  if ss -tln 2>/dev/null | grep -qE ":${PORT}\b"; then
    echo "[WARN] Cổng $PORT đang được sử dụng. Hãy chạy ./stop.sh hoặc kiểm tra tiến trình đang chiếm cổng."
    exit 1
  fi
done

CRACO_BIN="$SCRIPT_DIR/node_modules/@craco/craco/dist/bin/craco.js"

# Tự động cài đặt dependencies nếu thiếu hoặc chưa đồng bộ với package.json
if [ ! -d "$SCRIPT_DIR/node_modules" ] || [ ! -f "$CRACO_BIN" ] || [ ! -d "$SCRIPT_DIR/node_modules/leaflet" ] || [ ! -d "$SCRIPT_DIR/node_modules/xlsx" ]; then
  echo "[SETUP] Cài đặt / cập nhật frontend dependencies..."
  npm install --legacy-peer-deps --no-audit --no-fund
fi

if [ ! -d "$SCRIPT_DIR/websocket-server/node_modules" ] || [ ! -d "$SCRIPT_DIR/websocket-server/node_modules/multer" ]; then
  echo "[SETUP] Cài đặt / cập nhật websocket-server dependencies..."
  npm install --no-audit --no-fund --prefix "$SCRIPT_DIR/websocket-server"
fi

# Kiểm tra native addon sqlite3 (tránh lỗi GLIBC mismatch trên Ubuntu 22.04)
if ! node -e "require('$SCRIPT_DIR/websocket-server/node_modules/sqlite3')" >/dev/null 2>&1; then
  echo "[SETUP] Native sqlite3 không tương thích phiên bản GLIBC hiện tại -> đang rebuild từ mã nguồn..."
  if [ -f "$SCRIPT_DIR/websocket-server/node_modules/node-gyp/bin/node-gyp.js" ]; then
    (cd "$SCRIPT_DIR/websocket-server/node_modules/sqlite3" && node ../node-gyp/bin/node-gyp.js rebuild)
  else
    (cd "$SCRIPT_DIR/websocket-server" && npm rebuild sqlite3 --build-from-source)
  fi
fi

export DB_TYPE="${DB_TYPE:-sqlite}"
export BROWSER="${BROWSER:-none}"

run_both_services() {
  local ws_pid=""
  local react_pid=""

  stop_children() {
    [ -n "$react_pid" ] && kill -TERM "$react_pid" 2>/dev/null || true
    [ -n "$ws_pid" ] && kill -TERM "$ws_pid" 2>/dev/null || true
    wait 2>/dev/null || true
  }
  trap stop_children INT TERM

  (
    cd "$SCRIPT_DIR/websocket-server"
    exec node --watch server.js
  ) > >(sed -u 's/^/[ws] /') 2>&1 &
  ws_pid=$!

  (
    cd "$SCRIPT_DIR"
    exec node "$CRACO_BIN" start
  ) > >(sed -u 's/^/[react] /') 2>&1 &
  react_pid=$!

  wait -n "$ws_pid" "$react_pid" || true
  stop_children
}

echo "=============================================="
echo "  Starting MSMS Dashboard (Ubuntu)"
echo "  Node.js  : $(node -v)"
echo "  Database : $DB_TYPE"
echo "  Frontend : http://localhost:3000"
echo "  WebSocket: ws://localhost:9090/ws"
echo "=============================================="

if [ "$BG_MODE" -eq 1 ]; then
  setsid bash -c "
    set -euo pipefail
    export PATH=\"$PATH\"
    export DB_TYPE='$DB_TYPE'
    export BROWSER='$BROWSER'
    cd '$SCRIPT_DIR'
    (cd '$SCRIPT_DIR/websocket-server' && exec node --watch server.js) > >(sed -u 's/^/[ws] /') 2>&1 &
    ws_pid=\$!
    (cd '$SCRIPT_DIR' && exec node '$CRACO_BIN' start) > >(sed -u 's/^/[react] /') 2>&1 &
    react_pid=\$!
    trap 'kill -TERM \$react_pid \$ws_pid 2>/dev/null || true; wait 2>/dev/null || true' INT TERM
    wait -n \$ws_pid \$react_pid || true
    kill -TERM \$react_pid \$ws_pid 2>/dev/null || true
    wait 2>/dev/null || true
  " >"$LOG_FILE" 2>&1 < /dev/null &
  BG_PID=$!
  echo "$BG_PID" > "$PID_FILE"
  echo "Đã khởi chạy nền (PGID/PID: $BG_PID)."
  echo "Xem log : tail -f \"$LOG_FILE\""
  echo "Dừng web: ./stop.sh"
  exit 0
fi

echo "$$" > "$PID_FILE"
cleanup() {
  echo ""
  echo "Đang dừng MSMS Dashboard..."
  rm -f "$PID_FILE"
}
trap cleanup EXIT

run_both_services
