#!/usr/bin/env python3
"""
MSMS Mesh Triangle-Wave Stress Test (1 - 1000 Hz)
-------------------------------------------------
Default mode (--mode server):
  Acts as a standalone local WebSocket Server on port 9090 (/ws) AND advertises
  'systemmsems.local' over mDNS so MeshGateWay connects directly without needing
  to run Node.js websocket-server separately.

Optional client mode (--mode client):
  Connects as a WebSocket client to an already-running server (e.g. server.js).

Plots live triangle waveform + actual Hz + packet/sample loss (%) and raises
immediate visual (RED banner + red X markers) and console alerts on any loss.
"""

import argparse
import asyncio
import base64
import csv
import datetime
import json
import math
import socket
import struct
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Set, Tuple

import matplotlib
for _backend in ("QtAgg", "Qt5Agg", "TkAgg"):
    try:
        matplotlib.use(_backend, force=True)
        break
    except Exception:
        continue

import matplotlib.animation as animation
import matplotlib.pyplot as plt
from matplotlib.widgets import Button
import requests
import websockets
from zeroconf import ServiceInfo, Zeroconf

TRIANGLE_STEP = 1.0
MAX_FREQ_HZ = 10000
DEFAULT_SWEEP_STEPS = [1, 10, 50, 100, 500, 1000, 2000, 5000, 10000]

MSBIN_SYNC0 = 0xAA
MSBIN_SYNC1 = 0x55
MSBIN_HDR_LEN = 30
MSBIN_VERSION = 1


def crc16_ccitt(data: bytes) -> int:
    crc = 0xFFFF
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            if crc & 0x8000:
                crc = ((crc << 1) ^ 0x1021) & 0xFFFF
            else:
                crc = (crc << 1) & 0xFFFF
    return crc


def decode_msbin_frame(
    raw: bytes,
) -> Optional[Tuple[str, int, int, List[float], bool, str, str, float]]:
    if not isinstance(raw, (bytes, bytearray)) or len(raw) < 36:
        return None
    if raw[0] != MSBIN_SYNC0 or raw[1] != MSBIN_SYNC1:
        return None
    payload_len = struct.unpack_from("<H", raw, 2)[0]
    if payload_len + 6 != len(raw) or payload_len < MSBIN_HDR_LEN:
        return None
    rx_crc = struct.unpack_from("<H", raw, 4 + payload_len)[0]
    if crc16_ccitt(raw[: 4 + payload_len]) != rx_crc:
        print(f"\033[91m[ALERT] Dropped corrupt MSBIN v1 frame (CRC16 mismatch, len={len(raw)})\033[0m")
        return None

    ver, flags, _level, _port = struct.unpack_from("<BBBB", raw, 4)
    if ver != MSBIN_VERSION:
        return None
    mac_bytes = raw[8:14]
    mac = ":".join(f"{b:02X}" for b in mac_bytes)
    rate_hz, scale, peak, sample_count, seq, _t0_ms = struct.unpack_from(
        "<HHHHIQ", raw, 14
    )
    if MSBIN_HDR_LEN + sample_count * 2 != payload_len or sample_count == 0:
        return None
    scale_f = float(scale) if scale > 0 else 1.0
    vals = struct.unpack_from(f"<{sample_count}h", raw, 4 + MSBIN_HDR_LEN)
    samples = [v / scale_f for v in vals]
    stress = bool(flags & 0x01)
    wave_type = "sine" if (flags & 0x02) else "triangle"
    return mac, rate_hz, seq, samples, stress, "MSBIN-v1", wave_type, float(peak)


def detect_lan_ip(override_ip: Optional[str] = None) -> str:
    if override_ip:
        return override_ip
    for probe in (("8.8.8.8", 80), ("192.168.1.1", 80), ("10.0.0.1", 80)):
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.connect(probe)
            ip = s.getsockname()[0]
            s.close()
            if ip and not ip.startswith("127."):
                return ip
        except Exception:
            pass
    try:
        return socket.gethostbyname(socket.gethostname())
    except Exception:
        return "127.0.0.1"


@dataclass
class StepSummary:
    target_hz: int
    duration_s: float
    batches_rx: int
    batches_lost: int
    samples_rx: int
    glitches: int
    actual_hz: float
    loss_pct: float


@dataclass
class NodeTracker:
    mac: str
    target_hz: int = 0
    last_seq: Optional[int] = None
    last_sample: Optional[float] = None
    total_batches: int = 0
    lost_batches: int = 0
    total_samples: int = 0
    glitch_count: int = 0
    sample_index: int = 0
    last_batch_len: int = 1
    wire_format: str = "MSBIN-v1"
    wave_type: str = "triangle"
    last_sample_time: Optional[float] = None
    window_samples: deque = field(default_factory=lambda: deque(maxlen=150000))
    window_times: deque = field(default_factory=lambda: deque(maxlen=150000))
    glitch_points: deque = field(default_factory=lambda: deque(maxlen=400))
    rate_times: deque = field(default_factory=lambda: deque(maxlen=180))
    rate_actual: deque = field(default_factory=lambda: deque(maxlen=180))
    rate_target: deque = field(default_factory=lambda: deque(maxlen=180))
    loss_history: deque = field(default_factory=lambda: deque(maxlen=180))
    recent_timestamps: deque = field(default_factory=deque)
    last_alert_msg: str = ""
    last_alert_time: float = 0.0

    # Per-sweep-step counters
    step_batches: int = 0
    step_lost_batches: int = 0
    step_samples: int = 0
    step_glitches: int = 0

    def reset_for_new_freq(self, new_hz: int) -> None:
        self.target_hz = new_hz
        self.last_seq = None
        self.last_sample = None
        self.last_sample_time = None
        self.window_samples.clear()
        self.window_times.clear()
        self.glitch_points.clear()
        self.step_batches = 0
        self.step_lost_batches = 0
        self.step_samples = 0
        self.step_glitches = 0


def decode_burst_samples(pkt: dict) -> Optional[Tuple[str, int, int, List[float], bool]]:
    if not isinstance(pkt, dict) or pkt.get("type") != "burst":
        return None
    mac = pkt.get("mac") or pkt.get("M") or pkt.get("i")
    if not isinstance(mac, str) or not mac:
        return None

    fs = int(pkt.get("rateHz") or pkt.get("fs") or 0)
    seq = int(pkt.get("seq") or 0)
    stress = bool(pkt.get("stressTest") or pkt.get("st") or False)

    if isinstance(pkt.get("samples"), list) and pkt["samples"]:
        samples = [float(x) for x in pkt["samples"]]
        return mac, fs, seq, samples, stress

    scale = float(pkt.get("s") or pkt.get("scale") or 1.0)
    if scale <= 0:
        scale = 1.0

    b64 = pkt.get("b64")
    if isinstance(b64, str) and b64:
        raw = base64.b64decode(b64)
        count = len(raw) // 2
        if count == 0:
            return None
        vals = struct.unpack(f"<{count}h", raw[: count * 2])
        samples = [v / scale for v in vals]
        return mac, fs, seq, samples, stress

    arr = pkt.get("d")
    if isinstance(arr, list) and arr:
        samples = [float(x) / scale for x in arr]
        return mac, fs, seq, samples, stress

    return None


class StressTestController:
    def __init__(self, args: argparse.Namespace):
        self.args = args
        self.lock = threading.Lock()
        self.trackers: Dict[str, NodeTracker] = {}
        self.selected_mac: Optional[str] = args.mac.upper() if args.mac else None
        self.stop_event = threading.Event()
        self.start_time = time.monotonic()

        self.connected = False
        self.server_clients: Set[object] = set()
        self.ws_loop_ref: Optional[asyncio.AbstractEventLoop] = None
        self.zeroconf: Optional[Zeroconf] = None
        self.mdns_info: Optional[ServiceInfo] = None
        self.lan_ip = detect_lan_ip(args.bind_ip)

        self.normal_telemetry_seen = 0
        self.last_normal_mac = ""
        self.sweep_summaries: List[StepSummary] = []
        self.current_sweep_label = "Passive / OLED mode"
        self.csv_rows: List[Tuple[float, str, int, int, int, float]] = []
        self.ani = None

    def start_mdns(self) -> None:
        hostname = self.args.mdns_host.rstrip(".")
        if not hostname.endswith(".local"):
            fqdn = f"{hostname}.local."
        else:
            fqdn = f"{hostname}."
        try:
            self.zeroconf = Zeroconf()
            self.mdns_info = ServiceInfo(
                "_http._tcp.local.",
                f"System MSEMS Stress Test._http._tcp.local.",
                addresses=[socket.inet_aton(self.lan_ip)],
                port=self.args.port,
                properties={"service": "websocket", "path": "/ws"},
                server=fqdn,
            )
            self.zeroconf.register_service(self.mdns_info, allow_name_change=True)
            print(
                f"[mDNS] Advertising {fqdn[:-1]} -> {self.lan_ip}:{self.args.port} "
                f"(ws://{fqdn[:-1]}:{self.args.port}/ws)"
            )
        except Exception as exc:
            print(f"[mDNS] Warning: could not register mDNS ({type(exc).__name__}: {exc})")

    def stop_mdns(self) -> None:
        if self.zeroconf is not None:
            try:
                if self.mdns_info is not None:
                    self.zeroconf.unregister_service(self.mdns_info)
                self.zeroconf.close()
            except Exception:
                pass
            self.zeroconf = None
            self.mdns_info = None

    def build_set_mode_cmd(
        self, freq_hz: int, stress_test: bool, encoding: str = "binary"
    ) -> dict:
        wave = getattr(self.args, "wave", "triangle")
        if not stress_test:
            wave = "off"
        return {
            "type": "set_mode",
            "freq_hz": freq_hz,
            "stress_test": wave != "off",
            "wave": wave,
            "encoding": encoding,
            "target": self.selected_mac or "all",
        }

    def send_mode_command(
        self, freq_hz: int, stress_test: bool, encoding: str = "binary"
    ) -> bool:
        if freq_hz < 0 or freq_hz > MAX_FREQ_HZ:
            print(f"[ERROR] Refused freq_hz={freq_hz}: must be 0..{MAX_FREQ_HZ} Hz")
            return False

        cmd = self.build_set_mode_cmd(freq_hz, stress_test, encoding)

        if self.args.mode == "server":
            payload = json.dumps(cmd)
            loop = self.ws_loop_ref
            if loop is not None and self.server_clients:
                asyncio.run_coroutine_threadsafe(
                    self._broadcast_server_text(payload), loop
                )
                print(
                    f"[CMD] Sent set_mode to {len(self.server_clients)} Gateway(s): "
                    f"freq={freq_hz} Hz, stress_test={stress_test}, encoding={encoding}"
                )
                return True
            print(
                f"[CMD] Queued set_mode (waiting for MeshGateWay to connect): "
                f"freq={freq_hz} Hz, stress_test={stress_test}"
            )
            return False

        url = f"{self.args.api_url.rstrip('/')}/api/mesh/mode"
        try:
            resp = requests.post(
                url, json=cmd, timeout=3.0, proxies={"http": None, "https": None}
            )
            if resp.status_code == 200:
                print(
                    f"[CMD] Applied mode via {url}: freq={freq_hz} Hz, "
                    f"stress_test={stress_test}, encoding={encoding}"
                )
                return True
            print(f"[WARN] Mode API returned HTTP {resp.status_code}: {resp.text}")
        except Exception as exc:
            print(f"[WARN] Failed calling {url}: {exc}")
        return False

    async def _broadcast_server_text(self, text: str) -> None:
        dead = []
        for ws in list(self.server_clients):
            try:
                await ws.send(text)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.server_clients.discard(ws)

    def get_active_tracker(self) -> Optional[NodeTracker]:
        if self.selected_mac and self.selected_mac in self.trackers:
            return self.trackers[self.selected_mac]
        if self.trackers:
            first_mac = next(iter(self.trackers))
            return self.trackers[first_mac]
        return None

    def ingest_decoded_burst(
        self,
        mac: str,
        fs: int,
        seq: int,
        samples: List[float],
        stress: bool,
        wire_fmt: str = "JSON/B64",
        wave_type: str = "triangle",
        peak: float = 0.0,
    ) -> None:
        mac_up = mac.upper()
        if self.selected_mac and mac_up != self.selected_mac:
            return

        now = time.monotonic()
        elapsed = now - self.start_time

        with self.lock:
            tr = self.trackers.get(mac_up)
            if tr is None:
                win_cap = max(150000, int(self.args.time_window * MAX_FREQ_HZ) + 10000)
                tr = NodeTracker(
                    mac=mac_up,
                    target_hz=fs,
                    wire_format=wire_fmt,
                    wave_type=wave_type,
                    window_samples=deque(maxlen=win_cap),
                    window_times=deque(maxlen=win_cap),
                )
                self.trackers[mac_up] = tr
                print(
                    f"[INFO] Tracking Mesh Node MAC={mac_up} "
                    f"(initial fs={fs} Hz, wave={wave_type}, fmt={wire_fmt})"
                )

            tr.wire_format = wire_fmt
            tr.last_batch_len = len(samples)

            if (fs > 0 and tr.target_hz != fs) or (tr.wave_type != wave_type):
                print(
                    f"[INFO] Node {mac_up} switched config: "
                    f"{tr.target_hz} Hz ({tr.wave_type}) -> {fs} Hz ({wave_type}) "
                    f"(resetting continuity)"
                )
                tr.wave_type = wave_type
                tr.reset_for_new_freq(fs)
            elif tr.last_seq is not None and seq == 1 and tr.last_seq > 1:
                tr.last_seq = None
                tr.last_sample = None

            # Layer 1: Batch sequence gap detection
            if tr.last_seq is not None and seq > tr.last_seq + 1:
                seq_gap = seq - tr.last_seq - 1
                tr.lost_batches += seq_gap
                tr.step_lost_batches += seq_gap
                msg = (
                    f"PACKET LOSS [{mac_up}] @ {fs}Hz: skipped {seq_gap} batch(es) "
                    f"(seq {tr.last_seq} -> {seq})"
                )
                tr.last_alert_msg = msg
                tr.last_alert_time = now
                print(f"\033[91m[ALERT] {msg}\033[0m")
            tr.last_seq = seq

            tr.total_batches += 1
            tr.step_batches += 1
            tr.total_samples += len(samples)
            tr.step_samples += len(samples)

            # Layer 2: Fixed 1000-sample cycle continuity check
            #  - Triangle (0..500..0): exact |d| == 1
            #  - Sine (0..1000, 1000 samples/cycle): max |d| = ceil(pi*1000/1000) = 4 -> bound 8
            sine_max_step = 8.0

            dt_s = 1.0 / max(1, fs)
            if (
                tr.last_sample_time is None
                or abs((tr.last_sample_time + len(samples) * dt_s) - elapsed) > 0.25
            ):
                t0 = elapsed - (len(samples) - 1) * dt_s
            else:
                t0 = tr.last_sample_time + dt_s

            batch_glitches = 0
            for idx, val in enumerate(samples):
                t_s = t0 + idx * dt_s
                if stress and tr.last_sample is not None:
                    diff = abs(val - tr.last_sample)
                    is_glitch = (
                        (diff > sine_max_step)
                        if wave_type == "sine"
                        else (abs(diff - TRIANGLE_STEP) > 0.25)
                    )
                    if is_glitch:
                        batch_glitches += 1
                        tr.glitch_count += 1
                        tr.step_glitches += 1
                        tr.glitch_points.append((t_s, val))
                tr.last_sample = val
                tr.last_sample_time = t_s
                tr.window_times.append(t_s)
                tr.window_samples.append(val)
                if self.args.save_csv:
                    self.csv_rows.append((t_s, mac_up, fs, seq, tr.sample_index, val))
                tr.sample_index += 1

            if batch_glitches > 0:
                msg = (
                    f"WAVEFORM GLITCH [{mac_up}] @ {fs}Hz: "
                    f"{batch_glitches} discontinuity(s) in seq={seq}"
                )
                tr.last_alert_msg = msg
                tr.last_alert_time = now
                print(f"\033[91m[ALERT] {msg}\033[0m")

            # Rolling 2-second actual Hz estimate
            tr.recent_timestamps.append((now, len(samples)))
            cutoff = now - 2.0
            while tr.recent_timestamps and tr.recent_timestamps[0][0] < cutoff:
                tr.recent_timestamps.popleft()
            if len(tr.recent_timestamps) >= 2:
                dt = tr.recent_timestamps[-1][0] - tr.recent_timestamps[0][0]
                if dt > 0.15:
                    # Exclude oldest sample batch since dt spans ts[0] -> ts[-1]
                    total_win = sum(cnt for _, cnt in list(tr.recent_timestamps)[1:])
                    actual_hz = total_win / dt
                else:
                    actual_hz = float(fs)
            else:
                actual_hz = float(len(samples))

            expected_batches = tr.total_batches + tr.lost_batches
            loss_pct = (
                (tr.lost_batches / expected_batches) * 100.0
                if expected_batches > 0
                else 0.0
            )
            tr.rate_times.append(elapsed)
            tr.rate_actual.append(actual_hz)
            tr.rate_target.append(float(tr.target_hz))
            tr.loss_history.append(loss_pct)

    def ingest_binary_frame(self, raw: bytes) -> None:
        decoded = decode_msbin_frame(raw)
        if not decoded:
            return
        mac, fs, seq, samples, stress, wire_fmt, wave_type, peak = decoded
        self.ingest_decoded_burst(
            mac, fs, seq, samples, stress, wire_fmt, wave_type, peak
        )

    def ingest_packet(self, pkt: dict) -> None:
        if not isinstance(pkt, dict):
            return

        # Track normal 1Hz/10Hz telemetry packets for user visibility
        if "v" in pkt and "p" in pkt and pkt.get("type") != "burst":
            mac = pkt.get("M") or pkt.get("i") or ""
            with self.lock:
                self.normal_telemetry_seen += 1
                self.last_normal_mac = str(mac)
            if self.normal_telemetry_seen % 5 == 1:
                print(
                    f"[INFO] Received normal telemetry from {mac} "
                    f"(seq={pkt.get('seq')}) — chon Test -> Triangle/Sine tren OLED hoac chay --freq / --sweep"
                )
            return

        decoded = decode_burst_samples(pkt)
        if not decoded:
            return
        mac, fs, seq, samples, stress = decoded
        fmt = "B64" if pkt.get("b64") else "JSON"
        wave_type = "sine" if (pkt.get("wt") == 2 or pkt.get("waveType") == "sine") else "triangle"
        peak = float(pkt.get("pk") or pkt.get("peak") or 0.0)
        self.ingest_decoded_burst(
            mac, fs, seq, samples, stress, fmt, wave_type, peak
        )

    async def handle_gateway_client(self, ws) -> None:
        peer = getattr(ws, "remote_address", ("?", 0))
        self.server_clients.add(ws)
        self.connected = True
        print(f"[WS-SERVER] MeshGateWay connected from {peer[0]}:{peer[1]} (total={len(self.server_clients)})")

        # Send welcome + optional fixed frequency command immediately on connect
        try:
            await ws.send(json.dumps({"type": "welcome", "t": int(time.time() * 1000)}))
            if self.args.freq is not None and not self.args.sweep:
                cmd = self.build_set_mode_cmd(
                    self.args.freq, self.args.stress_on, self.args.encoding
                )
                await ws.send(json.dumps(cmd))
                print(f"[CMD] Auto-sent set_mode to newly connected Gateway: {cmd}")
        except Exception:
            pass

        try:
            async for raw in ws:
                if isinstance(raw, (bytes, bytearray)):
                    self.ingest_binary_frame(raw)
                    continue
                try:
                    pkt = json.loads(raw)
                except json.JSONDecodeError:
                    continue

                t = pkt.get("type") if isinstance(pkt, dict) else None
                if t in ("request_time_sync", "get_time", "time_sync"):
                    now_dt = datetime.datetime.now()
                    await ws.send(
                        json.dumps(
                            {
                                "type": "sync_time",
                                "timestamp": int(now_dt.timestamp()),
                                "year": now_dt.year,
                                "month": now_dt.month,
                                "day": now_dt.day,
                                "hour": now_dt.hour,
                                "min": now_dt.minute,
                                "sec": now_dt.second,
                                "time": now_dt.strftime("%Y-%m-%d %H:%M:%S"),
                            }
                        )
                    )
                elif t == "register":
                    print(f"[WS-SERVER] Client registered: {pkt}")
                elif t == "gateway_status":
                    pass
                else:
                    self.ingest_packet(pkt)
        except Exception as exc:
            print(f"[WS-SERVER] Gateway {peer[0]} disconnected ({exc})")
        finally:
            self.server_clients.discard(ws)
            self.connected = len(self.server_clients) > 0
            print(f"[WS-SERVER] Gateway closed (remaining={len(self.server_clients)})")

    async def ws_server_loop(self) -> None:
        self.ws_loop_ref = asyncio.get_running_loop()
        self.start_mdns()
        print(
            f"[WS-SERVER] Listening on ws://0.0.0.0:{self.args.port}/ws "
            f"(LAN: ws://{self.lan_ip}:{self.args.port}/ws)"
        )
        try:
            async with websockets.serve(
                self.handle_gateway_client,
                "0.0.0.0",
                self.args.port,
                ping_interval=20,
                ping_timeout=20,
            ):
                while not self.stop_event.is_set():
                    await asyncio.sleep(0.25)
        except OSError as exc:
            print(
                f"\033[91m[ERROR] Cannot bind port {self.args.port} ({exc}). "
                f"Is Node.js server.js already running? If yes, run with --mode client!\033[0m"
            )
        finally:
            self.stop_mdns()

    async def ws_client_loop(self) -> None:
        self.ws_loop_ref = asyncio.get_running_loop()
        while not self.stop_event.is_set():
            try:
                print(f"[WS-CLIENT] Connecting to {self.args.ws_url} ...")
                async with websockets.connect(
                    self.args.ws_url, ping_interval=20, ping_timeout=20, proxy=None
                ) as ws:
                    self.connected = True
                    print(f"[WS-CLIENT] Connected to {self.args.ws_url}")
                    while not self.stop_event.is_set():
                        try:
                            raw = await asyncio.wait_for(ws.recv(), timeout=0.5)
                        except asyncio.TimeoutError:
                            continue
                        if isinstance(raw, (bytes, bytearray)):
                            self.ingest_binary_frame(raw)
                            continue
                        try:
                            pkt = json.loads(raw)
                        except json.JSONDecodeError:
                            continue
                        self.ingest_packet(pkt)
            except Exception as exc:
                self.connected = False
                if not self.stop_event.is_set():
                    print(f"[WS-CLIENT] Disconnected ({exc}), retrying in 2s...")
                    await asyncio.sleep(2.0)

    def sweep_worker(self) -> None:
        steps = self.args.sweep_steps
        duration = self.args.step_duration
        # Wait until at least one Gateway connects
        while not self.connected and not self.stop_event.is_set():
            self.current_sweep_label = "Waiting for MeshGateWay to connect..."
            time.sleep(0.5)
        time.sleep(1.0)

        for idx, freq in enumerate(steps, start=1):
            if self.stop_event.is_set():
                break
            self.current_sweep_label = (
                f"AUTO SWEEP [{idx}/{len(steps)}]: {freq} Hz ({duration:.0f}s)"
            )
            print(f"\n=== {self.current_sweep_label} ===")
            with self.lock:
                for tr in self.trackers.values():
                    tr.reset_for_new_freq(freq)
            self.send_mode_command(freq, stress_test=True, encoding=self.args.encoding)

            step_start = time.monotonic()
            while (time.monotonic() - step_start) < duration and not self.stop_event.is_set():
                time.sleep(0.2)

            actual_dur = max(0.1, time.monotonic() - step_start)
            with self.lock:
                tr = self.get_active_tracker()
                if tr is not None:
                    exp_b = tr.step_batches + tr.step_lost_batches
                    loss_pct = (tr.step_lost_batches / exp_b * 100.0) if exp_b > 0 else 100.0
                    actual_hz = tr.step_samples / actual_dur
                    summary = StepSummary(
                        target_hz=freq,
                        duration_s=actual_dur,
                        batches_rx=tr.step_batches,
                        batches_lost=tr.step_lost_batches,
                        samples_rx=tr.step_samples,
                        glitches=tr.step_glitches,
                        actual_hz=actual_hz,
                        loss_pct=loss_pct,
                    )
                    self.sweep_summaries.append(summary)
                    status = (
                        "PASS"
                        if (summary.batches_lost == 0 and summary.glitches == 0 and summary.samples_rx > 0)
                        else "WARN"
                    )
                    print(
                        f"[{status}] {freq:4d} Hz | actual={actual_hz:7.1f} Hz | "
                        f"batches={summary.batches_rx:4d} lost={summary.batches_lost:3d} ({loss_pct:5.2f}%) | "
                        f"glitches={summary.glitches}"
                    )

        self.current_sweep_label = "AUTO SWEEP COMPLETE"
        self.print_sweep_report()
        if self.args.restore_1hz:
            self.send_mode_command(1, stress_test=False, encoding=self.args.encoding)

    def print_sweep_report(self) -> None:
        if not self.sweep_summaries:
            return
        print("\n================ STRESS TEST SWEEP SUMMARY ================")
        print(
            f"{'Target Hz':>10} | {'Actual Hz':>10} | {'Samples':>8} | "
            f"{'Lost Pkt':>8} | {'Loss %':>7} | {'Glitches':>8} | Result"
        )
        print("-" * 74)
        for s in self.sweep_summaries:
            res = (
                "PASS"
                if (s.batches_lost == 0 and s.glitches == 0 and s.samples_rx > 0)
                else "FAIL/LOSS"
            )
            print(
                f"{s.target_hz:10d} | {s.actual_hz:10.1f} | {s.samples_rx:8d} | "
                f"{s.batches_lost:8d} | {s.loss_pct:6.2f}% | {s.glitches:8d} | {res}"
            )
        print("===========================================================\n")

    def export_artifacts(self, fig: plt.Figure) -> None:
        if self.args.save_png:
            fig.savefig(self.args.save_png, dpi=150, bbox_inches="tight")
            print(f"[EXPORT] Saved chart to {self.args.save_png}")
        if self.args.save_csv and self.csv_rows:
            with open(self.args.save_csv, "w", newline="", encoding="utf-8") as f:
                writer = csv.writer(f)
                writer.writerow(["elapsed_s", "mac", "target_hz", "seq", "sample_idx", "value"])
                writer.writerows(self.csv_rows)
            print(f"[EXPORT] Saved {len(self.csv_rows)} samples to {self.args.save_csv}")

    def run(self) -> None:
        net_coro = self.ws_server_loop if self.args.mode == "server" else self.ws_client_loop
        ws_thread = threading.Thread(
            target=lambda: asyncio.run(net_coro()), daemon=True
        )
        ws_thread.start()

        if self.args.sweep:
            threading.Thread(target=self.sweep_worker, daemon=True).start()
        elif self.args.freq is not None:
            self.current_sweep_label = f"Fixed frequency: {self.args.freq} Hz"
            if self.args.mode == "client":
                threading.Thread(
                    target=lambda: (
                        time.sleep(1.0),
                        self.send_mode_command(
                            self.args.freq,
                            stress_test=self.args.stress_on,
                            encoding=self.args.encoding,
                        ),
                    ),
                    daemon=True,
                ).start()

        fig, (ax_wave, ax_rate) = plt.subplots(2, 1, figsize=(12, 7.8))
        plt.subplots_adjust(top=0.90, hspace=0.32)
        mode_title = (
            f"SERVER ws://{self.args.mdns_host}.local:{self.args.port}/ws"
            if self.args.mode == "server"
            else f"CLIENT {self.args.ws_url}"
        )
        fig.canvas.manager.set_window_title(f"MSMS Stress Test (1-10000 Hz) [{mode_title}]")
        ax_loss = ax_rate.twinx()

        timebase_presets = [1.2, 12.0, 60.0]
        cur_win = [float(self.args.time_window)]

        def set_timebase(new_win: float) -> None:
            cur_win[0] = new_win
            ax_wave.set_xlabel(
                f"Time (s) — TIME/DIV Window: {cur_win[0]:.1f}s (press 't' or click button to switch)"
            )
            fig.canvas.draw_idle()

        def on_key(event) -> None:
            if event.key == "t":
                try:
                    idx = timebase_presets.index(cur_win[0])
                    nxt = timebase_presets[(idx + 1) % len(timebase_presets)]
                except ValueError:
                    nxt = timebase_presets[0]
                set_timebase(nxt)

        fig.canvas.mpl_connect("key_press_event", on_key)

        # Clickable TIME/DIV oscilloscope scale buttons at top-right of window
        ax_btn_1 = fig.add_axes([0.66, 0.925, 0.08, 0.045])
        ax_btn_2 = fig.add_axes([0.75, 0.925, 0.08, 0.045])
        ax_btn_3 = fig.add_axes([0.84, 0.925, 0.08, 0.045])
        btn_1 = Button(ax_btn_1, "1.2s")
        btn_2 = Button(ax_btn_2, "12s")
        btn_3 = Button(ax_btn_3, "60s")
        btn_1.on_clicked(lambda _e: set_timebase(1.2))
        btn_2.on_clicked(lambda _e: set_timebase(12.0))
        btn_3.on_clicked(lambda _e: set_timebase(60.0))
        self._tb_buttons = (btn_1, btn_2, btn_3)

        (line_wave,) = ax_wave.plot([], [], lw=1.4, color="#1f77b4", label="Waveform")
        (scat_glitch,) = ax_wave.plot(
            [], [], "rx", markersize=8, markeredgewidth=2.0, label="Loss / Glitch"
        )
        ax_wave.set_ylabel("Amplitude")
        ax_wave.set_xlabel(
            f"Time (s) — TIME/DIV Window: {cur_win[0]:.1f}s (press 't' or click button to switch)"
        )
        ax_wave.set_ylim(-5, 600)
        ax_wave.grid(True, alpha=0.3)
        ax_wave.legend(loc="upper right")

        banner = ax_wave.text(
            0.01,
            0.96,
            "Starting WebSocket Stress Test...",
            transform=ax_wave.transAxes,
            fontsize=10,
            fontweight="bold",
            va="top",
            bbox=dict(boxstyle="round,pad=0.35", facecolor="#e8f4fd", edgecolor="#1f77b4"),
        )

        (line_actual_hz,) = ax_rate.plot([], [], lw=1.6, color="#2ca02c", label="Actual Hz")
        (line_target_hz,) = ax_rate.plot(
            [], [], "--", lw=1.2, color="#7f7f7f", label="Target Hz"
        )
        (line_loss_pct,) = ax_loss.plot([], [], lw=1.4, color="#d62728", label="Loss (%)")

        ax_rate.set_ylabel("Sample Rate (Hz)", color="#2ca02c")
        ax_rate.set_xlabel("Elapsed Time (s)")
        ax_rate.grid(True, alpha=0.3)
        ax_loss.set_ylabel("Packet Loss (%)", color="#d62728")
        ax_loss.set_ylim(-0.5, 25)

        lines = [line_actual_hz, line_target_hz, line_loss_pct]
        ax_rate.legend(lines, [l.get_label() for l in lines], loc="upper left")

        def update_plot(_frame):
            with self.lock:
                tr = self.get_active_tracker()
                norm_cnt = self.normal_telemetry_seen
                norm_mac = self.last_normal_mac
                if tr is None:
                    if self.args.mode == "server":
                        gw_txt = (
                            f"MeshGateWay CONNECTED ({len(self.server_clients)})"
                            if self.connected
                            else f"Listening ws://{self.args.mdns_host}.local:{self.args.port}/ws ({self.lan_ip}) - waiting for MeshGateWay..."
                        )
                    else:
                        gw_txt = f"WS Client: {'CONNECTED' if self.connected else 'CONNECTING...'} ({self.args.ws_url})"
                    extra = (
                        f"Receiving normal telemetry from {norm_mac} ({norm_cnt} pkts) — bật Stress: ON trên OLED hoặc chạy --freq / --sweep!"
                        if norm_cnt > 0
                        else "Waiting for triangle burst packets (bật Stress: ON trên OLED hoặc chạy --freq / --sweep)..."
                    )
                    banner.set_text(f"{gw_txt} | {self.current_sweep_label}\n{extra}")
                    return line_wave, scat_glitch, line_actual_hz, line_target_hz, line_loss_pct, banner

                xs = list(tr.window_times)
                ys = list(tr.window_samples)
                glitches = list(tr.glitch_points)
                rt = list(tr.rate_times)
                ra = list(tr.rate_actual)
                rtgt = list(tr.rate_target)
                lp = list(tr.loss_history)

                total_b = tr.total_batches
                lost_b = tr.lost_batches
                gl_cnt = tr.glitch_count
                target_hz = tr.target_hz
                batch_len = tr.last_batch_len
                wire_fmt = tr.wire_format
                wave_type = tr.wave_type
                mac = tr.mac
                last_alert = tr.last_alert_msg
                alert_recent = (time.monotonic() - tr.last_alert_time) < 5.0

            if xs:
                win_s = cur_win[0]
                t_end = xs[-1]
                t_start = t_end - win_s
                # Slice exact fixed time window [t_start, t_end]
                lo = 0
                hi = len(xs)
                while lo < hi:
                    mid = (lo + hi) // 2
                    if xs[mid] < t_start:
                        lo = mid + 1
                    else:
                        hi = mid
                start_idx = max(0, lo - 1)
                vx = xs[start_idx:]
                vy = ys[start_idx:]
                # Keep plotted vertex count <= 2400 (~200 pts/wave across 12 waves) for smooth 10kHz rendering
                plot_step = max(1, len(vx) // 2400)
                line_wave.set_data(vx[::plot_step], vy[::plot_step])
                ax_wave.set_xlim(t_start, t_end)
                y_max = max(max(vy[::plot_step], default=10.0), 4.0)
                y_min = min(min(vy[::plot_step], default=0.0), 0.0)
                pad = max(1.0, (y_max - y_min) * 0.15)
                ax_wave.set_ylim(y_min - pad, y_max + pad * 2.0)
                gx = [p[0] for p in glitches if p[0] >= t_start]
                gy = [p[1] for p in glitches if p[0] >= t_start]
                scat_glitch.set_data(gx, gy)

            if rt:
                line_actual_hz.set_data(rt, ra)
                line_target_hz.set_data(rt, rtgt)
                line_loss_pct.set_data(rt, lp)
                ax_rate.set_xlim(max(0.0, rt[-1] - 60.0), max(10.0, rt[-1] + 1.0))
                max_hz = max(max(ra, default=10.0), max(rtgt, default=10.0), 10.0)
                ax_rate.set_ylim(0, max_hz * 1.2)
                max_loss = max(lp, default=0.0)
                ax_loss.set_ylim(-0.5, max(10.0, max_loss * 1.25))

            exp_b = total_b + lost_b
            loss_pct = (lost_b / exp_b * 100.0) if exp_b > 0 else 0.0
            cur_hz = ra[-1] if ra else 0.0
            wave_tag = "SINE" if wave_type == "sine" else "TRI"
            mode_tag = (
                f"{wave_tag} DIRECT/{wire_fmt}"
                if target_hz <= 10
                else f"{wave_tag} {wire_fmt} x{batch_len}"
            )

            if lost_b > 0 or gl_cnt > 0:
                status_text = (
                    f"WARNING: PACKET/SAMPLE LOSS DETECTED! | Node {mac} | {self.current_sweep_label}\n"
                    f"Target: {target_hz} Hz ({mode_tag}) | Actual: {cur_hz:.1f} Hz | "
                    f"Lost Batches: {lost_b} ({loss_pct:.2f}%) | Glitches: {gl_cnt}"
                )
                if alert_recent and last_alert:
                    status_text += f"\nLatest: {last_alert}"
                banner.set_text(status_text)
                banner.set_bbox(
                    dict(boxstyle="round,pad=0.35", facecolor="#ffd6d6", edgecolor="#d62728")
                )
            else:
                banner.set_text(
                    f"OK (0 LOSS) | Node {mac} | {self.current_sweep_label}\n"
                    f"Target: {target_hz} Hz ({mode_tag}) | Actual: {cur_hz:.1f} Hz | "
                    f"Batches: {total_b} | Glitches: 0"
                )
                banner.set_bbox(
                    dict(boxstyle="round,pad=0.35", facecolor="#d8f5d8", edgecolor="#2ca02c")
                )

            return line_wave, scat_glitch, line_actual_hz, line_target_hz, line_loss_pct, banner

        self.ani = animation.FuncAnimation(
            fig, update_plot, interval=150, blit=False, cache_frame_data=False
        )
        try:
            plt.show()
        finally:
            self.stop_event.set()
            self.stop_mdns()
            self.export_artifacts(fig)
            self.print_sweep_report()


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="MSMS Mesh Triangle-Wave Stress Test (1 - 10000 Hz, MSBIN v1 Binary) — Standalone WS Server + mDNS"
    )
    parser.add_argument(
        "--mode",
        choices=["server", "client"],
        default="server",
        help="server (default): host ws://systemmsems.local:9090/ws directly; client: connect to existing server.js",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=9090,
        help="WebSocket server port in --mode server (default: 9090)",
    )
    parser.add_argument(
        "--mdns-host",
        default="systemmsems",
        help="mDNS hostname without .local in --mode server (default: systemmsems -> systemmsems.local)",
    )
    parser.add_argument(
        "--bind-ip",
        default=None,
        help="Optional LAN IPv4 address to advertise via mDNS (auto-detected if omitted)",
    )
    parser.add_argument(
        "--ws-url",
        default="ws://systemmsems.local:9090/ws",
        help="WebSocket server URL in --mode client (default: ws://systemmsems.local:9090/ws)",
    )
    parser.add_argument(
        "--api-url",
        default="http://systemmsems.local:9090",
        help="HTTP API base URL in --mode client (default: http://systemmsems.local:9090)",
    )
    parser.add_argument(
        "--mac",
        default=None,
        help="Optional target Node MAC (e.g. 30:76:F5:A7:07:38). Default: all/first node",
    )
    parser.add_argument(
        "--freq",
        type=int,
        default=None,
        help="Set a fixed send frequency (0..10000 Hz) automatically",
    )
    parser.add_argument(
        "--stress-on",
        action="store_true",
        default=True,
        help="Enable waveform stress source when --freq is used (default: true)",
    )
    parser.add_argument(
        "--wave",
        choices=["triangle", "sine", "off"],
        default="triangle",
        help="Stress test waveform when --freq / --sweep is used (default: triangle)",
    )
    parser.add_argument(
        "--encoding",
        choices=["binary", "base64", "json"],
        default="binary",
        help="Batch wire encoding when freq > 10 Hz (default: binary MSBIN v1)",
    )
    parser.add_argument(
        "--sweep",
        action="store_true",
        help="Auto-sweep frequencies from 1 Hz to 10000 Hz and print PASS/FAIL summary",
    )
    parser.add_argument(
        "--sweep-steps",
        default=",".join(str(x) for x in DEFAULT_SWEEP_STEPS),
        help="Comma-separated sweep frequencies (default: 1,10,50,100,500,1000,2000,5000,10000)",
    )
    parser.add_argument(
        "--step-duration",
        type=float,
        default=10.0,
        help="Duration in seconds for each sweep frequency step (default: 10s)",
    )
    parser.add_argument(
        "--restore-1hz",
        action="store_true",
        help="Automatically restore Node back to 1 Hz (stress_test=false) after sweep completes",
    )
    parser.add_argument(
        "--time-window",
        type=float,
        default=1.2,
        help="Initial oscilloscope TIME/DIV window in seconds (default: 1.2s; switch live between 1.2s / 12s / 60s)",
    )
    parser.add_argument(
        "--save-png",
        default=None,
        help="Save final plot PNG on exit (e.g. report.png)",
    )
    parser.add_argument(
        "--save-csv",
        default=None,
        help="Save all received samples to CSV on exit (e.g. samples.csv)",
    )
    args = parser.parse_args()

    if args.freq is not None and (args.freq < 0 or args.freq > MAX_FREQ_HZ):
        parser.error(f"--freq must be between 0 and {MAX_FREQ_HZ} Hz")

    parsed_steps: List[int] = []
    for token in args.sweep_steps.split(","):
        token = token.strip()
        if not token:
            continue
        val = int(token)
        if val < 1 or val > MAX_FREQ_HZ:
            parser.error(f"Invalid sweep step {val}: must be 1..{MAX_FREQ_HZ} Hz")
        parsed_steps.append(val)
    args.sweep_steps = parsed_steps or DEFAULT_SWEEP_STEPS
    return args


if __name__ == "__main__":
    controller = StressTestController(parse_args())
    controller.run()
