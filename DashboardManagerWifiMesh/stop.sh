#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

PID_FILE="$SCRIPT_DIR/.msms-dev.pid"
STOPPED=0

stop_pid_or_pgid() {
  local target_pid="$1"
  if [ -z "$target_pid" ]; then
    return
  fi
  if kill -0 -- "-$target_pid" 2>/dev/null; then
    kill -TERM -- "-$target_pid" 2>/dev/null || true
    STOPPED=1
  elif kill -0 "$target_pid" 2>/dev/null; then
    kill -TERM "$target_pid" 2>/dev/null || true
    STOPPED=1
  fi
}

if [ -f "$PID_FILE" ]; then
  MSMS_DEV_PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$MSMS_DEV_PID" ]; then
    echo "Đang dừng tiến trình MSMS Dashboard (PID/PGID: $MSMS_DEV_PID)..."
    stop_pid_or_pgid "$MSMS_DEV_PID"
    sleep 1
    if kill -0 -- "-$MSMS_DEV_PID" 2>/dev/null; then
      kill -KILL -- "-$MSMS_DEV_PID" 2>/dev/null || true
    elif kill -0 "$MSMS_DEV_PID" 2>/dev/null; then
      kill -KILL "$MSMS_DEV_PID" 2>/dev/null || true
    fi
  fi
  rm -f "$PID_FILE"
fi

# Dọn các tiến trình lắng nghe (LISTEN) còn sót trên cổng 3000 và 9090
for PORT in 3000 9090; do
  PIDS="$(lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true)"
  if [ -n "$PIDS" ]; then
    for P in $PIDS; do
      echo "Đang dừng tiến trình còn chiếm cổng $PORT (PID: $P)..."
      kill -TERM "$P" 2>/dev/null || true
      STOPPED=1
    done
    sleep 1
    for P in $PIDS; do
      if kill -0 "$P" 2>/dev/null; then
        kill -KILL "$P" 2>/dev/null || true
      fi
    done
  fi
done

if [ "$STOPPED" -eq 1 ]; then
  echo "MSMS Dashboard đã dừng."
else
  echo "MSMS Dashboard hiện không chạy."
fi
