# MSMS — Wi-Fi Mesh Sensor Monitoring System

## Product Overview
Web-based operations console (`DashboardManagerWifiMesh`) for monitoring and controlling an ESP32 Wi-Fi Mesh-Lite sensor network bridged via a local ESP32 `MeshGateWay` over WebSocket (`ws://systemmsems.local:9090/ws` or cloud WSS) and SQLite history backend.

## Users & Usage Scene
- **Primary users:** Embedded systems engineers, QA/lab technicians, and field operators deploying ESP32 Root, Child Nodes, and Gateway boards.
- **Primary tasks:**
  1. Monitor real-time fleet health (Gateway CPU/RAM/Battery/WS link, connected Mesh Nodes, RSSI, Mesh topology level, packet throughput).
  2. Inspect live multi-port sensor telemetry (Port 1–3) and high-rate streaming (up to 10,000 Hz `MSBIN v1` binary bursts).
  3. Diagnose faults (node offline, RSSI drop, MRS runtime error codes) and drill directly into Node Detail.
  4. Safely execute Gateway and Mesh-wide OTA firmware updates with partition/progress tracking and confirmation guardrails.
  5. Export historical CSV datasets and reference IDC hardware pinouts.

## Surface Mode
- **Mode:** `Operate` (technical operations console).
- **Language:** 100% English UI with standard engineering units (`dBm`, `Hz`, `KB/s`, `ms`, `V`, `%`).
- **Environment:** Dark-mode industrial console optimized for prolonged lab/control-room legibility.
