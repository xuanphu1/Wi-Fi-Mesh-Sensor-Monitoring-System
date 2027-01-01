import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import {
  getHttpUrl,
  getWebSocketUrl,
  WS_CONFIG_CHANGED_EVENT,
  WS_URL_STORAGE_KEY,
} from "utils/wsConfig";
import {
  applyDynamicSensorCatalog,
  parseMeshUdpSensorPayload,
  parseMeshUdpSensorString,
} from "utils/meshUdpJsonSchema";

const MeshRealtimeContext = createContext(null);

const UNIFIED_STALE_MS = 8_000;
const STALE_MS_NODES = UNIFIED_STALE_MS;
const DEVICE_STALE_MS = UNIFIED_STALE_MS;
const NODE_STALE_MS = UNIFIED_STALE_MS;

const THROUGHPUT_WINDOW_SECONDS = 60;
const GATEWAY_SERIES_LIMIT = 50;
const GATEWAY_LOG_LIMIT = 50;
const MAX_DEBUG_LOGS = 120;
const DEFAULT_RTC_ISO = "1970-01-01T00:00:00";

function parseDeviceRtcMs(isoText) {
  if (typeof isoText !== "string") return null;
  const iso = isoText.trim();
  if (!iso || iso === DEFAULT_RTC_ISO || iso.startsWith("1970") || iso.startsWith("2000")) return null;
  const parsedDirect = new Date(iso);
  const time = Number.isFinite(parsedDirect.getTime())
    ? parsedDirect.getTime()
    : new Date(iso.endsWith("Z") ? iso : `${iso}Z`).getTime();

  // Any RTC timestamp before 2020-01-01 is un-synchronized RTC
  if (!Number.isFinite(time) || time < 1577836800000) return null;
  return time;
}

function decodeHexUtf8(hex) {
  if (typeof hex !== "string") return "";
  const clean = hex.trim().replace(/\s+/g, "");
  if (!clean || clean.length % 2 !== 0 || /[^0-9a-f]/i.test(clean)) return "";
  try {
    const out = new Uint8Array(clean.length / 2);
    for (let i = 0; i < clean.length; i += 2) {
      out[i / 2] = parseInt(clean.slice(i, i + 2), 16);
    }
    return new TextDecoder("utf-8").decode(out);
  } catch {
    return "";
  }
}

function extractDeviceInfo(msg, current, fallbackStaIp) {
  if (!msg || typeof msg !== "object") return current;
  const out = { ...current };
  const read = (k) => (msg[k] != null ? String(msg[k]) : "");
  const pick = (...keys) => {
    for (const k of keys) {
      const v = read(k).trim();
      if (v) return v;
    }
    return "";
  };

  const nextSsid = pick("ssid", "wifiSsid", "wifi_ssid") || out.ssid;
  const nextGwIp = pick("gatewayIp", "routerIp", "ip_gateway", "gateway", "sta_gateway") || out.gatewayIp;
  const nextStaIp = pick("ip", "staIp", "wifiIp", "ip_sta", "sta_ipv4") || fallbackStaIp || out.staIp;
  const nextMac = pick("mac", "staMac", "wifiMac", "mac_sta") || out.mac;

  out.ssid = nextSsid;
  out.gatewayIp = nextGwIp;
  out.staIp = nextStaIp;
  out.mac = nextMac;

  if (msg.serverNet && typeof msg.serverNet === "object") {
    const sn = msg.serverNet;
    if (!out.ssid && sn.adapter) out.ssid = String(sn.adapter);
    if (!out.staIp && sn.ip) out.staIp = String(sn.ip);
    if (!out.mac && sn.mac) out.mac = String(sn.mac);
  }

  if (
    out.ssid === current.ssid &&
    out.gatewayIp === current.gatewayIp &&
    out.staIp === current.staIp &&
    out.mac === current.mac
  ) {
    return current;
  }

  return out;
}

function normalizeGatewayStatus(msg) {
  if (!msg || msg.type !== "gateway_status") return null;
  const numberOrNull = (value) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  };

  const gwId = String(msg.gw_id || msg.gwId || "gw-default").trim() || "gw-default";
  const meshId = String(msg.mesh_id || msg.meshId || "mesh-default").trim() || "mesh-default";

  return {
    gw_id: gwId,
    mesh_id: meshId,
    standalone: Boolean(msg.standalone || meshId === "standalone"),
    name: msg.name || msg.gw_name ? String(msg.name || msg.gw_name) : (gwId === "gw-default" ? "Gateway 1 - Central Station" : gwId),
    location: msg.location ? String(msg.location) : (gwId === "gw-default" ? "Primary Zone" : ""),
    mac: msg.mac || msg.sta_mac ? String(msg.mac || msg.sta_mac) : "",
    clientType: msg.clientType ? String(msg.clientType) : "",
    cpuLoadPercent: numberOrNull(msg.cpu_load_percent),
    ramUsedKb: numberOrNull(msg.ram_used_kb),
    ramUsedPercent: numberOrNull(msg.ram_used_percent),
    batteryVoltageV: numberOrNull(msg.battery_voltage_v),
    batteryPercent: numberOrNull(msg.battery_percent),
    powerSource: msg.power_source ? String(msg.power_source) : "",
    chipTempInternalSupported: Boolean(msg.chip_temp_internal_supported),
    chipTempC: numberOrNull(msg.chip_temp_c),
    uptimeS: numberOrNull(msg.uptime_s),
    wifiSsid: msg.wifi_ssid ? String(msg.wifi_ssid) : "",
    wifiRssi: numberOrNull(msg.wifi_rssi),
    staIp: msg.sta_ip ? String(msg.sta_ip) : "",
    staGateway: msg.sta_gateway ? String(msg.sta_gateway) : "",
    sdReady: Boolean(msg.sd_ready),
    sdState: msg.sd_state ? String(msg.sd_state) : (msg.sd_ready ? "mounted" : "error"),
    sdTotalMb: numberOrNull(msg.sd_total_mb),
    sdFreeMb: numberOrNull(msg.sd_free_mb),
    sdUsedPct: numberOrNull(msg.sd_used_pct),
    sdReplaying: Boolean(msg.sd_replaying),
    sdReplayedFrames: numberOrNull(msg.sd_replayed_frames),
    sdBootCnt: numberOrNull(msg.sd_boot_cnt),
    sdCurDir: msg.sd_cur_dir ? String(msg.sd_cur_dir) : "",
    sdCurFile: msg.sd_cur_file ? String(msg.sd_cur_file) : "",
    outageCount: numberOrNull(msg.outage_count),
    receivedAtIso: new Date().toISOString(),
    raw: msg,
  };
}

function normalizeRootStatus(msg) {
  if (!msg || typeof msg !== "object") return null;
  if (msg.type && msg.type !== "root_status") return null;
  const mac = String(msg.mac || msg.M || "").trim();
  if (!mac) return null;

  const numOrNull = (v) => {
    if (v === undefined || v === null || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const gwId = String(msg.gw_id || msg.gwId || "gw-default").trim() || "gw-default";
  const meshId = String(msg.mesh_id || msg.meshId || "mesh-default").trim() || "mesh-default";
  const rawErrs = Array.isArray(msg.err) ? msg.err : Array.isArray(msg.runtimeErrors) ? msg.runtimeErrors : [];
  const runtimeErrors = rawErrs
    .map((e) => String(e).trim())
    .filter((e) => /^0x[0-9a-fA-F]{1,4}$/.test(e))
    .map((e) => {
      const hex = e.slice(2).toUpperCase();
      return `0x${hex.length <= 2 ? hex.padStart(2, "0") : hex.padStart(4, "0")}`;
    });

  const tsIso = msg.last_seen || msg.receivedAtIso || new Date().toISOString();
  const parsedMs = new Date(tsIso).getTime();

  return {
    gw_id: gwId,
    mesh_id: meshId,
    mac,
    meshLevel: 1,
    firmwareVersion: String(msg.ver || msg.firmwareVersion || "0.0.0").trim() || "0.0.0",
    uptimeS: numOrNull(msg.uptime_s ?? msg.uptimeS),
    wifiChannel: numOrNull(msg.wifi_channel ?? msg.wifiChannel),
    connectedNodes: numOrNull(msg.connected_nodes ?? msg.connectedNodes) ?? 0,
    rxFrames: numOrNull(msg.rx_frames ?? msg.rxFrames) ?? 0,
    queuedFrames: numOrNull(msg.queued_frames ?? msg.queuedFrames) ?? 0,
    droppedFrames: numOrNull(msg.dropped_frames ?? msg.droppedFrames) ?? 0,
    uartQueueUsed: numOrNull(msg.uart_queue_used ?? msg.uartQueueUsed) ?? 0,
    uartQueueTotal: numOrNull(msg.uart_queue_total ?? msg.uartQueueTotal) ?? 0,
    freeHeapKb: numOrNull(msg.free_heap_kb ?? msg.freeHeapKb),
    batteryPercent: numOrNull(msg.b ?? msg.batteryPercent),
    isCharging: numOrNull(msg.c ?? msg.isCharging),
    runtimeErrors,
    receivedAtIso: tsIso,
    receivedAtMs: Number.isFinite(parsedMs) ? parsedMs : Date.now(),
  };
}

function fmtGatewayUptime(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return "-";
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m ${sec}s`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

function ingestParsedMesh(registry, data) {
  const ip = data.staIpv4;
  if (!ip || ip === "0.0.0.0") return registry;
  if (data.meshLevel != null && Number(data.meshLevel) < 0) return registry;

  const nowMs = Date.now();
  const next = new Map(registry);
  const prev = next.get(ip) || {};

  // Track reconnects only after this session has already received live WS telemetry for this node
  // (avoids false +1 reconnect when first live packet updates an older SQLite HTTP snapshot).
  const wasOffline =
    Boolean(prev.hasLiveWsSeen) && prev.lastSeenMs
      ? nowMs - prev.lastSeenMs > STALE_MS_NODES
      : false;
  const currentReconnects = typeof prev.reconnectCount === "number" ? prev.reconnectCount : 0;
  const newReconnectCount = wasOffline ? currentReconnects + 1 : currentReconnects;

  const deviceRtcMs = parseDeviceRtcMs(data.rtcIso);
  const rawObj = data.raw && typeof data.raw === "object" ? data.raw : {};
  const gwId = rawObj.gw_id || rawObj.gwId || (rawObj.gateway && (rawObj.gateway.gw_id || rawObj.gateway.id)) || prev.gw_id || "gw-default";
  const meshId = rawObj.mesh_id || rawObj.meshId || (rawObj.gateway && rawObj.gateway.mesh_id) || prev.mesh_id || "mesh-default";

  const isStatusOnly = rawObj.type === "node_status" || rawObj.encoding === "msbin_v5";
  const isSinglePortV4 =
    rawObj.encoding === "msbin_v4_f32" ||
    rawObj.encoding === "msbin_v4_i16" ||
    (rawObj.port != null && Array.isArray(data.ports) && data.ports.length === 1);

  let mergedPorts;
  if (isStatusOnly) {
    // MSBIN v5 carries node health only — never wipe previously reported sensor ports
    mergedPorts = Array.isArray(prev.ports) ? prev.ports : [];
  } else if (isSinglePortV4 && Array.isArray(data.ports) && data.ports.length > 0) {
    // MSBIN v4 sends 1 port per frame — merge by wirePort so all active ports stay visible
    const byPort = new Map();
    if (Array.isArray(prev.ports)) {
      prev.ports.forEach((p) => {
        if (p && p.wirePort != null) byPort.set(Number(p.wirePort), p);
      });
    }
    data.ports.forEach((p) => {
      if (p && p.wirePort != null) {
        byPort.set(Number(p.wirePort), {
          ...p,
          rateHz: rawObj.rateHz != null ? Number(rawObj.rateHz) : p.rateHz,
          updatedAtMs: nowMs,
        });
      }
    });
    mergedPorts = Array.from(byPort.values()).sort((a, b) => Number(a.wirePort) - Number(b.wirePort));
  } else {
    mergedPorts = Array.isArray(data.ports) ? data.ports : [];
  }

  const nextRtcIso = isStatusOnly ? (prev.rtcIso || data.rtcIso) : (data.rtcIso || prev.rtcIso);
  const nextLatencyMs = isStatusOnly
    ? (prev.latencyMs ?? null)
    : (deviceRtcMs != null ? Math.max(0, nowMs - deviceRtcMs) : (prev.latencyMs ?? null));

  next.set(ip, {
    ...prev,
    id: ip,
    ip,
    gw_id: gwId,
    mesh_id: meshId,
    meshLevel: data.meshLevel,
    schemaVersion: isStatusOnly ? (prev.schemaVersion ?? data.schemaVersion) : data.schemaVersion,
    packetLoss: typeof data.packetLoss === "number" && Number.isFinite(data.packetLoss)
      ? data.packetLoss
      : prev.packetLoss ?? null,
    firmwareVersion: (data.firmwareVersion && data.firmwareVersion !== "0.0.0")
      ? data.firmwareVersion
      : (prev.firmwareVersion || data.firmwareVersion || "0.0.0"),
    b: typeof data.batteryPercent === "number" && Number.isFinite(data.batteryPercent)
      ? data.batteryPercent
      : prev.b,
    c: typeof data.isCharging === "number" && Number.isFinite(data.isCharging)
      ? data.isCharging
      : prev.c,
    runtimeErrors: isSinglePortV4
      ? (prev.runtimeErrors || [])
      : (Array.isArray(data.runtimeErrors) ? data.runtimeErrors : prev.runtimeErrors || []),
    portCount: mergedPorts.length,
    lastSeenMs: nowMs,
    hasLiveWsSeen: true,
    rtcIso: nextRtcIso,
    latencyMs: nextLatencyMs,
    ppsEnabled:
      isStatusOnly && typeof rawObj.pps_enabled === "boolean"
        ? rawObj.pps_enabled
        : prev.ppsEnabled,
    ppsActive:
      isStatusOnly && typeof rawObj.pps_active === "boolean"
        ? rawObj.pps_active
        : prev.ppsActive,
    ppsUpdatedAtMs:
      isStatusOnly && typeof rawObj.pps_enabled === "boolean"
        ? nowMs
        : prev.ppsUpdatedAtMs,
    freeHeapKb:
      rawObj.free_heap_kb != null && Number.isFinite(Number(rawObj.free_heap_kb))
        ? Number(rawObj.free_heap_kb)
        : prev.freeHeapKb ?? null,
    ramUsedPct:
      rawObj.ram_used_pct != null && Number.isFinite(Number(rawObj.ram_used_pct))
        ? Number(rawObj.ram_used_pct)
        : prev.ramUsedPct ?? null,
    cpuLoadPct:
      rawObj.cpu_load_pct != null && Number.isFinite(Number(rawObj.cpu_load_pct))
        ? Number(rawObj.cpu_load_pct)
        : prev.cpuLoadPct ?? null,
    uptimeS:
      rawObj.uptime_s != null && Number.isFinite(Number(rawObj.uptime_s))
        ? Number(rawObj.uptime_s)
        : prev.uptimeS ?? null,
    parentRssi:
      rawObj.parent_rssi != null && Number.isFinite(Number(rawObj.parent_rssi))
        ? Number(rawObj.parent_rssi)
        : prev.parentRssi ?? null,
    ports: mergedPorts,
    rawPayload: isStatusOnly ? (prev.rawPayload || rawObj) : (data.raw && typeof data.raw === "object" ? data.raw : null),
    reconnectCount: newReconnectCount,
  });
  return next;
}

function parseMeshFromMessage(msg, uartTextCarryRef) {
  const list = [];

  const direct = parseMeshUdpSensorPayload(msg);
  if (direct.ok) list.push(direct.data);

  if (msg && msg.type === "uart_rx" && typeof msg.payload === "string") {
    const payloadText = msg.payload.trim();
    if (payloadText) {
      const parsedPayload = parseMeshUdpSensorString(payloadText);
      if (parsedPayload.ok) list.push(parsedPayload.data);
    }
  }

  if (msg && msg.type === "uart_rx" && typeof msg.hex === "string") {
    const decoded = decodeHexUtf8(msg.hex);
    const carry = typeof uartTextCarryRef?.current === "string" ? uartTextCarryRef.current : "";
    const merged = `${carry}${decoded}`;

    const parts = merged.split(/\r?\n/);
    const hasTerminator = /\r?\n$/.test(merged);
    const completeLines = hasTerminator ? parts : parts.slice(0, -1);
    const nextCarry = hasTerminator ? "" : parts[parts.length - 1] || "";

    if (uartTextCarryRef) uartTextCarryRef.current = nextCarry.slice(-2048);

    completeLines
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((line) => {
        const one = parseMeshUdpSensorString(line);
        if (one.ok) list.push(one.data);
      });
  }

  return list;
}

function applyWelcomeToRegistry(registry, obj) {
  // nodeSnapshot is no longer provided in the welcome message.
  // It is now fetched via HTTP REST API.
  return registry;
}

function applyHttpNodesToRegistry(registry, nodes, knownGateways = []) {
  if (!Array.isArray(nodes)) return registry;

  const gwIdsOnly = new Set();
  if (Array.isArray(knownGateways)) {
    knownGateways.forEach((g) => {
      if (g.gw_id) gwIdsOnly.add(String(g.gw_id).trim().toLowerCase());
    });
  }

  const next = new Map(registry);
  nodes.forEach((n) => {
    const ip = n && typeof n.ip === "string" && n.ip ? n.ip : (n && typeof n.mac === "string" ? n.mac : "");
    if (!ip) return;
    const ipLower = ip.trim().toLowerCase();
    if (gwIdsOnly.has(ipLower)) return;
    if (n.meshLevel != null && Number(n.meshLevel) < 0) return;
    if (n.sensorName === "Gateway") return;

    const parsedLastSeen = new Date(n.lastSeen).getTime();
    const lastSeenMs = Number.isFinite(parsedLastSeen) ? parsedLastSeen : 0;
    const prev = next.get(ip) || {};

    next.set(ip, {
      ...prev,
      id: ip,
      ip,
      name: n.node_name || n.name || prev.name || "",
      location: n.node_location || n.location || prev.location || "",
      latitude: n.latitude !== undefined && n.latitude !== null ? Number(n.latitude) : (prev.latitude ?? null),
      longitude: n.longitude !== undefined && n.longitude !== null ? Number(n.longitude) : (prev.longitude ?? null),
      notes: n.node_notes || n.notes || prev.notes || "",
      gw_id: n.gw_id || prev.gw_id || "gw-default",
      mesh_id: n.mesh_id || prev.mesh_id || "mesh-default",
      meshLevel: n.meshLevel != null ? Number(n.meshLevel) : prev.meshLevel,
      schemaVersion: n.schemaVersion != null ? Number(n.schemaVersion) : prev.schemaVersion,
      packetLoss: n.packetLoss != null ? Number(n.packetLoss) : prev.packetLoss ?? null,
      firmwareVersion: n.firmwareVersion || prev.firmwareVersion || "0.0.0",
      b: n.b != null && Number.isFinite(Number(n.b)) ? Number(n.b) : prev.b,
      c: n.c != null && Number.isFinite(Number(n.c)) ? Number(n.c) : prev.c,
      runtimeErrors: Array.isArray(n.runtimeErrors) && n.runtimeErrors.length > 0
        ? n.runtimeErrors
        : (prev.runtimeErrors || []),
      portCount: prev.portCount ?? 0,
      lastSeenMs: lastSeenMs || prev.lastSeenMs || 0,
    });
  });

  return next;
}

function addThroughputBytes(bytesRef, text) {
  const nowSec = Math.floor(Date.now() / 1000);
  const bytes = new TextEncoder().encode(text).length;
  bytesRef.current.set(nowSec, (bytesRef.current.get(nowSec) || 0) + bytes);
}

export function MeshRealtimeProvider({ children }) {
  const [url, setUrl] = useState(() => getWebSocketUrl());

  const [wsOpen, setWsOpen] = useState(false);
  const [now, setNow] = useState(Date.now());

  const [registry, setRegistry] = useState(() => new Map());
  const uartTextCarryRef = useRef("");
  const lastBurstUpdateByMacRef = useRef(new Map());
  const burstListenersRef = useRef(new Set());
  const sdListenersRef = useRef(new Set());

  const subscribeBurst = useMemo(
    () => (listener) => {
      if (typeof listener !== "function") return () => {};
      burstListenersRef.current.add(listener);
      return () => {
        burstListenersRef.current.delete(listener);
      };
    },
    []
  );

  const subscribeSdEvents = useMemo(
    () => (listener) => {
      if (typeof listener !== "function") return () => {};
      sdListenersRef.current.add(listener);
      return () => {
        sdListenersRef.current.delete(listener);
      };
    },
    []
  );

  const [lastDeviceAt, setLastDeviceAt] = useState(0);
  const [lastUpdateIso, setLastUpdateIso] = useState("");
  const [lastDeviceRtcIso, setLastDeviceRtcIso] = useState("");
  const [lastDataLatencyMs, setLastDataLatencyMs] = useState(null);

  const [latestSensors, setLatestSensors] = useState([]);
  const [deviceInfo, setDeviceInfo] = useState({
    ssid: "",
    gatewayIp: "",
    staIp: "",
    mac: "",
  });
  const [gatewayStatus, setGatewayStatus] = useState(null);
  const [gatewaySeries, setGatewaySeries] = useState([]);
  const [gatewayLogs, setGatewayLogs] = useState([]);
  const [gatewayStatusByGw, setGatewayStatusByGw] = useState({});
  const [gatewaySeriesByGw, setGatewaySeriesByGw] = useState({});
  const [gatewayLogsByGw, setGatewayLogsByGw] = useState({});
  const [rootStatusByGw, setRootStatusByGw] = useState({});

  const [serverMetrics, setServerMetrics] = useState(null);
  const [serverMetricsSeries, setServerMetricsSeries] = useState([]);

  const [throughputSeries, setThroughputSeries] = useState([]);
  const throughputBytesRef = useRef(new Map());
  const wsRef = useRef(null);

  const [debugLogs, setDebugLogs] = useState([]);
  const [nodePowerStates, setNodePowerStates] = useState({});
  const [nodeActuatorStates, setNodeActuatorStates] = useState({});
  const [nodeFreqStates, setNodeFreqStates] = useState({});
  const [nodeSdStates, setNodeSdStates] = useState({});
  const [meshPairStates, setMeshPairStates] = useState({});
  const [sdCapacityAlerts, setSdCapacityAlerts] = useState({});
  const [latestSdCapNotification, setLatestSdCapNotification] = useState(null);
  const dismissSdCapNotification = () => setLatestSdCapNotification(null);

  const [gateways, setGateways] = useState([]);
  const [selectedGatewayId, setSelectedGatewayId] = useState("all");
  const [sensorCatalog, setSensorCatalog] = useState([]);
  const [sensorCatalogVersion, setSensorCatalogVersion] = useState(0);
  const [readAlertKeys, setReadAlertKeys] = useState(() => {
    try {
      const raw = window.localStorage.getItem("msems_read_alert_keys");
      const arr = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(arr) ? arr : []);
    } catch {
      return new Set();
    }
  });

  const sendMessage = useCallback((data) => {
    if (!wsRef.current || wsRef.current.readyState !== 1) return false;
    const payload = typeof data === "string" ? data : JSON.stringify(data);
    wsRef.current.send(payload);
    return true;
  }, []);

  const sendTimeSync = () => {
    if (!wsRef.current || wsRef.current.readyState !== 1) return false;
    const now = new Date();
    const epochSec = Math.floor(now.getTime() / 1000);
    const pad = (n) => String(n).padStart(2, "0");
    const timeStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    const syncPkt = {
      type: "sync_time",
      timestamp: epochSec,
      timestamp_ms: now.getTime(),
      datetime: timeStr,
      year: now.getFullYear(),
      month: now.getMonth() + 1,
      day: now.getDate(),
      hour: now.getHours(),
      min: now.getMinutes(),
      sec: now.getSeconds(),
    };
    wsRef.current.send(JSON.stringify(syncPkt));
    return true;
  };

  useEffect(() => {
    const applyCurrentUrl = () => setUrl(getWebSocketUrl());
    const onStorage = (event) => {
      if (event.key === WS_URL_STORAGE_KEY) applyCurrentUrl();
    };

    window.addEventListener(WS_CONFIG_CHANGED_EVENT, applyCurrentUrl);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(WS_CONFIG_CHANGED_EVENT, applyCurrentUrl);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      const secNow = Math.floor(Date.now() / 1000);
      const pointSec = secNow - 1;
      const bytes = throughputBytesRef.current.get(pointSec) || 0;

      setThroughputSeries((prev) => {
        const next = [...prev, { sec: pointSec, bytes }];
        return next.slice(-THROUGHPUT_WINDOW_SECONDS);
      });

      const minKeep = secNow - (THROUGHPUT_WINDOW_SECONDS + 2);
      throughputBytesRef.current.forEach((_v, key) => {
        if (key < minKeep) throughputBytesRef.current.delete(key);
      });
    }, 1000);

    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;

    const ingestSensorCatalog = (catalogList) => {
      if (!Array.isArray(catalogList) || catalogList.length === 0) return;
      applyDynamicSensorCatalog(catalogList);
      setSensorCatalog(catalogList);
      setSensorCatalogVersion((v) => v + 1);
      // Re-parse any buffered live node payloads so newly discovered sensor names/units appear immediately
      setRegistry((prev) => {
        let changed = false;
        const next = new Map(prev);
        for (const [key, node] of next.entries()) {
          if (node && node.rawPayload) {
            const reparsed = parseMeshUdpSensorPayload(node.rawPayload);
            if (reparsed.ok && Array.isArray(reparsed.data.ports)) {
              next.set(key, {
                ...node,
                ports: reparsed.data.ports,
                portCount: reparsed.data.ports.length,
              });
              changed = true;
            }
          }
        }
        return changed ? next : prev;
      });
    };

    // 1. Fetch Gateways, Sensor Catalog, and Nodes via HTTP
    const initData = async () => {
      try {
        const catRes = await fetch(`${getHttpUrl()}/api/sensors/catalog`);
        if (catRes.ok) {
          const catData = await catRes.json();
          if (active && Array.isArray(catData.catalog)) {
            ingestSensorCatalog(catData.catalog);
          }
        }
      } catch (err) {
        console.error("Failed to fetch sensor catalog via HTTP:", err);
      }

      let currentGateways = [];
      try {
        const gwRes = await fetch(`${getHttpUrl()}/api/gateways`);
        if (gwRes.ok) {
          const gwData = await gwRes.json();
          if (active && Array.isArray(gwData.gateways)) {
            currentGateways = gwData.gateways;
            setGateways(gwData.gateways);
            const seededRoots = {};
            gwData.gateways.forEach((g) => {
              if (g.root_status) {
                const norm = normalizeRootStatus({ ...g.root_status, gw_id: g.gw_id, mesh_id: g.mesh_id });
                if (norm) seededRoots[g.gw_id] = norm;
              }
            });
            if (Object.keys(seededRoots).length > 0) {
              setRootStatusByGw((prev) => ({ ...seededRoots, ...prev }));
            }
          }
        }
      } catch (err) {
        console.error("Failed to fetch gateways via HTTP:", err);
      }

      try {
        const nodeRes = await fetch(`${getHttpUrl()}/api/nodes`);
        if (nodeRes.ok) {
          const nodes = await nodeRes.json();
          if (active) {
            setRegistry((prev) => applyHttpNodesToRegistry(prev, nodes, currentGateways));
          }
        }
      } catch (err) {
        console.error("Failed to fetch node snapshot via HTTP:", err);
      }
    };
    initData();

    // 2. Connect WebSocket for Realtime updates
    if (!url) {
      setWsOpen(false);
      return undefined;
    }

    let ws;
    let disposed = false;
    let reconnectTimer;

    const open = () => {
      if (disposed) return;

      try {
        ws = new WebSocket(url);
        wsRef.current = ws;
      } catch {
        setWsOpen(false);
        reconnectTimer = setTimeout(open, 3000);
        return;
      }

      ws.onopen = () => {
        if (disposed) return;
        setWsOpen(true);
        setDebugLogs((prev) => [
          ...prev,
          { id: `${Date.now()}-open`, ts: new Date().toISOString(), level: "info", text: "WebSocket connected" },
        ].slice(-MAX_DEBUG_LOGS));
      };

      ws.onclose = () => {
        if (!disposed) {
          setWsOpen(false);
          setDebugLogs((prev) => [
            ...prev,
            { id: `${Date.now()}-close`, ts: new Date().toISOString(), level: "warn", text: "WebSocket disconnected" },
          ].slice(-MAX_DEBUG_LOGS));
        }
        reconnectTimer = setTimeout(open, 3000);
      };

      ws.onerror = () => {
        if (!disposed) {
          setWsOpen(false);
          setDebugLogs((prev) => [
            ...prev,
            { id: `${Date.now()}-error`, ts: new Date().toISOString(), level: "error", text: "WebSocket error" },
          ].slice(-MAX_DEBUG_LOGS));
        }
      };

      ws.onmessage = (ev) => {
        if (typeof ev.data !== "string") return;

        addThroughputBytes(throughputBytesRef, ev.data);

        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          setDebugLogs((prev) =>
            [
              ...prev,
              { id: `${Date.now()}-json`, ts: new Date().toISOString(), level: "warn", text: `Invalid JSON message (${ev.data.length} chars)` },
            ].slice(-MAX_DEBUG_LOGS)
          );
          return;
        }

        // Auto-reply to sync_time request from ESP32 / Gateway
        if (
          msg &&
          (msg.type === "request_time_sync" ||
            (msg.type === "sync_time" && msg.action === "get_time") ||
            (msg.type === "sync_time" && !msg.timestamp && !msg.year))
        ) {
          const now = new Date();
          const epochSec = Math.floor(now.getTime() / 1000);
          const pad = (n) => String(n).padStart(2, "0");
          const timeStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
          const syncPkt = {
            type: "sync_time",
            timestamp: epochSec,
            timestamp_ms: now.getTime(),
            datetime: timeStr,
            year: now.getFullYear(),
            month: now.getMonth() + 1,
            day: now.getDate(),
            hour: now.getHours(),
            min: now.getMinutes(),
            sec: now.getSeconds(),
          };
          if (ws && ws.readyState === 1) {
            ws.send(JSON.stringify(syncPkt));
          }
        }

        if (msg && msg.type === "sd_capacity_alert" && msg.key) {
          setSdCapacityAlerts((prev) => ({
            ...prev,
            [msg.key]: msg,
          }));
          setLatestSdCapNotification({
            ...msg,
            receivedAtMs: Date.now(),
          });
          return;
        }

        if (msg && msg.type === "sd_capacity_alert_clear" && msg.key) {
          setSdCapacityAlerts((prev) => {
            if (!prev[msg.key]) return prev;
            const next = { ...prev };
            delete next[msg.key];
            return next;
          });
          setLatestSdCapNotification((prev) => (prev && prev.key === msg.key ? null : prev));
          return;
        }

        if (msg && (msg.type === "sd_resp" || msg.type === "sd_chunk")) {
          if (msg.type === "sd_resp" && msg.scope === "node" && msg.mac) {
            const macTarget = String(msg.mac).trim().toUpperCase();
            const sdState = String(msg.state || "").toLowerCase();
            if (msg.state !== undefined || msg.total_kb !== undefined || msg.mounted !== undefined) {
              setNodeSdStates((prev) => {
                const cur = prev[macTarget] || {};
                return {
                  ...prev,
                  [macTarget]: {
                    ...cur,
                    mac: macTarget,
                    gw_id: msg.gw_id || cur.gw_id || "gw-default",
                    state: msg.state ?? cur.state ?? "unknown",
                    mounted: msg.mounted !== undefined ? Boolean(msg.mounted) : Boolean(cur.mounted),
                    total_kb: msg.total_kb != null ? Number(msg.total_kb) : (cur.total_kb ?? 0),
                    free_kb: msg.free_kb != null ? Number(msg.free_kb) : (cur.free_kb ?? 0),
                    used_pct: msg.used_pct != null ? Number(msg.used_pct) : (cur.used_pct ?? 0),
                    boot_cnt: msg.boot_cnt != null ? Number(msg.boot_cnt) : (cur.boot_cnt ?? 0),
                    outage_count: msg.outage_count != null ? Number(msg.outage_count) : (cur.outage_count ?? 0),
                    replayed_frames: msg.replayed_frames != null ? Number(msg.replayed_frames) : (cur.replayed_frames ?? 0),
                    ram_drops: msg.ram_drops != null ? Number(msg.ram_drops) : (cur.ram_drops ?? 0),
                    cur_dir: msg.cur_dir !== undefined ? String(msg.cur_dir) : (cur.cur_dir ?? ""),
                    cur_file: msg.cur_file !== undefined ? String(msg.cur_file) : (cur.cur_file ?? ""),
                    updatedAtIso: new Date().toISOString(),
                  },
                };
              });
            }
            if (sdState === "mounted" || sdState === "ejected") {
              setRegistry((prev) => {
                let changed = false;
                const next = new Map(prev);
                for (const [k, node] of next.entries()) {
                  if (String(k).trim().toUpperCase() === macTarget && Array.isArray(node.runtimeErrors)) {
                    const filtered = node.runtimeErrors.filter((code) => {
                      const c = String(code).trim().toUpperCase();
                      return (
                        c !== "0X5051" &&
                        c !== "0X5052" &&
                        c !== "0X5053" &&
                        c !== "0X5054" &&
                        c !== "0X5055" &&
                        c !== "0X5056"
                      );
                    });
                    if (filtered.length !== node.runtimeErrors.length) {
                      next.set(k, { ...node, runtimeErrors: filtered });
                      changed = true;
                    }
                  }
                }
                return changed ? next : prev;
              });
            }
          }
          if (sdListenersRef.current.size > 0) {
            sdListenersRef.current.forEach((fn) => {
              try {
                fn(msg);
              } catch {
                // Isolate subscriber errors
              }
            });
          }
          return;
        }

        if (msg && msg.type === "burst" && (msg.mac || msg.M)) {
          const mac = String(msg.mac || msg.M).trim();
          const nowBurstMs = Date.now();
          if (burstListenersRef.current.size > 0) {
            const burstEvent = {
              ...msg,
              mac,
              receivedAtMs: nowBurstMs,
            };
            burstListenersRef.current.forEach((fn) => {
              try {
                fn(burstEvent);
              } catch {
                // Isolate subscriber errors so WS stream stays uninterrupted
              }
            });
          }
          const lastUpd = lastBurstUpdateByMacRef.current.get(mac) || 0;
          if (nowBurstMs - lastUpd >= 400) {
            lastBurstUpdateByMacRef.current.set(mac, nowBurstMs);
            setLastDeviceAt(nowBurstMs);
            setLastUpdateIso(new Date(nowBurstMs).toISOString());
            setRegistry((prev) => {
              const next = new Map(prev);
              const existing = next.get(mac) || { id: mac, ip: mac };
              const levelVal = msg.level ?? msg.n;
              let nextPorts = Array.isArray(existing.ports) ? existing.ports : [];
              if (!msg.stressTest && Number(msg.port) >= 1 && Number(msg.port) <= 3 && Number.isFinite(Number(msg.sensorType)) && Number(msg.sensorType) < 255) {
                const fieldVals =
                  Array.isArray(msg.latestFields) && msg.latestFields.length > 0
                    ? msg.latestFields.map((v) => Number(v))
                    : Array.isArray(msg.fieldAvgs) && msg.fieldAvgs.length > 0
                    ? msg.fieldAvgs.map((v) => Number(v))
                    : [Number(msg.avg ?? 0)];
                const synth = parseMeshUdpSensorPayload({
                  v: 1,
                  n: Number.isFinite(Number(levelVal)) ? Number(levelVal) : (existing.meshLevel ?? 2),
                  M: mac,
                  p: [[Number(msg.port), Number(msg.sensorType), ...fieldVals]],
                });
                if (synth.ok && Array.isArray(synth.data.ports) && synth.data.ports.length > 0) {
                  const byPort = new Map();
                  nextPorts.forEach((p) => {
                    if (p && p.wirePort != null) byPort.set(Number(p.wirePort), p);
                  });
                  synth.data.ports.forEach((p) => {
                    if (p && p.wirePort != null) {
                      byPort.set(Number(p.wirePort), {
                        ...p,
                        rateHz: Number(msg.rateHz || msg.fs || 0),
                        updatedAtMs: nowBurstMs,
                      });
                    }
                  });
                  nextPorts = Array.from(byPort.values()).sort((a, b) => Number(a.wirePort) - Number(b.wirePort));
                }
              }
              next.set(mac, {
                ...existing,
                id: mac,
                ip: mac,
                gw_id: msg.gw_id || existing.gw_id || "gw-default",
                mesh_id: msg.mesh_id || existing.mesh_id || "mesh-default",
                meshLevel: Number.isFinite(Number(levelVal)) ? Number(levelVal) : (existing.meshLevel ?? 2),
                schemaVersion: Number.isFinite(Number(msg.v)) ? Number(msg.v) : (existing.schemaVersion ?? 4),
                ports: nextPorts,
                portCount: nextPorts.length,
                lastSeenMs: nowBurstMs,
                hasLiveWsSeen: true,
                highRate: {
                  rateHz: Number(msg.rateHz || msg.fs || 0),
                  waveType: msg.waveType || "sensor",
                  stressTest: Boolean(msg.stressTest),
                  encoding: msg.encoding || "",
                },
              });
              return next;
            });
          }
          return;
        }

        if (msg && msg.type === "packetloss_update" && msg.data) {
          setRegistry((prev) => {
            const next = new Map(prev);
            for (const [ip, loss] of Object.entries(msg.data)) {
              const node = next.get(ip);
              if (node) {
                next.set(ip, { ...node, packetLoss: loss });
              }
            }
            return next;
          });
          return;
        }

        if (msg && msg.type === "sensor_catalog_update" && Array.isArray(msg.catalog)) {
          ingestSensorCatalog(msg.catalog);
          return;
        }

        const isWelcomeMsg = Boolean(msg && msg.type === "welcome");
        const isGatewayStatus = Boolean(msg && msg.type === "gateway_status");
        const isRootStatus = Boolean(msg && msg.type === "root_status");
        const isServerMetrics = Boolean(msg && msg.type === "server_metrics");
        const isDeviceMsg = Boolean(msg && msg.clientType === "esp32");

        // Update registry even if we don't have mesh payload.
        if (isWelcomeMsg) {
          setRegistry((prev) => applyWelcomeToRegistry(prev, msg));
          setDeviceInfo((prev) => extractDeviceInfo(msg, prev, ""));
          if (Array.isArray(msg.sensorCatalog)) {
            ingestSensorCatalog(msg.sensorCatalog);
          }
          if (msg.nodeFreqStates && typeof msg.nodeFreqStates === "object") {
            setNodeFreqStates((prev) => ({ ...msg.nodeFreqStates, ...prev }));
          }
          if (msg.nodeSdStates && typeof msg.nodeSdStates === "object") {
            setNodeSdStates((prev) => ({ ...msg.nodeSdStates, ...prev }));
          }
          if (msg.gatewayPairStates && typeof msg.gatewayPairStates === "object") {
            const nowSeed = Date.now();
            const seededPair = {};
            Object.entries(msg.gatewayPairStates).forEach(([gwKey, st]) => {
              if (st && typeof st === "object") {
                seededPair[gwKey] = { ...st, _receivedAtMs: nowSeed };
              }
            });
            setMeshPairStates((prev) => ({ ...seededPair, ...prev }));
          }
          if (Array.isArray(msg.sdCapacityAlerts)) {
            const seeded = {};
            msg.sdCapacityAlerts.forEach((a) => {
              if (a && a.key) seeded[a.key] = a;
            });
            setSdCapacityAlerts(seeded);
          }
          if (Array.isArray(msg.gateways)) {
            setGateways(msg.gateways);
            const seededRoots = {};
            msg.gateways.forEach((g) => {
              if (g.root_status) {
                const norm = normalizeRootStatus({ ...g.root_status, gw_id: g.gw_id, mesh_id: g.mesh_id });
                if (norm) seededRoots[g.gw_id] = norm;
              }
            });
            if (Object.keys(seededRoots).length > 0) {
              setRootStatusByGw((prev) => ({ ...seededRoots, ...prev }));
            }
          }
        }

        if (isRootStatus) {
          const normRoot = normalizeRootStatus({ ...msg, receivedAtIso: new Date().toISOString() });
          if (normRoot) {
            const nowRootMs = Date.now();
            setLastDeviceAt(nowRootMs);
            setLastUpdateIso(new Date(nowRootMs).toISOString());
            setRootStatusByGw((prev) => ({ ...prev, [normRoot.gw_id]: { ...normRoot, receivedAtMs: nowRootMs } }));
            setGateways((prev) =>
              prev.map((g) =>
                g.gw_id === normRoot.gw_id
                  ? { ...g, root_mac: normRoot.mac || g.root_mac, root_status: msg, status: "online", last_seen: normRoot.receivedAtIso }
                  : g
              )
            );
          }
          return;
        }

        if (msg && msg.type === "gateways_update" && Array.isArray(msg.gateways)) {
          setGateways(msg.gateways);
        }

        if (msg && msg.type === "nodes_deleted" && Array.isArray(msg.macs)) {
          const deletedSet = new Set(msg.macs);
          setRegistry((prev) => {
            const next = new Map(prev);
            deletedSet.forEach((m) => next.delete(m));
            return next;
          });
        }

        if (msg && msg.type === "gateways_deleted" && Array.isArray(msg.gw_ids)) {
          const deletedGwSet = new Set(msg.gw_ids);
          setGateways((prev) => prev.filter((g) => !deletedGwSet.has(g.gw_id)));
          setRegistry((prev) => {
            const next = new Map(prev);
            for (const [key, node] of next.entries()) {
              if (deletedGwSet.has(node.gw_id)) {
                next.delete(key);
              }
            }
            return next;
          });
        }

        const meshPayloads = parseMeshFromMessage(msg, uartTextCarryRef);

        if (meshPayloads.length > 0) {
          const first = meshPayloads[0];
          setDebugLogs((prev) =>
            [
              ...prev,
              {
                id: `${Date.now()}-mesh`,
                ts: new Date().toISOString(),
                level: "info",
                text: `Mesh parsed: ${meshPayloads.length} payload(s), ip=${first?.staIpv4 || "-"}, ports=${Array.isArray(first?.ports) ? first.ports.length : 0}`,
              },
            ].slice(-MAX_DEBUG_LOGS)
          );
        } else if (msg?.type === "uart_rx") {
          setDebugLogs((prev) =>
            [
              ...prev,
              { id: `${Date.now()}-uart`, ts: new Date().toISOString(), level: "warn", text: `uart_rx received but no mesh payload parsed (len=${String(msg?.len ?? "-")})` },
            ].slice(-MAX_DEBUG_LOGS)
          );
        }

        if (isGatewayStatus) {
          const nextGatewayStatus = normalizeGatewayStatus(msg);
          if (nextGatewayStatus) {
            const gwKey = nextGatewayStatus.gw_id || "gw-default";
            setGatewayStatus(nextGatewayStatus);
            setGatewayStatusByGw((prev) => ({ ...prev, [gwKey]: nextGatewayStatus }));

            const newPoint = {
              t: Date.now(),
              cpu: nextGatewayStatus.cpuLoadPercent,
              ram: nextGatewayStatus.ramUsedPercent,
              rssi: nextGatewayStatus.wifiRssi === 0 ? null : nextGatewayStatus.wifiRssi,
            };
            setGatewaySeries((prev) => [...prev, newPoint].slice(-GATEWAY_SERIES_LIMIT));
            setGatewaySeriesByGw((prev) => ({
              ...prev,
              [gwKey]: [...(prev[gwKey] || []), newPoint].slice(-GATEWAY_SERIES_LIMIT),
            }));

            const newLog = {
              id: `${Date.now()}-${gwKey}-gateway`,
              timeIso: nextGatewayStatus.receivedAtIso,
              level: "Info",
              message: `[${gwKey}] CPU ${Math.round(nextGatewayStatus.cpuLoadPercent ?? 0)}% - RAM ${Math.round(nextGatewayStatus.ramUsedPercent ?? 0)}% - up ${fmtGatewayUptime(nextGatewayStatus.uptimeS)} - RSSI ${nextGatewayStatus.wifiRssi == null || nextGatewayStatus.wifiRssi === 0 ? "N/A" : `${Math.round(nextGatewayStatus.wifiRssi)} dBm`}`,
            };
            setGatewayLogs((prev) => [newLog, ...prev].slice(0, GATEWAY_LOG_LIMIT));
            setGatewayLogsByGw((prev) => ({
              ...prev,
              [gwKey]: [newLog, ...(prev[gwKey] || [])].slice(0, GATEWAY_LOG_LIMIT),
            }));

            // Dynamically upsert gateway into gateways state
            setGateways((prev) => {
              const exists = prev.some((g) => g.gw_id === gwKey);
              if (exists) {
                return prev.map((g) =>
                  g.gw_id === gwKey
                    ? {
                        ...g,
                        name: g.name || nextGatewayStatus.name || gwKey,
                        location: g.location || nextGatewayStatus.location || "",
                        mesh_id: nextGatewayStatus.mesh_id || g.mesh_id || "mesh-default",
                        root_mac: nextGatewayStatus.mac || g.root_mac || "",
                        mac: nextGatewayStatus.mac || g.mac || g.root_mac || "",
                        ip: nextGatewayStatus.staIp || g.ip || "",
                        status: "online",
                        last_seen: nextGatewayStatus.receivedAtIso,
                      }
                    : g
                );
              }
              return [
                ...prev,
                {
                  gw_id: gwKey,
                  name: nextGatewayStatus.name || gwKey,
                  location: nextGatewayStatus.location || "",
                  mesh_id: nextGatewayStatus.mesh_id || "mesh-default",
                  root_mac: nextGatewayStatus.mac || "",
                  mac: nextGatewayStatus.mac || "",
                  ip: nextGatewayStatus.staIp || "",
                  status: "online",
                  last_seen: nextGatewayStatus.receivedAtIso,
                  node_count: 0,
                  notes: "",
                },
              ];
            });
          }
        }

        if (isServerMetrics) {
          setServerMetrics(msg);
          setServerMetricsSeries((prev) =>
            [
              ...prev,
              {
                t: Date.now(),
                cpu: msg.cpuLoadPercent,
                ram: msg.ramUsedPercent,
                temp: msg.chipTempC,
              },
            ].slice(-GATEWAY_SERIES_LIMIT)
          );
        }

        if (msg && msg.type === "mesh_pair_status") {
          const gwKey = String(msg.gw_id || msg.gwId || "gw-default").trim() || "gw-default";
          setMeshPairStates((prev) => ({
            ...prev,
            [gwKey]: { ...msg, gw_id: gwKey, _receivedAtMs: Date.now() },
          }));
          return;
        }

        if (msg && (msg.type === "node_power_status" || msg.type === "power_status")) {
          const key = String(msg.mac || msg.ip || msg.target || msg.targetMac || "").trim();
          if (key) {
            const stamped = { ...msg, _receivedAtMs: Date.now() };
            setNodePowerStates((prev) => ({
              ...prev,
              [key]: stamped,
              [key.toUpperCase()]: stamped,
            }));
          }
        }

        if (msg && (msg.type === "node_actuator_status" || msg.type === "actuator_status")) {
          const key = msg.mac || msg.ip || msg.target || msg.targetMac || "";
          if (key) {
            setNodeActuatorStates((prev) => ({ ...prev, [key]: msg }));
          }
        }

        if (msg && msg.type === "node_freq_status") {
          const key = String(msg.mac || msg.ip || msg.target || "").trim();
          if (key) {
            setNodeFreqStates((prev) => ({
              ...prev,
              [key]: msg,
              [key.toUpperCase()]: msg,
            }));
          }
          return;
        }

        if (meshPayloads.length === 0 && !isDeviceMsg && !isWelcomeMsg && !isGatewayStatus && !isServerMetrics && msg?.type !== "node_power_status" && msg?.type !== "node_actuator_status") return;

        const nowMs = Date.now();

        if (meshPayloads.length > 0 || isDeviceMsg) {
          setLastDeviceAt(nowMs);
          setLastUpdateIso(new Date(nowMs).toISOString());
        }

        if (isDeviceMsg) {
          setDeviceInfo((prev) => extractDeviceInfo(msg, prev, ""));
        }

        if (meshPayloads.length > 0) {
          setRegistry((prev) => {
            let next = prev;
            meshPayloads.forEach((mesh) => {
              next = ingestParsedMesh(next, mesh);
            });
            return next;
          });

          // Dynamically upsert gateways from mesh packets
          setGateways((prev) => {
            let nextList = [...prev];
            let changed = false;

            meshPayloads.forEach((mesh) => {
              const rawObj = mesh.raw && typeof mesh.raw === "object" ? mesh.raw : {};
              const gwObj = rawObj.gateway && typeof rawObj.gateway === "object" ? rawObj.gateway : {};
              const gwKey = String(rawObj.gw_id || rawObj.gwId || gwObj.gw_id || gwObj.id || "gw-default").trim() || "gw-default";
              const gwName = String(rawObj.gw_name || gwObj.name || gwObj.gw_name || (gwKey === "gw-default" ? "Gateway 1 - Central Station" : gwKey));
              const location = String(rawObj.location || gwObj.location || (gwKey === "gw-default" ? "Primary Zone" : ""));
              const meshId = String(rawObj.mesh_id || rawObj.meshId || gwObj.mesh_id || "mesh-default");
              const levelNum = Number(mesh.meshLevel);
              const isRootNode = levelNum === 0 || levelNum === 1;
              const rootMac = String(rawObj.root_mac || gwObj.root_mac || (isRootNode ? mesh.staIpv4 : ""));
              const gwIp = String(gwObj.ip || "");
              const nowIso = new Date(nowMs).toISOString();

              const idx = nextList.findIndex((g) => g.gw_id === gwKey);
              if (idx >= 0) {
                const existing = nextList[idx];
                if (existing.status !== "online" || (!existing.location && location) || (!existing.name && gwName)) {
                  nextList[idx] = {
                    ...existing,
                    name: existing.name || gwName,
                    location: existing.location || location,
                    mesh_id: meshId || existing.mesh_id,
                    root_mac: rootMac || existing.root_mac,
                    ip: gwIp || existing.ip,
                    status: "online",
                    last_seen: nowIso,
                  };
                  changed = true;
                }
              } else {
                nextList.push({
                  gw_id: gwKey,
                  name: gwName,
                  location,
                  mesh_id: meshId,
                  root_mac: rootMac,
                  ip: gwIp,
                  status: "online",
                  last_seen: nowIso,
                  node_count: 1,
                  notes: "",
                });
                changed = true;
              }
            });

            return changed ? nextList : prev;
          });

          meshPayloads.forEach((mesh) => {
            if (typeof mesh.rtcIso === "string" && mesh.rtcIso.trim()) {
              setLastDeviceRtcIso(mesh.rtcIso.trim());
            }

            const deviceRtcMs = parseDeviceRtcMs(mesh.rtcIso);
            if (deviceRtcMs != null) {
              setLastDataLatencyMs(Math.max(0, nowMs - deviceRtcMs));
            } else {
              setLastDataLatencyMs(null);
            }

            const flattened = [];
            mesh.ports.forEach((portRow) => {
              portRow.readings.forEach((r) => {
                flattened.push({
                  key: `${mesh.staIpv4}:${portRow.wirePort}:${r.key}`,
                  nodeIp: mesh.staIpv4,
                  meshLevel: mesh.meshLevel,
                  port: portRow.wirePort,
                  sensor: portRow.sensorName,
                  label: r.label,
                  unit: r.unit,
                  value: r.value,
                });
              });
            });

            if (flattened.length > 0) setLatestSensors(flattened);
          });
        }
      };
    };

    open();

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) {
        ws.onopen = null;
        ws.onclose = null;
        ws.onerror = null;
        ws.onmessage = null;
        ws.close();
      }
    };
  }, [url]);

  // Periodically refresh gateways from HTTP API every 10s so DB node counts and statuses stay in sync
  useEffect(() => {
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`${getHttpUrl()}/api/gateways`);
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data.gateways) && data.gateways.length > 0) {
          setGateways((prev) => {
            const merged = new Map();
            prev.forEach((g) => merged.set(g.gw_id, g));
            data.gateways.forEach((g) => {
              const existing = merged.get(g.gw_id);
              merged.set(g.gw_id, existing ? { ...existing, ...g, status: existing.status === "online" ? "online" : g.status } : g);
            });
            return Array.from(merged.values());
          });
        }
      } catch (e) {}
    }, 10000);
    return () => clearInterval(timer);
  }, []);

  const connected = wsOpen && lastDeviceAt > 0 && now - lastDeviceAt <= UNIFIED_STALE_MS;

  const nodes = useMemo(() => {
    const gwIdsOnly = new Set();
    gateways.forEach((g) => {
      if (g.gw_id) gwIdsOnly.add(String(g.gw_id).trim().toLowerCase());
    });

    const list = Array.from(registry.values())
      .filter((e) => {
        // Sensor Nodes list excludes Gateway records (<0) and Mesh Root Coordinator (0 or 1),
        // while keeping Standalone Wi-Fi nodes (meshLevel === 255 or mesh_id === "standalone").
        const isStandalone = Number(e.meshLevel) === 255 || e.mesh_id === "standalone";
        if (!isStandalone && e.meshLevel != null && Number(e.meshLevel) <= 1) return false;
        if (e.schemaVersion != null && Number(e.schemaVersion) < 0) return false;
        const idLower = String(e.id || e.ip || "").trim().toLowerCase();
        if (gwIdsOnly.has(idLower)) return false;
        return true;
      })
      .map((e) => {
        const age = now - e.lastSeenMs;
        const online = wsOpen && age < UNIFIED_STALE_MS;
        const ml = e.meshLevel != null ? Number(e.meshLevel) : null;
        const isStandalone = ml === 255 || e.mesh_id === "standalone";
        const isRoot = !isStandalone && (ml === 0 || ml === 1);

        return {
          id: e.id,
          mac: e.ip || e.id,
          name: e.name || (isStandalone ? "Wi-Fi Node" : isRoot ? "Root Node" : "Mesh Node"),
          nodeName: e.name || "",
          location: e.location ? e.location : `${e.ip} · ${e.portCount ?? 0} sensors · schema v${e.schemaVersion ?? "?"}`,
          nodeLocation: e.location || "",
          latitude: e.latitude != null ? Number(e.latitude) : null,
          longitude: e.longitude != null ? Number(e.longitude) : null,
          notes: e.notes || "",
          type: isStandalone ? "STANDALONE" : isRoot ? "ROOT" : ml != null && Number.isFinite(ml) ? `MESH L${ml}` : "MESH",
          standalone: isStandalone,
          gw_id: e.gw_id || "gw-default",
          mesh_id: e.mesh_id || "mesh-default",
          meshLevel: ml,
          schemaVersion: e.schemaVersion ?? null,
          packetLoss: typeof e.packetLoss === "number" && Number.isFinite(e.packetLoss) ? e.packetLoss : null,
          firmwareVersion: e.firmwareVersion || "0.0.0",
          b: typeof e.b === "number" && Number.isFinite(e.b) ? e.b : undefined,
          c: typeof e.c === "number" && Number.isFinite(e.c) ? e.c : undefined,
          highRate: e.highRate || null,
          runtimeErrors: Array.isArray(e.runtimeErrors) ? e.runtimeErrors : [],
          portCount: e.portCount ?? 0,
          online,
          rssi: e.parentRssi != null && e.parentRssi !== 0 ? e.parentRssi : null,
          parentRssi: e.parentRssi ?? null,
          freeHeapKb: e.freeHeapKb ?? null,
          ramUsedPct: e.ramUsedPct ?? null,
          cpuLoadPct: e.cpuLoadPct ?? null,
          uptimeS: e.uptimeS ?? null,
          ppsEnabled: e.ppsEnabled,
          ppsActive: e.ppsActive,
          ppsUpdatedAtMs: e.ppsUpdatedAtMs,
          rtcIso: e.rtcIso && e.rtcIso !== DEFAULT_RTC_ISO ? e.rtcIso : null,
          lastSeenIso: new Date(e.lastSeenMs).toISOString(),
          latencyMs: typeof e.latencyMs === "number" ? e.latencyMs : null,
          ports: Array.isArray(e.ports) ? e.ports : [],
          rawPayload: e.rawPayload && typeof e.rawPayload === "object" ? e.rawPayload : null,
          reconnectCount: typeof e.reconnectCount === "number" ? e.reconnectCount : 0,
          _source: "websocket",
        };
      });

    list.sort((a, b) => {
      const la = a.meshLevel != null ? a.meshLevel : 999;
      const lb = b.meshLevel != null ? b.meshLevel : 999;
      if (la !== lb) return la - lb;
      return String(a.id).localeCompare(String(b.id));
    });

    return list;
  }, [registry, now, wsOpen, gateways]);

  const filteredNodes = useMemo(() => {
    if (!selectedGatewayId || selectedGatewayId === "all") return nodes;
    return nodes.filter((n) => (n.gw_id || "gw-default") === selectedGatewayId);
  }, [nodes, selectedGatewayId]);

  const filteredGateways = useMemo(() => {
    if (!selectedGatewayId || selectedGatewayId === "all") return gateways;
    return gateways.filter((g) => g.gw_id === selectedGatewayId);
  }, [gateways, selectedGatewayId]);

  const filteredLatestSensors = useMemo(() => {
    const list = [];
    filteredNodes.forEach((n) => {
      if (!Array.isArray(n.ports)) return;
      n.ports.forEach((portRow) => {
        if (!Array.isArray(portRow.readings)) return;
        portRow.readings.forEach((r) => {
          list.push({
            key: `${n.id}:${portRow.wirePort}:${r.key}`,
            nodeIp: n.id,
            gw_id: n.gw_id || "gw-default",
            meshLevel: n.meshLevel,
            port: portRow.wirePort,
            sensorType: portRow.sensorType,
            sensor: portRow.sensorName,
            fieldKey: r.key,
            label: r.label,
            unit: r.unit,
            value: r.value,
            updatedAtIso: n.lastSeenIso,
          });
        });
      });
    });
    if (list.length > 0) return list;
    if (!selectedGatewayId || selectedGatewayId === "all") return latestSensors;
    const allowedIds = new Set(filteredNodes.map((n) => n.id));
    return latestSensors.filter((s) => allowedIds.has(s.nodeIp));
  }, [filteredNodes, latestSensors, selectedGatewayId]);

  const activeGatewayStatus = useMemo(() => {
    if (!selectedGatewayId || selectedGatewayId === "all") return gatewayStatus;
    return gatewayStatusByGw[selectedGatewayId] || gatewayStatus;
  }, [selectedGatewayId, gatewayStatus, gatewayStatusByGw]);

  const activeGatewaySeries = useMemo(() => {
    if (!selectedGatewayId || selectedGatewayId === "all") return gatewaySeries;
    return gatewaySeriesByGw[selectedGatewayId] || gatewaySeries;
  }, [selectedGatewayId, gatewaySeries, gatewaySeriesByGw]);

  const activeGatewayLogs = useMemo(() => {
    if (!selectedGatewayId || selectedGatewayId === "all") return gatewayLogs;
    return gatewayLogsByGw[selectedGatewayId] || gatewayLogs;
  }, [selectedGatewayId, gatewayLogs, gatewayLogsByGw]);

  const rootNodes = useMemo(() => {
    const allowedGwIds = new Set(filteredGateways.map((g) => g.gw_id));
    const list = [];
    Object.entries(rootStatusByGw).forEach(([gwId, rs]) => {
      if (!rs || !rs.mac) return;
      if (selectedGatewayId && selectedGatewayId !== "all" && gwId !== selectedGatewayId) return;
      if (allowedGwIds.size > 0 && !allowedGwIds.has(gwId)) return;
      const age = now - (rs.receivedAtMs || 0);
      const online = wsOpen && age < 15_000;
      list.push({
        ...rs,
        id: rs.mac,
        ip: rs.mac,
        name: "Mesh Root Coordinator",
        type: "ROOT",
        online,
      });
    });
    return list.sort((a, b) => a.gw_id.localeCompare(b.gw_id));
  }, [rootStatusByGw, filteredGateways, selectedGatewayId, now, wsOpen]);

  const activeRootStatus = useMemo(() => {
    if (selectedGatewayId && selectedGatewayId !== "all") {
      return rootNodes.find((r) => r.gw_id === selectedGatewayId) || null;
    }
    return rootNodes[0] || null;
  }, [rootNodes, selectedGatewayId]);

  const nodeStats = useMemo(() => {
    let online = 0;
    let offline = 0;
    filteredNodes.forEach((n) => {
      if (n.online) online += 1;
      else offline += 1;
    });
    return { online, offline, total: online + offline };
  }, [filteredNodes]);

  const updateGatewayMeta = async (gwId, meta) => {
    try {
      const res = await fetch(`${getHttpUrl()}/api/gateways/${encodeURIComponent(gwId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(meta),
      });
      if (res.ok) {
        setGateways((prev) =>
          prev.map((g) => (g.gw_id === gwId ? { ...g, ...meta } : g))
        );
        return true;
      }
    } catch (e) {
      console.error("updateGatewayMeta failed:", e);
    }
    return false;
  };

  const updateNodeMeta = async (mac, meta) => {
    try {
      const res = await fetch(`${getHttpUrl()}/api/nodes/${encodeURIComponent(mac)}/meta`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(meta),
      });
      if (res.ok) {
        setRegistry((prev) => {
          const next = new Map(prev);
          const existing = next.get(mac);
          if (existing) {
            next.set(mac, {
              ...existing,
              name: meta.name !== undefined ? meta.name : existing.name,
              location: meta.location !== undefined ? meta.location : existing.location,
              latitude: meta.latitude !== undefined && meta.latitude !== null && meta.latitude !== "" ? Number(meta.latitude) : existing.latitude,
              longitude: meta.longitude !== undefined && meta.longitude !== null && meta.longitude !== "" ? Number(meta.longitude) : existing.longitude,
              notes: meta.notes !== undefined ? meta.notes : existing.notes,
            });
          }
          return next;
        });
        return true;
      }
    } catch (e) {
      console.error("updateNodeMeta failed:", e);
    }
    return false;
  };

  const deleteNodes = async (macs = []) => {
    try {
      const list = Array.isArray(macs) ? macs : [macs];
      if (list.length === 0) return false;

      // Optimistically remove from local registry
      const set = new Set(list);
      setRegistry((prev) => {
        const next = new Map(prev);
        set.forEach((m) => next.delete(m));
        return next;
      });

      const res = await fetch(`${getHttpUrl()}/api/nodes`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ macs: list }),
      });
      return res.ok;
    } catch (e) {
      console.error("deleteNodes failed:", e);
      return false;
    }
  };

  const deleteGateway = async (gwId) => {
    try {
      if (!gwId) return false;
      // Optimistically remove
      setGateways((prev) => prev.filter((g) => g.gw_id !== gwId));
      setRegistry((prev) => {
        const next = new Map(prev);
        for (const [key, node] of next.entries()) {
          if (node.gw_id === gwId) next.delete(key);
        }
        return next;
      });

      const res = await fetch(`${getHttpUrl()}/api/gateways/${encodeURIComponent(gwId)}`, {
        method: "DELETE",
      });
      return res.ok;
    } catch (e) {
      console.error("deleteGateway failed:", e);
      return false;
    }
  };

  const deleteGateways = async (gwIds = []) => {
    try {
      const list = Array.isArray(gwIds) ? gwIds : [gwIds];
      if (list.length === 0) return false;
      const set = new Set(list);
      setGateways((prev) => prev.filter((g) => !set.has(g.gw_id)));
      setRegistry((prev) => {
        const next = new Map(prev);
        for (const [key, node] of next.entries()) {
          if (set.has(node.gw_id)) next.delete(key);
        }
        return next;
      });

      const res = await fetch(`${getHttpUrl()}/api/gateways`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gw_ids: list }),
      });
      return res.ok;
    } catch (e) {
      console.error("deleteGateways failed:", e);
      return false;
    }
  };

  const throughput = useMemo(() => {
    const labels = throughputSeries.map((p) =>
      new Date(p.sec * 1000).toLocaleTimeString([], { hour12: false, minute: "2-digit", second: "2-digit" })
    );
    const bytesPerSec = throughputSeries.map((p) => p.bytes);
    const kbps = throughputSeries.map((p) => Number(((p.bytes * 8) / 1000).toFixed(2)));
    const currentBytes = bytesPerSec[bytesPerSec.length - 1] || 0;
    const avgBytes = bytesPerSec.length > 0 ? Math.round(bytesPerSec.reduce((a, b) => a + b, 0) / bytesPerSec.length) : 0;

    return {
      labels,
      kbps,
      currentBytesPerSec: currentBytes,
      averageBytesPerSec: avgBytes,
    };
  }, [throughputSeries]);

  const alerts = useMemo(() => {
    const items = [];
    const sixHourBucket = Math.floor(now / (6 * 60 * 60 * 1000));
    const seenSdKeys = new Set();

    filteredNodes.forEach((n) => {
      if (!n.online) {
        const message = `No telemetry received within ${Math.round(UNIFIED_STALE_MS / 1000)}s`;
        const id = `offline-${n.id}`;
        items.push({
          id,
          alertKey: `${id}::${message}`,
          nodeId: n.id,
          nodeName: n.name || n.id,
          mac: n.mac,
          gw_id: n.gw_id || "gw-default",
          severity: "error",
          type: "Node Offline",
          message,
        });
      }
      if (Array.isArray(n.runtimeErrors) && n.runtimeErrors.length > 0) {
        const message = `${n.runtimeErrors.length} error code(s): ${n.runtimeErrors.slice(0, 3).join(", ")}`;
        const id = `err-${n.id}`;
        items.push({
          id,
          alertKey: `${id}::${message}`,
          nodeId: n.id,
          nodeName: n.name || n.id,
          mac: n.mac,
          gw_id: n.gw_id || "gw-default",
          severity: "warning",
          type: "Runtime Error",
          message,
        });
      }
      if (typeof n.packetLoss === "number" && n.packetLoss > 5) {
        const message = `Packet loss at ${n.packetLoss.toFixed(1)}%`;
        const id = `loss-${n.id}`;
        items.push({
          id,
          alertKey: `${id}::${message}`,
          nodeId: n.id,
          nodeName: n.name || n.id,
          mac: n.mac,
          gw_id: n.gw_id || "gw-default",
          severity: n.packetLoss > 20 ? "error" : "warning",
          type: "Packet Loss",
          message,
        });
      }

      const macKey = String(n.mac || n.id || "").trim().toUpperCase();
      const sdInfo = nodeSdStates[macKey];
      const sdKey = `node:${macKey}`;
      const serverAlert = sdCapacityAlerts[sdKey];
      const hasSdErr =
        Array.isArray(n.runtimeErrors) &&
        n.runtimeErrors.some((e) => {
          const c = String(e || "").trim().toUpperCase();
          return c === "0X5053" || c === "0X5054";
        });
      const usedPct =
        sdInfo?.used_pct != null
          ? Number(sdInfo.used_pct)
          : serverAlert?.used_pct != null
            ? Number(serverAlert.used_pct)
            : hasSdErr
              ? 80
              : 0;
      const isAtCap80 =
        usedPct >= 80 ||
        sdInfo?.state === "low" ||
        sdInfo?.state === "full" ||
        Boolean(serverAlert) ||
        hasSdErr;
      if (isAtCap80 && macKey) {
        seenSdKeys.add(sdKey);
        const cycle = serverAlert?.notify_count ?? sixHourBucket;
        const message = `SD memory at ${usedPct}% (>=80% ring-buffer cap — reminder every 6h)`;
        items.push({
          id: `sd-cap-${macKey}`,
          alertKey: `sd-cap-${macKey}::cycle-${cycle}`,
          scope: "node",
          nodeId: n.id,
          nodeName: n.name || n.id,
          mac: n.mac || macKey,
          gw_id: n.gw_id || "gw-default",
          severity: "error",
          type: "SD Memory >= 80%",
          usedPct,
          message,
        });
      }
    });

    // Gateway SD >= 80% alerts (repeats every 6 hours while at >= 80%)
    Object.entries(gatewayStatusByGw || {}).forEach(([gwKey, gwSt]) => {
      if (!gwSt) return;
      if (selectedGatewayId && selectedGatewayId !== "all" && gwKey !== selectedGatewayId) return;
      const sdKey = `gateway:${gwKey}`;
      const serverAlert = sdCapacityAlerts[sdKey];
      const usedPct =
        gwSt.sdUsedPct != null
          ? Number(gwSt.sdUsedPct)
          : serverAlert?.used_pct != null
            ? Number(serverAlert.used_pct)
            : 0;
      const isAtCap80 =
        usedPct >= 80 ||
        gwSt.sdState === "low" ||
        gwSt.sdState === "full" ||
        Boolean(serverAlert);
      if (isAtCap80) {
        seenSdKeys.add(sdKey);
        const cycle = serverAlert?.notify_count ?? sixHourBucket;
        items.push({
          id: `sd-cap-gw-${gwKey}`,
          alertKey: `sd-cap-gw-${gwKey}::cycle-${cycle}`,
          scope: "gateway",
          nodeId: null,
          nodeName: gwSt.name || gwKey,
          mac: gwSt.mac || "",
          gw_id: gwKey,
          severity: "error",
          type: "Gateway SD >= 80%",
          usedPct,
          message: `Gateway SD memory at ${usedPct}% (>=80% ring-buffer cap — reminder every 6h)`,
        });
      }
    });

    // Include any server-pushed sd_capacity_alert not already matched above
    Object.values(sdCapacityAlerts || {}).forEach((a) => {
      if (!a || !a.key || seenSdKeys.has(a.key)) return;
      if (selectedGatewayId && selectedGatewayId !== "all" && a.gw_id && a.gw_id !== selectedGatewayId) return;
      const cycle = a.notify_count ?? sixHourBucket;
      items.push({
        id: `sd-cap-${a.key}`,
        alertKey: `sd-cap-${a.key}::cycle-${cycle}`,
        scope: a.scope || "node",
        nodeId: a.scope === "node" ? a.mac : null,
        nodeName: a.scope === "gateway" ? a.gw_id : a.mac,
        mac: a.mac || "",
        gw_id: a.gw_id || "gw-default",
        severity: "error",
        type: a.scope === "gateway" ? "Gateway SD >= 80%" : "SD Memory >= 80%",
        usedPct: Number(a.used_pct ?? 80),
        message: `SD memory at ${a.used_pct ?? 80}% (>=80% ring-buffer cap — reminder every 6h)`,
      });
    });

    return items.map((item) => ({
      ...item,
      unread: !readAlertKeys.has(item.alertKey),
    }));
  }, [filteredNodes, gatewayStatusByGw, selectedGatewayId, nodeSdStates, sdCapacityAlerts, now, readAlertKeys]);

  const unreadAlertCount = useMemo(
    () => alerts.reduce((acc, a) => acc + (a.unread ? 1 : 0), 0),
    [alerts]
  );

  const markAlertsAsRead = (keysToMark = []) => {
    if (!Array.isArray(keysToMark) || keysToMark.length === 0) return;
    setReadAlertKeys((prev) => {
      let changed = false;
      const next = new Set(prev);
      keysToMark.forEach((k) => {
        if (k && !next.has(k)) {
          next.add(k);
          changed = true;
        }
      });
      if (!changed) return prev;
      try {
        window.localStorage.setItem("msems_read_alert_keys", JSON.stringify(Array.from(next).slice(-300)));
      } catch {}
      return next;
    });
  };

  const markAllAlertsRead = () => {
    markAlertsAsRead(alerts.map((a) => a.alertKey));
  };

  const value = useMemo(
    () => ({
      wsOpen,
      wsConnected: wsOpen,
      connected,
      alerts,
      unreadAlertCount,
      markAlertsAsRead,
      markAllAlertsRead,
      nodeStats,
      gatewayStatus: activeGatewayStatus,
      gatewaySeries: activeGatewaySeries,
      gatewayLogs: activeGatewayLogs,
      gatewayStatusByGw,
      rootStatus: activeRootStatus,
      rootStatusByGw,
      rootNodes,
      deviceInfo,
      latestSensors: filteredLatestSensors,
      allLatestSensors: latestSensors,
      throughput,
      lastUpdateIso,
      lastDeviceRtcIso,
      lastDataLatencyMs,
      debugLogs,
      nodes,
      filteredNodes,
      gateways,
      filteredGateways,
      setGateways,
      selectedGatewayId,
      setSelectedGatewayId,
      updateGatewayMeta,
      updateNodeMeta,
      deleteNodes,
      deleteGateway,
      deleteGateways,
      registrySize: registry.size,
      serverMetrics,
      serverMetricsSeries,
      sendTimeSync,
      sendMessage,
      subscribeBurst,
      subscribeSdEvents,
      nodePowerStates,
      nodeActuatorStates,
      nodeFreqStates,
      nodeSdStates,
      meshPairStates,
      sdCapacityAlerts,
      latestSdCapNotification,
      dismissSdCapNotification,
      sensorCatalog,
      sensorCatalogVersion,
    }),
    [
      wsOpen,
      connected,
      alerts,
      unreadAlertCount,
      nodeStats,
      activeGatewayStatus,
      activeGatewaySeries,
      activeGatewayLogs,
      gatewayStatusByGw,
      activeRootStatus,
      rootStatusByGw,
      rootNodes,
      deviceInfo,
      filteredLatestSensors,
      latestSensors,
      throughput,
      lastUpdateIso,
      lastDeviceRtcIso,
      lastDataLatencyMs,
      debugLogs,
      nodes,
      filteredNodes,
      gateways,
      filteredGateways,
      selectedGatewayId,
      registry,
      serverMetrics,
      serverMetricsSeries,
      nodePowerStates,
      nodeActuatorStates,
      nodeFreqStates,
      nodeSdStates,
      meshPairStates,
      sdCapacityAlerts,
      latestSdCapNotification,
      sensorCatalog,
      sensorCatalogVersion,
    ]
  );

  return <MeshRealtimeContext.Provider value={value}>{children}</MeshRealtimeContext.Provider>;
}

export function useMeshRealtime() {
  const ctx = useContext(MeshRealtimeContext);
  if (!ctx) throw new Error("useMeshRealtime must be used within MeshRealtimeProvider");
  return ctx;
}
