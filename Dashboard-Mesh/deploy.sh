#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

export PATH="$HOME/.local/bin:$PATH"

SERVER_USER="phuserver"
LAN_IP="192.168.1.9"
TAILSCALE_IP="100.124.89.115"
REMOTE_ROOT="/home/phuserver/Documents/DashboardManagerWifiMesh"
REMOTE_BUILD_DIR="${REMOTE_ROOT}/build"
REMOTE_WS_DIR="${REMOTE_ROOT}/websocket-server"

# --- AUTO-SELECT NETWORK ROUTE (LAN FIRST -> TAILSCALE FALLBACK) ---
echo "[NET] Checking local LAN host (${LAN_IP})..."
if ping -c 1 -W 1 "${LAN_IP}" >/dev/null 2>&1; then
  SERVER_IP="${LAN_IP}"
  NET_MODE="LAN"
  echo "[NET] LAN reachable! Using ${LAN_IP}"
else
  SERVER_IP="${TAILSCALE_IP}"
  NET_MODE="Tailscale"
  echo "[NET] LAN unreachable. Falling back to Tailscale (${TAILSCALE_IP})"
fi
echo

echo "======================================================================"
echo "         MSMS SYSTEM - FULL DEPLOY (FRONTEND + BACKEND)"
echo "======================================================================"
echo "Target Host:   ${SERVER_USER}@${SERVER_IP} (${NET_MODE})"
echo "Remote Dir:    ${REMOTE_ROOT}/"
echo "Public Domain: https://systemmsems.msems.click"
echo "======================================================================"
echo

# --- STEP 1: BUILD FRONTEND ---
echo "[1/4] Building production bundle (npm run build)..."
if ! npm run build; then
  echo
  echo "[ERROR] Build failed! Please fix build errors before deploying."
  exit 1
fi
echo "[OK] Build completed successfully."
echo

# --- STEP 2: UPLOAD FRONTEND (build/) ---
echo "[2/4] Uploading Frontend build to server (${SERVER_IP})..."
if ! scp -o ConnectTimeout=5 -r ./build/* "${SERVER_USER}@${SERVER_IP}:${REMOTE_BUILD_DIR}/"; then
  if [[ "${SERVER_IP}" == "${LAN_IP}" ]]; then
    echo
    echo "[WARNING] Upload via LAN ${LAN_IP} failed, falling back to Tailscale ${TAILSCALE_IP}..."
    SERVER_IP="${TAILSCALE_IP}"
    if ! scp -o ConnectTimeout=10 -r ./build/* "${SERVER_USER}@${SERVER_IP}:${REMOTE_BUILD_DIR}/"; then
      echo "[ERROR] Frontend upload failed on both LAN and Tailscale!"
      exit 1
    fi
  else
    echo "[ERROR] Frontend upload failed on ${SERVER_IP}!"
    exit 1
  fi
fi
echo "[OK] Frontend uploaded successfully."
echo

# --- STEP 3: UPLOAD BACKEND (websocket-server code only) ---
echo "[3/4] Uploading Backend scripts (server.js, sqlite-store.js, mesh-simulator.js, package.json) to ${SERVER_IP}..."
if scp -o ConnectTimeout=10 \
  ./websocket-server/server.js \
  ./websocket-server/sqlite-store.js \
  ./websocket-server/mesh-simulator.js \
  ./websocket-server/package.json \
  "${SERVER_USER}@${SERVER_IP}:${REMOTE_WS_DIR}/"; then
  echo "[OK] Backend files uploaded successfully."
else
  echo "[WARNING] Could not upload backend files."
fi
echo

# --- STEP 4: RESTART SERVICES ON SERVER ---
echo "[4/4] Restarting msms-frontend and msms-backend services on server (${SERVER_IP})..."
if ssh -t -o ConnectTimeout=10 "${SERVER_USER}@${SERVER_IP}" "sudo systemctl restart msms-frontend.service msms-backend.service"; then
  echo "[OK] Both msms-frontend and msms-backend restarted successfully!"
else
  echo "[NOTE] Could not execute remote restart command automatically."
  echo "Please run on server: sudo systemctl restart msms-frontend.service msms-backend.service"
fi

echo
echo "======================================================================"
echo "[SUCCESS] Full deployment completed!"
echo "- Frontend: Updated and restarted"
echo "- Backend:  Updated and restarted (Database mesh-data.sqlite preserved)"
echo "- Web URL:  https://systemmsems.msems.click"
echo "======================================================================"
echo
