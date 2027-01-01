const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const os = require("os");
const multer = require("multer");
const { WebSocket, WebSocketServer } = require("ws");
const si = require("systeminformation");
const express = require("express");
const cors = require("cors");
const http = require("http");
const swaggerUi = require("swagger-ui-express");
const swaggerJsdoc = require("swagger-jsdoc");
const multicastDns = require("multicast-dns");


const PORT = Number(process.env.WS_PORT || process.env.PORT || 9090);
const HOST = process.env.WS_HOST || "0.0.0.0";
const MDNS_HOSTNAME = (process.env.MDNS_HOSTNAME || "systemmsems").replace(/\.local$/i, "");
const mdnsResponders = [];
let mdnsAnnounceTimer = null;

function isLikelyVirtualOrLinkLocal(name, address = "") {
  if (/^169\.254\./.test(address)) return true;
  return /virtualbox|vmware|vethernet|hyper-?v|wsl|docker|npcap|zerotier|tailscale|nordvpn|hamachi|sunlogin|openvpn|wireguard|tap-?windows|bluetooth|local area connection\*/i.test(
    name
  );
}

function getLanInterfaces() {
  const all = listIPv4Addresses();
  const realLan = all.filter((x) => !isLikelyVirtualOrLinkLocal(x.name, x.address));
  // Prefer Wi-Fi & Ethernet first
  realLan.sort((a, b) => {
    const score = (n) => (/wi-?fi|wlan/i.test(n) ? 0 : /ethernet/i.test(n) ? 1 : 2);
    return score(a.name) - score(b.name);
  });
  return realLan.length > 0 ? realLan : all;
}

function startMdns(port) {
  stopMdns();
  const fqdn = `${MDNS_HOSTNAME}.local`;
  const fqdnLower = fqdn.toLowerCase();
  const svcType = "_http._tcp.local";
  const svcInstance = `System MSEMS WebSocket.${svcType}`;
  const lanIfaces = getLanInterfaces();

  if (lanIfaces.length === 0) {
    console.warn(`[mDNS] No IPv4 interface found to advertise ${fqdn}`);
    return;
  }

  const buildResponse = (ip, includeService = false) => {
    const answers = [
      {
        name: fqdn,
        type: "A",
        ttl: 120,
        flush: true,
        data: ip,
      },
    ];
    if (includeService) {
      answers.push(
        { name: svcType, type: "PTR", ttl: 120, data: svcInstance },
        {
          name: svcInstance,
          type: "SRV",
          ttl: 120,
          flush: true,
          data: { port, weight: 0, priority: 0, target: fqdn },
        },
        {
          name: svcInstance,
          type: "TXT",
          ttl: 120,
          flush: true,
          data: ["service=websocket", "path=/ws"],
        }
      );
    }
    return { answers };
  };

  lanIfaces.forEach(({ name, address }) => {
    try {
      const responder = multicastDns({
        interface: address,
        reuseAddr: true,
        loopback: true,
      });

      responder.on("query", (query, rinfo) => {
        if (!query || !Array.isArray(query.questions)) return;
        let wantsHost = false;
        let wantsService = false;
        for (const q of query.questions) {
          const qName = String(q.name || "").toLowerCase();
          if (qName === fqdnLower && (q.type === "A" || q.type === "ANY")) {
            wantsHost = true;
          } else if (
            (qName === svcType || qName === svcInstance.toLowerCase()) &&
            (q.type === "PTR" || q.type === "SRV" || q.type === "TXT" || q.type === "ANY")
          ) {
            wantsService = true;
          }
        }
        if (wantsHost || wantsService) {
          responder.respond(buildResponse(address, wantsService), rinfo);
        }
      });

      responder.on("error", (err) => {
        console.warn(`[mDNS] Error on ${name} (${address}):`, err.message);
      });
      responder.on("warning", () => {
        // Ignore malformed third-party mDNS packets on LAN
      });

      mdnsResponders.push({ responder, name, address });
      // Proactive announcement
      setTimeout(() => {
        try {
          responder.respond(buildResponse(address, true));
        } catch {}
      }, 300);

      console.log(`[mDNS] Advertising ${fqdn} -> ${address} [${name}] (ws://${fqdn}:${port}/ws)`);
    } catch (err) {
      console.warn(`[mDNS] Failed to bind ${name} (${address}):`, err.message);
    }
  });

  if (mdnsResponders.length > 0) {
    mdnsAnnounceTimer = setInterval(() => {
      mdnsResponders.forEach(({ responder, address }) => {
        try {
          responder.respond(buildResponse(address, false));
        } catch {}
      });
    }, 30000);
  }
}

function stopMdns() {
  if (mdnsAnnounceTimer) {
    clearInterval(mdnsAnnounceTimer);
    mdnsAnnounceTimer = null;
  }
  while (mdnsResponders.length > 0) {
    const item = mdnsResponders.pop();
    try {
      item.responder.destroy();
    } catch {}
  }
}

function clientIpPretty(ip) {
  if (typeof ip !== "string") return ip;
  const m = ip.match(/^::ffff:(.+)$/);
  return m ? m[1] : ip;
}

/** IPv4 không loopback — kèm tên interface để phân biệt Wi‑Fi / adapter ảo */
function listIPv4Addresses() {
  const nets = os.networkInterfaces();
  const out = [];
  for (const name of Object.keys(nets)) {
    const addrs = nets[name];
    if (!addrs) continue;
    for (const net of addrs) {
      const fam = net.family;
      const isIPv4 = fam === "IPv4" || fam === 4;
      if (!isIPv4 || net.internal) continue;
      out.push({ name, address: net.address });
    }
  }
  return out;
}

function isLikelyVirtualAdapter(name) {
  return isLikelyVirtualOrLinkLocal(name, "");
}

function logMachineLanHint(port) {
  const all = listIPv4Addresses();
  const likelyLan = getLanInterfaces();
  
  const lanIp = likelyLan.length > 0 ? likelyLan[0].address : "192.168.x.x";

  console.log("\n  You can now view \x1b[1mdashboard-ws-server API Docs\x1b[0m in the browser.\n");
  console.log(`    \x1b[1mLocal:\x1b[0m            http://localhost:${port}/api-docs`);
  console.log(`    \x1b[1mOn Your Network:\x1b[0m  http://${lanIp}:${port}/api-docs\n`);

  console.log("  WebSocket Server is also running:");
  console.log(`    \x1b[1mLocal:\x1b[0m            ws://localhost:${port}`);
  console.log(`    \x1b[1mOn Your Network:\x1b[0m  ws://${lanIp}:${port}\n`);

  if (all.length > 0) {
    console.log("  Available IPv4 addresses (all):");
    all.forEach(({ name, address }) => {
      const tag = isLikelyVirtualAdapter(name) ? " (virtual)" : "";
      console.log(`    - ${address} [${name}]${tag}`);
    });
    console.log("\n");
  }
}

function getServerNetworkInfo() {
  const nets = os.networkInterfaces();
  const rows = [];
  for (const name of Object.keys(nets)) {
    const addrs = nets[name];
    if (!addrs) continue;
    for (const net of addrs) {
      const fam = net.family;
      const isIPv4 = fam === "IPv4" || fam === 4;
      if (!isIPv4 || net.internal) continue;
      rows.push({
        adapter: name,
        ip: net.address,
        mac: net.mac || "",
      });
    }
  }
  const preferred = rows.find((x) => !isLikelyVirtualAdapter(x.adapter)) || rows[0] || null;
  return preferred;
}

function decodeHexUtf8(hex) {
  if (typeof hex !== "string") return "";
  const clean = hex.trim().replace(/\s+/g, "");
  if (!clean || clean.length % 2 !== 0 || /[^0-9a-f]/i.test(clean)) return "";
  try {
    return Buffer.from(clean, "hex").toString("utf8");
  } catch {
    return "";
  }
}

const DEFAULT_SENSOR_CATALOG = [
  {
    sensor_type: 0,
    name: "SENSOR_BME280",
    display_name: "BME280",
    read_freq_hz: 1.0,
    fields: [
      { key: "temp_C", label: "Temperature", unit: "°C" },
      { key: "pressure_hPa", label: "Pressure", unit: "hPa" },
      { key: "humidity_RH", label: "Humidity", unit: "%" },
    ],
  },
  {
    sensor_type: 1,
    name: "SENSOR_MHZ14A",
    display_name: "MH-Z14A",
    read_freq_hz: 0.5,
    fields: [
      { key: "co2_ppm", label: "CO2", unit: "ppm" },
      { key: "temp_C", label: "Temperature", unit: "°C" },
    ],
  },
  {
    sensor_type: 2,
    name: "SENSOR_PMS7003",
    display_name: "PMS7003",
    read_freq_hz: 1.0,
    fields: [
      { key: "pm1_0_ugm3", label: "PM1.0", unit: "ug/m3" },
      { key: "pm2_5_ugm3", label: "PM2.5", unit: "ug/m3" },
      { key: "pm10_ugm3", label: "PM10", unit: "ug/m3" },
    ],
  },
  {
    sensor_type: 3,
    name: "SENSOR_DHT22",
    display_name: "DHT22",
    read_freq_hz: 0.5,
    fields: [
      { key: "temp_C", label: "Temperature", unit: "°C" },
      { key: "humidity_RH", label: "Humidity", unit: "%" },
    ],
  },
  {
    sensor_type: 4,
    name: "SENSOR_AHT10",
    display_name: "AHT10",
    read_freq_hz: 1.0,
    fields: [
      { key: "temp_C", label: "Temperature", unit: "°C" },
      { key: "humidity_RH", label: "Humidity", unit: "%" },
    ],
  },
  {
    sensor_type: 5,
    name: "SENSOR_DHT11",
    display_name: "DHT11",
    read_freq_hz: 0.5,
    fields: [
      { key: "temp_C", label: "Temperature", unit: "°C" },
      { key: "humidity_RH", label: "Humidity", unit: "%" },
    ],
  },
  {
    sensor_type: 6,
    name: "SENSOR_HTU21D",
    display_name: "HTU21D",
    read_freq_hz: 1.0,
    fields: [
      { key: "temp_C", label: "Temperature", unit: "°C" },
      { key: "humidity_RH", label: "Humidity", unit: "%" },
    ],
  },
  {
    sensor_type: 7,
    name: "SENSOR_MPU9250",
    display_name: "MPU9250",
    read_freq_hz: 1.0,
    fields: [
      { key: "accel_x", label: "Accel X", unit: "g" },
      { key: "accel_y", label: "Accel Y", unit: "g" },
      { key: "accel_z", label: "Accel Z", unit: "g" },
      { key: "gyro_mag", label: "Gyro Mag", unit: "dps" },
      { key: "temp_C", label: "Temperature", unit: "°C" },
    ],
  },
];

const SENSOR_TYPE_NAMES = {};
const SENSOR_VALUE_FIELD_NAMES = {};
const sensorCatalogMap = new Map();
const pendingSchemaQueries = new Map();
const nodeFreqStates = new Map();
const desiredNodeFreqConfigs = new Map();
const lastFreqResyncAt = new Map();
const FREQ_RESYNC_COOLDOWN_MS = 5000;
const nodeSdStates = new Map();

function recordDesiredNodeFreq(cmd) {
  if (!cmd || cmd.type !== "set_mode") return;
  if (String(cmd.action || "").toLowerCase() === "get") return;
  if (cmd.stress_test === true) return;
  const rawTarget = String(cmd.target || cmd.targetMac || cmd.mac || "").trim().toUpperCase();
  if (!rawTarget || rawTarget === "ALL") return;

  const prev = desiredNodeFreqConfigs.get(rawTarget) || {
    port_freqs: [1, 1, 1],
    port_read_freqs: [null, null, null],
  };
  const nextPortFreqs = Array.isArray(prev.port_freqs) ? [...prev.port_freqs] : [1, 1, 1];
  const nextPortRead = Array.isArray(prev.port_read_freqs) ? [...prev.port_read_freqs] : [null, null, null];

  if (Array.isArray(cmd.port_freqs) && cmd.port_freqs.length >= 3) {
    for (let i = 0; i < 3; i++) {
      const v = Math.round(Number(cmd.port_freqs[i]));
      if (Number.isFinite(v) && v >= 0 && v <= 10000) nextPortFreqs[i] = v;
    }
  } else if (cmd.freq_hz !== undefined && Number.isFinite(Number(cmd.freq_hz))) {
    const hz = Math.max(0, Math.min(10000, Math.round(Number(cmd.freq_hz))));
    const reqPort = Number(cmd.port);
    if (Number.isInteger(reqPort) && reqPort >= 1 && reqPort <= 3) {
      nextPortFreqs[reqPort - 1] = hz;
    } else {
      nextPortFreqs[0] = hz;
      nextPortFreqs[1] = hz;
      nextPortFreqs[2] = hz;
    }
  }

  if (cmd.read_freq_hz !== undefined && Number.isFinite(Number(cmd.read_freq_hz))) {
    const rhz = Number(Number(cmd.read_freq_hz).toFixed(2));
    const reqPort = Number(cmd.port);
    if (Number.isInteger(reqPort) && reqPort >= 1 && reqPort <= 3) {
      nextPortRead[reqPort - 1] = rhz;
    } else {
      nextPortRead[0] = rhz;
      nextPortRead[1] = rhz;
      nextPortRead[2] = rhz;
    }
  }

  desiredNodeFreqConfigs.set(rawTarget, {
    port_freqs: nextPortFreqs,
    port_read_freqs: nextPortRead,
    gw_id: String(cmd.gw_id || prev.gw_id || "").trim(),
    updatedAtMs: Date.now(),
  });
}

function handleIncomingNodeFreqStatus(parsed, state, ws) {
  const macKey = String(parsed.mac || parsed.target || "").trim().toUpperCase();
  if (!macKey) return;
  const normalized = {
    ...parsed,
    mac: macKey,
    gw_id: parsed.gw_id || state?.gwId || "gw-default",
    updatedAtIso: new Date().toISOString(),
  };
  nodeFreqStates.set(macKey, normalized);
  const pfText = Array.isArray(parsed.port_freqs)
    ? ` ports=[${parsed.port_freqs.join(",")}]Hz`
    : "";
  console.log(
    `[node-freq] Updated send freq for ${macKey}: ${parsed.freq_hz} Hz${pfText} (stress=${Boolean(parsed.stress_test)}, nvs=${parsed.nvs_saved !== false})`
  );

  const desired = desiredNodeFreqConfigs.get(macKey);
  if (parsed.nvs_saved === false && desired && Array.isArray(desired.port_freqs)) {
    const curPf = Array.isArray(parsed.port_freqs) && parsed.port_freqs.length >= 3
      ? parsed.port_freqs.map((v) => Math.round(Number(v)))
      : [Number(parsed.freq_hz || 1), Number(parsed.freq_hz || 1), Number(parsed.freq_hz || 1)];
    const mismatch = desired.port_freqs.some((v, idx) => v !== curPf[idx]);
    const nowMs = Date.now();
    const lastSync = lastFreqResyncAt.get(macKey) || 0;
    if (mismatch && nowMs - lastSync >= FREQ_RESYNC_COOLDOWN_MS) {
      lastFreqResyncAt.set(macKey, nowMs);
      const syncCmd = {
        type: "set_mode",
        target: macKey,
        port_freqs: desired.port_freqs,
        stress_test: false,
        timestamp: Math.floor(nowMs / 1000),
      };
      const targetGw = normalized.gw_id || desired.gw_id || "";
      if (targetGw && targetGw !== "all") {
        sendToDeviceClients(syncCmd, targetGw);
      } else {
        broadcast(syncCmd, null);
      }
      console.log(
        `[node-freq] Auto-resynced desired port_freqs=[${desired.port_freqs.join(",")}]Hz to freshly booted node ${macKey}`
      );
    }
  } else if (Array.isArray(parsed.port_freqs) && parsed.port_freqs.length >= 3 && !parsed.stress_test) {
    // Keep server desired config aligned when Node reports its own NVS/OLED-modified frequencies
    desiredNodeFreqConfigs.set(macKey, {
      port_freqs: parsed.port_freqs.slice(0, 3).map((v) => Math.round(Number(v))),
      port_read_freqs: Array.isArray(parsed.port_read_freqs)
        ? parsed.port_read_freqs.slice(0, 3).map((v) => (Number.isFinite(Number(v)) ? Number(v) : null))
        : [null, null, null],
      gw_id: normalized.gw_id,
      updatedAtMs: Date.now(),
    });
  }

  if (ws) {
    broadcastToDashboards(normalized, ws);
  }
}
const gatewayPairStates = new Map();
const sdCapAlertState = new Map();
const SD_CAP_ALERT_THRESHOLD_PCT = 80;
const SD_CAP_ALERT_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
const SCHEMA_QUERY_COOLDOWN_MS = 15000;

function evaluateSdCapacityAlert({
  scope,
  gwId = "",
  mac = "",
  usedPct = null,
  state = "",
  totalKb = null,
  freeKb = null,
  sourceWs = null,
}) {
  const normScope = scope === "node" ? "node" : "gateway";
  const normMac = String(mac || "").trim().toUpperCase();
  const normGwId = String(gwId || "gw-default").trim() || "gw-default";
  const key = normScope === "node" ? `node:${normMac}` : `gateway:${normGwId}`;
  if (normScope === "node" && !normMac) return;

  const stLower = String(state || "").toLowerCase();
  const pctNum = usedPct != null && Number.isFinite(Number(usedPct)) ? Number(usedPct) : null;
  const isAtCap =
    (pctNum != null && pctNum >= SD_CAP_ALERT_THRESHOLD_PCT) ||
    stLower === "low" ||
    stLower === "full";

  const nowMs = Date.now();
  if (isAtCap) {
    const prev = sdCapAlertState.get(key);
    const shouldNotify = !prev || nowMs - prev.lastNotifiedMs >= SD_CAP_ALERT_INTERVAL_MS;
    const entry = {
      key,
      scope: normScope,
      gw_id: normGwId,
      mac: normMac,
      used_pct: pctNum != null ? pctNum : (prev?.used_pct ?? SD_CAP_ALERT_THRESHOLD_PCT),
      total_kb: totalKb != null ? Number(totalKb) : (prev?.total_kb ?? 0),
      free_kb: freeKb != null ? Number(freeKb) : (prev?.free_kb ?? 0),
      state: stLower || prev?.state || "low",
      threshold_pct: SD_CAP_ALERT_THRESHOLD_PCT,
      interval_hours: 6,
      lastNotifiedMs: shouldNotify ? nowMs : prev.lastNotifiedMs,
      notify_count: shouldNotify ? (prev ? prev.notify_count + 1 : 1) : prev.notify_count,
      ts_iso: new Date(nowMs).toISOString(),
    };
    sdCapAlertState.set(key, entry);
    if (shouldNotify) {
      console.log(
        `[sd-alert] ${key} reached ${entry.used_pct}% (>=${SD_CAP_ALERT_THRESHOLD_PCT}%) -> alert #${entry.notify_count} (repeats every 6h)`
      );
      broadcastToDashboards({ type: "sd_capacity_alert", ...entry }, sourceWs);
    }
  } else if (
    (pctNum != null && pctNum < SD_CAP_ALERT_THRESHOLD_PCT - 5) ||
    stLower === "ejected"
  ) {
    if (sdCapAlertState.has(key)) {
      sdCapAlertState.delete(key);
      broadcastToDashboards(
        { type: "sd_capacity_alert_clear", key, scope: normScope, gw_id: normGwId, mac: normMac },
        sourceWs
      );
    }
  }
}
let sensorCatalogLoaded = false;
let sensorCatalogLoadPromise = null;

async function ensureSensorCatalogLoaded() {
  if (sensorCatalogLoaded) return getSensorCatalogList();
  if (sensorCatalogLoadPromise) return sensorCatalogLoadPromise;
  sensorCatalogLoadPromise = (async () => {
    try {
      await store.connect();
      if (typeof store.getSensorCatalog === "function") {
        const savedCatalog = await store.getSensorCatalog();
        const savedTypes = new Set(savedCatalog.map((s) => s.sensor_type));
        for (const def of DEFAULT_SENSOR_CATALOG) {
          if (!savedTypes.has(def.sensor_type)) {
            await store.upsertSensorSchema(def);
          }
        }
        const fullCatalog = await store.getSensorCatalog();
        fullCatalog.forEach((item) => applySensorSchemaToMemory(item));
        sensorCatalogLoaded = true;
        console.log(`[sensor-catalog] Loaded ${fullCatalog.length} sensor schemas from SQLite`);
      }
    } catch (err) {
      console.error("[sensor-catalog] Failed to load catalog from SQLite:", err.message);
    } finally {
      sensorCatalogLoadPromise = null;
    }
    return getSensorCatalogList();
  })();
  return sensorCatalogLoadPromise;
}

function normalizeSensorSchemaPayload(raw) {
  if (!raw || typeof raw !== "object") return null;
  const sensorType = Number(raw.sensor_type ?? raw.sensorType);
  if (!Number.isInteger(sensorType) || sensorType < 0) return null;

  const displayName = String(raw.display_name || raw.displayName || raw.name || `Sensor #${sensorType}`).trim();
  let name = String(raw.name || "").trim();
  if (!name) {
    const slug = displayName.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") || `TYPE_${sensorType}`;
    name = slug.startsWith("SENSOR_") ? slug : `SENSOR_${slug}`;
  }
  const readFreqRaw = Number(raw.read_freq_hz ?? raw.readFreqHz);
  const readFreqHz = Number.isFinite(readFreqRaw) && readFreqRaw > 0 ? readFreqRaw : 1.0;

  const rawFields = Array.isArray(raw.fields) ? raw.fields : [];
  const fields = rawFields.map((f, idx) => {
    const label = String(f?.label || f?.key || `Value ${idx}`).trim() || `Value ${idx}`;
    const key = String(f?.key || "").trim() || `v${idx}`;
    const unit = String(f?.unit ?? "").trim();
    return { key, label, unit };
  });

  return {
    sensor_type: sensorType,
    name,
    display_name: displayName,
    read_freq_hz: readFreqHz,
    fields,
    updated_at: raw.updated_at || new Date().toISOString(),
  };
}

function applySensorSchemaToMemory(entry) {
  const normalized = normalizeSensorSchemaPayload(entry);
  if (!normalized) return null;
  sensorCatalogMap.set(normalized.sensor_type, normalized);
  SENSOR_TYPE_NAMES[normalized.sensor_type] = normalized.name;
  SENSOR_VALUE_FIELD_NAMES[normalized.sensor_type] = normalized.fields.map((f, idx) => f.key || `v${idx}`);
  return normalized;
}

function getSensorCatalogList() {
  return Array.from(sensorCatalogMap.values()).sort((a, b) => a.sensor_type - b.sensor_type);
}

DEFAULT_SENSOR_CATALOG.forEach((item) => applySensorSchemaToMemory(item));

function maybeQueryUnknownSensors(pkt, ws, remoteIp = "") {
  if (!pkt || !Array.isArray(pkt.p) || !ws || ws.readyState !== 1) return;
  const now = Date.now();
  for (const row of pkt.p) {
    if (!Array.isArray(row) || row.length < 2) continue;
    const sensorType = Number(row[1]);
    if (!Number.isInteger(sensorType) || sensorType < 0) continue;
    if (sensorCatalogMap.has(sensorType)) continue;
    const lastQueried = pendingSchemaQueries.get(sensorType) || 0;
    if (now - lastQueried < SCHEMA_QUERY_COOLDOWN_MS) continue;
    pendingSchemaQueries.set(sensorType, now);
    const queryMsg = { type: "sensor_schema_query", sensor_type: sensorType };
    try {
      ws.send(JSON.stringify(queryMsg));
      console.log(
        `[sensor-catalog] Unknown sensor_type=${sensorType} from ${remoteIp || "gateway"} -> sent sensor_schema_query`
      );
    } catch (err) {
      console.error("[sensor-catalog] Failed to send sensor_schema_query:", err.message);
    }
  }
}

function sensorTypeName(typeId) {
  if (typeof typeId !== "number" || !Number.isFinite(typeId)) return "SENSOR_UNKNOWN";
  return SENSOR_TYPE_NAMES[typeId] ?? `SENSOR_UNKNOWN_${typeId}`;
}

function formatSensorScalar(x) {
  if (typeof x === "number" && Number.isFinite(x)) return x.toFixed(3);
  const n = Number(x);
  if (Number.isFinite(n)) return n.toFixed(3);
  return String(x);
}

function formatMeshValuesLabeled(sensorType, values) {
  const labels = SENSOR_VALUE_FIELD_NAMES[sensorType];
  const parts = [];
  values.forEach((val, i) => {
    const key =
      labels && labels[i] != null ? labels[i] : `v${i}`;
    parts.push(`${key}=${formatSensorScalar(val)}`);
  });
  return parts.join(", ");
}

function looksLikeMeshUdpJson(o) {
  return store.isMeshPayload(o);
}

const seqStats = new Map();
const highRateStats = new Map();

function crc16Ccitt(buf, length) {
  let crc = 0xffff;
  for (let i = 0; i < length; i++) {
    crc ^= buf[i] << 8;
    for (let b = 0; b < 8; b++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function deriveGwIdFromMac(macStr) {
  if (typeof macStr !== "string") return "";
  const hex = macStr.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
  return hex.length >= 6 ? `GW-${hex.slice(-6)}` : "";
}

function buildSyncTimePayload(now = new Date()) {
  const epochSec = Math.floor(now.getTime() / 1000);
  const pad = (n) => String(n).padStart(2, "0");
  const timeStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  return {
    type: "sync_time",
    timestamp: epochSec,
    timestamp_ms: now.getTime(),
    datetime: timeStr,
    time: timeStr,
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    day: now.getDate(),
    hour: now.getHours(),
    min: now.getMinutes(),
    sec: now.getSeconds(),
  };
}

function shouldPersistHighRateBatch(batch) {
  if (!batch || !batch.mac) return false;
  // Stress Test (Sine / Triangle) stays in browser RAM only for .xlsx export — never saved to SQLite.
  if (batch.stressTest) return false;
  // Real Sensor high-rate streams (up to 10 kHz) always persist 100% of batches into HighRateBatches.
  return true;
}

function stampGatewayContext(pkt, state) {
  if (!pkt || typeof pkt !== "object" || !state) return pkt;
  if (!pkt.gw_id && !pkt.gwId && state.gwId) {
    pkt.gw_id = state.gwId;
  }
  if (!pkt.mesh_id && !pkt.meshId && state.meshId) {
    pkt.mesh_id = state.meshId;
  }
  return pkt;
}

function decodeBinaryHighRateBurst(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (buf.length < 36 || buf[0] !== 0xaa || buf[1] !== 0x55) return null;
  const payloadLen = buf.readUInt16LE(2);
  if (payloadLen + 6 !== buf.length || payloadLen < 30) return null;
  const rxCrc = buf.readUInt16LE(4 + payloadLen);
  if (crc16Ccitt(buf, 4 + payloadLen) !== rxCrc) return null;

  const ver = buf[4];
  if (ver !== 1) return null;
  const flags = buf[5];
  const meshLevel = buf[6];
  const port = buf[7];
  const macParts = [];
  for (let i = 0; i < 6; i++) {
    macParts.push(buf[8 + i].toString(16).padStart(2, "0").toUpperCase());
  }
  const mac = macParts.join(":");
  const rateHz = buf.readUInt16LE(14);
  const scaleRaw = buf.readUInt16LE(16);
  const scale = scaleRaw > 0 ? scaleRaw : 1;
  const peak = buf.readUInt16LE(18);
  const count = buf.readUInt16LE(20);
  const seq = buf.readUInt32LE(22);
  const t0Ms = Number(buf.readBigUInt64LE(26));
  if (30 + count * 2 !== payloadLen || count === 0) return null;

  const samples = new Array(count);
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const val = buf.readInt16LE(34 + i * 2) / scale;
    samples[i] = val;
    if (val < min) min = val;
    if (val > max) max = val;
    sum += val;
  }

  const stressTest = Boolean(flags & 0x01);
  const waveType = flags & 0x02 ? "sine" : stressTest ? "triangle" : "sensor";

  return {
    type: "burst",
    v: ver,
    mac,
    M: mac,
    seq,
    n: meshLevel,
    level: meshLevel,
    rateHz,
    fs: rateHz,
    t0Ms,
    port,
    scale,
    peak,
    stressTest,
    waveType,
    encoding: "msbin_v1",
    count,
    sampleCount: count,
    min,
    max,
    avg: Number((sum / count).toFixed(3)),
    samples,
  };
}

function formatEpochLocalIso(epochSec) {
  if (!Number.isFinite(epochSec) || epochSec < 1577836800) {
    return "1970-01-01T00:00:00";
  }
  const d = new Date(epochSec * 1000);
  if (!Number.isFinite(d.getTime())) return "1970-01-01T00:00:00";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatMacFromBuffer(buf, offset) {
  const parts = [];
  for (let i = 0; i < 6; i++) {
    parts.push(buf[offset + i].toString(16).padStart(2, "0").toUpperCase());
  }
  return parts.join(":");
}

function decodeBinaryTelemetry(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (buf.length < 30 || buf[0] !== 0xaa || buf[1] !== 0x55) return null;
  const payloadLen = buf.readUInt16LE(2);
  if (payloadLen + 6 !== buf.length || payloadLen < 24) return null;
  if (buf[4] !== 2) return null;
  const rxCrc = buf.readUInt16LE(4 + payloadLen);
  if (crc16Ccitt(buf, 4 + payloadLen) !== rxCrc) return null;

  const pOff = 4;
  const flags = buf[pOff + 1];
  const meshLevel = buf[pOff + 2];
  const batteryPct = buf[pOff + 3];
  const mac = formatMacFromBuffer(buf, pOff + 4);
  const fwVer = `${buf[pOff + 10]}.${buf[pOff + 11]}.${buf[pOff + 12]}`;
  const errCount = buf[pOff + 13];
  const seq = buf.readUInt32LE(pOff + 14);
  const epochSec = buf.readUInt32LE(pOff + 18);
  const portCount = buf[pOff + 22];

  let off = 24;
  if (off + errCount * 2 > payloadLen) return null;
  const err = [];
  for (let i = 0; i < errCount; i++) {
    const code = buf.readUInt16LE(pOff + off);
    err.push(`0x${code.toString(16).toUpperCase().padStart(4, "0")}`);
    off += 2;
  }

  const ports = [];
  for (let i = 0; i < portCount; i++) {
    if (off + 3 > payloadLen) return null;
    const portId = buf[pOff + off];
    const sensorType = buf[pOff + off + 1];
    const fieldCount = buf[pOff + off + 2];
    off += 3;
    if (off + fieldCount * 4 > payloadLen) return null;
    const row = [portId, sensorType];
    for (let f = 0; f < fieldCount; f++) {
      const val = buf.readFloatLE(pOff + off);
      row.push(Number.isFinite(val) ? Number(val.toFixed(3)) : 0);
      off += 4;
    }
    ports.push(row);
  }

  const isCharging = flags & 0x01 ? 1 : 0;
  const rtcValid = Boolean(flags & 0x02);

  return {
    v: 1,
    seq,
    n: meshLevel,
    M: mac,
    t: rtcValid ? formatEpochLocalIso(epochSec) : "1970-01-01T00:00:00",
    ver: fwVer,
    b: batteryPct,
    c: isCharging,
    err,
    p: ports,
    encoding: "msbin_v2",
  };
}

function decodeBinaryRootStatus(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (buf.length < 44 || buf[0] !== 0xaa || buf[1] !== 0x55) return null;
  const payloadLen = buf.readUInt16LE(2);
  if (payloadLen + 6 !== buf.length || payloadLen < 38) return null;
  if (buf[4] !== 3) return null;
  const rxCrc = buf.readUInt16LE(4 + payloadLen);
  if (crc16Ccitt(buf, 4 + payloadLen) !== rxCrc) return null;

  const pOff = 4;
  const flags = buf[pOff + 1];
  const wifiChannel = buf[pOff + 2];
  const batteryPct = buf[pOff + 3];
  const mac = formatMacFromBuffer(buf, pOff + 4);
  const fwVer = `${buf[pOff + 10]}.${buf[pOff + 11]}.${buf[pOff + 12]}`;
  const errCount = buf[pOff + 13];
  const connectedNodes = buf[pOff + 14];
  const uartQueueUsed = buf[pOff + 15];
  const uartQueueTotal = buf[pOff + 16];
  const uptimeS = buf.readUInt32LE(pOff + 18);
  const rxFrames = buf.readUInt32LE(pOff + 22);
  const queuedFrames = buf.readUInt32LE(pOff + 26);
  const droppedFrames = buf.readUInt32LE(pOff + 30);
  const freeHeapKb = buf.readUInt32LE(pOff + 34);

  if (38 + errCount * 2 > payloadLen) return null;
  const err = [];
  for (let i = 0; i < errCount; i++) {
    const code = buf.readUInt16LE(pOff + 38 + i * 2);
    err.push(`0x${code.toString(16).toUpperCase().padStart(4, "0")}`);
  }

  return {
    type: "root_status",
    mac,
    n: 1,
    ver: fwVer,
    uptime_s: uptimeS,
    wifi_channel: wifiChannel,
    connected_nodes: connectedNodes,
    rx_frames: rxFrames,
    queued_frames: queuedFrames,
    dropped_frames: droppedFrames,
    uart_queue_used: uartQueueUsed,
    uart_queue_total: uartQueueTotal,
    free_heap_kb: freeHeapKb,
    b: batteryPct,
    c: flags & 0x01 ? 1 : 0,
    err,
    encoding: "msbin_v3",
  };
}

function decodeBinarySensorV4(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (buf.length < 38 || buf[0] !== 0xaa || buf[1] !== 0x55) return null;
  const payloadLen = buf.readUInt16LE(2);
  if (payloadLen + 6 !== buf.length || payloadLen < 32) return null;
  if (buf[4] !== 4) return null;
  const rxCrc = buf.readUInt16LE(4 + payloadLen);
  if (crc16Ccitt(buf, 4 + payloadLen) !== rxCrc) return null;

  const pOff = 4;
  const flags = buf[pOff + 1];
  const meshLevel = buf[pOff + 2];
  const port = buf[pOff + 3];
  const mac = formatMacFromBuffer(buf, pOff + 4);
  const sensorType = buf[pOff + 10];
  const fieldCount = buf[pOff + 11];
  const rateHz = buf.readUInt16LE(pOff + 12);
  const scaleRaw = buf.readUInt16LE(pOff + 14);
  const scale = scaleRaw > 0 ? scaleRaw : 1;
  const sampleCount = buf.readUInt16LE(pOff + 16);
  const seq = buf.readUInt32LE(pOff + 18);
  const t0Ms = Number(buf.readBigUInt64LE(pOff + 22));
  const peak = buf.readUInt16LE(pOff + 30);

  const stressTest = Boolean(flags & 0x01);
  const waveSine = Boolean(flags & 0x02);
  const isFloat32 = Boolean(flags & 0x04);
  const rtcValid = Boolean(flags & 0x08);
  const replayed = Boolean(flags & 0x10);
  const elemSize = isFloat32 ? 4 : 2;

  if (
    sampleCount === 0 ||
    fieldCount === 0 ||
    fieldCount > 5 ||
    32 + sampleCount * fieldCount * elemSize !== payloadLen
  ) {
    return null;
  }

  // Direct multi-field float32 sensor frame (1..10 Hz) -> standard Dashboard telemetry shape
  if (isFloat32 && sampleCount === 1) {
    const row = [port, sensorType];
    let off = pOff + 32;
    for (let f = 0; f < fieldCount; f++) {
      const val = buf.readFloatLE(off);
      row.push(Number.isFinite(val) ? Number(val.toFixed(3)) : 0);
      off += 4;
    }
    return {
      kind: "telemetry",
      payload: {
        v: 4,
        seq,
        n: meshLevel,
        M: mac,
        t: rtcValid ? formatEpochLocalIso(Math.floor(t0Ms / 1000)) : "1970-01-01T00:00:00",
        p: [row],
        rateHz,
        port,
        t0Ms,
        replayed,
        encoding: "msbin_v4_f32",
      },
    };
  }

  // High-rate / Stress-test batch (int16_le, supports fieldCount 1..5 interleaved)
  const totalVals = sampleCount * fieldCount;
  const samples = new Array(totalVals);
  const fieldSums = new Array(fieldCount).fill(0);
  const latestFields = new Array(fieldCount).fill(0);
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let off = pOff + 32;
  for (let s = 0; s < sampleCount; s++) {
    for (let f = 0; f < fieldCount; f++) {
      const idx = s * fieldCount + f;
      const val = isFloat32
        ? buf.readFloatLE(off)
        : buf.readInt16LE(off) / scale;
      samples[idx] = val;
      fieldSums[f] += val;
      if (s === sampleCount - 1) {
        latestFields[f] = Number(val.toFixed(3));
      }
      if (f === 0) {
        if (val < min) min = val;
        if (val > max) max = val;
        sum += val;
      }
      off += elemSize;
    }
  }
  const fieldAvgs = fieldSums.map((fs) => Number((fs / sampleCount).toFixed(3)));

  const waveType = waveSine ? "sine" : stressTest ? "triangle" : "sensor";

  return {
    kind: "burst",
    payload: {
      type: "burst",
      v: 4,
      mac,
      M: mac,
      seq,
      n: meshLevel,
      level: meshLevel,
      rateHz,
      fs: rateHz,
      t0Ms,
      port,
      sensorType,
      fieldCount,
      scale,
      peak,
      stressTest,
      waveType,
      replayed,
      encoding: isFloat32 ? "msbin_v4_f32" : "msbin_v4_i16",
      count: sampleCount,
      sampleCount,
      totalValues: samples.length,
      min,
      max,
      avg: Number((sum / sampleCount).toFixed(3)),
      latestFields,
      fieldAvgs,
      samples,
    },
  };
}

function decodeBinaryNodeStatusV5(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (buf.length < 34 || buf[0] !== 0xaa || buf[1] !== 0x55) return null;
  const payloadLen = buf.readUInt16LE(2);
  if (payloadLen + 6 !== buf.length || payloadLen < 28) return null;
  if (buf[4] !== 5) return null;
  const rxCrc = buf.readUInt16LE(4 + payloadLen);
  if (crc16Ccitt(buf, 4 + payloadLen) !== rxCrc) return null;

  const pOff = 4;
  const flags = buf[pOff + 1];
  const meshLevel = buf[pOff + 2];
  const batteryPct = buf[pOff + 3];
  const mac = formatMacFromBuffer(buf, pOff + 4);
  const fwVer = `${buf[pOff + 10]}.${buf[pOff + 11]}.${buf[pOff + 12]}`;
  const errCount = buf[pOff + 13];
  const parentRssi = buf.readInt8(pOff + 14);
  const ioMask = buf[pOff + 15];
  const seq = buf.readUInt32LE(pOff + 16);
  const uptimeS = buf.readUInt32LE(pOff + 20);
  const freeHeapKb = buf.readUInt16LE(pOff + 24);
  const ramUsedPctRaw = buf[pOff + 26];
  const cpuLoadPctRaw = buf[pOff + 27];
  const hasPerfMetrics = ramUsedPctRaw > 0 || cpuLoadPctRaw > 0;
  const ramUsedPct = hasPerfMetrics ? Math.min(100, ramUsedPctRaw) : null;
  const cpuLoadPct = hasPerfMetrics ? Math.min(100, cpuLoadPctRaw) : null;

  if (28 + errCount * 2 > payloadLen) return null;
  const err = [];
  for (let i = 0; i < errCount; i++) {
    const code = buf.readUInt16LE(pOff + 28 + i * 2);
    err.push(`0x${code.toString(16).toUpperCase().padStart(4, "0")}`);
  }

  return {
    type: "node_status",
    v: 5,
    seq,
    n: meshLevel,
    M: mac,
    mac,
    ver: fwVer,
    b: batteryPct,
    c: flags & 0x01 ? 1 : 0,
    rtc_valid: Boolean(flags & 0x02),
    rail_5v: Boolean(flags & 0x04),
    rail_3v3: Boolean(flags & 0x08),
    event_triggered: Boolean(flags & 0x10),
    replayed: Boolean(flags & 0x20),
    pps_enabled: Boolean(flags & 0x40),
    pps_active: Boolean(flags & 0x80),
    parent_rssi: parentRssi,
    io_mask: ioMask,
    uptime_s: uptimeS,
    free_heap_kb: freeHeapKb,
    ram_used_pct: ramUsedPct,
    cpu_load_pct: cpuLoadPct,
    err,
    p: [],
    encoding: "msbin_v5",
  };
}

function decodeHighRateBurst(pkt) {
  if (!pkt || typeof pkt !== "object" || pkt.type !== "burst") return null;
  const mac = pkt.M || pkt.i;
  if (typeof mac !== "string" || !mac) return null;

  const scale = Number(pkt.s) > 0 ? Number(pkt.s) : 1;
  const rateHz = Number(pkt.fs) > 0 ? Number(pkt.fs) : 1000;
  let samples = [];

  if (typeof pkt.b64 === "string" && pkt.b64.length > 0) {
    try {
      const buf = Buffer.from(pkt.b64, "base64");
      const count = Math.floor(buf.length / 2);
      samples = new Array(count);
      for (let i = 0; i < count; i++) {
        samples[i] = buf.readInt16LE(i * 2) / scale;
      }
    } catch {
      return null;
    }
  } else if (Array.isArray(pkt.d)) {
    samples = pkt.d.map((v) => Number(v) / scale).filter(Number.isFinite);
  } else {
    return null;
  }

  if (samples.length === 0) return null;

  let min = samples[0];
  let max = samples[0];
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    if (x < min) min = x;
    if (x > max) max = x;
    sum += x;
  }

  const meshLevel = Number.isFinite(Number(pkt.n)) ? Number(pkt.n) : 2;
  const stressTest = Boolean(pkt.st);
  const wtNum = Number(pkt.wt);
  const waveType =
    wtNum === 2 ? "sine" : wtNum === 1 ? "triangle" : stressTest ? "triangle" : "sensor";

  return {
    type: "burst",
    v: Number(pkt.v) || 1,
    seq: Number(pkt.seq) || 0,
    n: meshLevel,
    level: meshLevel,
    mac,
    M: mac,
    rateHz,
    fs: rateHz,
    t0Ms: Number(pkt.t0) || Date.now(),
    port: Number(pkt.p) || 0,
    scale,
    peak: Number(pkt.pk) || Math.max(2, Math.floor(rateHz / 2)),
    stressTest,
    waveType,
    encoding: pkt.enc || (typeof pkt.b64 === "string" ? "i16_b64" : "i16_json"),
    count: samples.length,
    sampleCount: samples.length,
    min,
    max,
    avg: Number((sum / samples.length).toFixed(3)),
    samples,
  };
}

const lastSeqByStream = new Map();

function recordStreamSeq(mac, streamKey, seq, meta = {}) {
  if (typeof mac !== "string" || !mac || typeof seq !== "number" || !Number.isFinite(seq)) return;
  const macNorm = mac.trim().toUpperCase();
  const fullKey = `${macNorm}|${streamKey}`;
  const prevSeq = lastSeqByStream.get(fullKey);
  lastSeqByStream.set(fullKey, seq);

  let gapLost = 0;
  if (prevSeq !== undefined && seq > prevSeq) {
    const diff = seq - prevSeq - 1;
    // Ignore unrealistically huge jumps (>5000) caused by reboot/reconfig rollover
    if (diff > 0 && diff <= 5000) {
      gapLost = diff;
    }
  }

  let stat = seqStats.get(macNorm);
  if (!stat) {
    stat = {
      count: 0,
      lost: 0,
      minSeq: seq,
      maxSeq: seq,
      meshLevel: Number.isFinite(Number(meta.meshLevel)) ? Number(meta.meshLevel) : 2,
      schemaVersion: Number.isFinite(Number(meta.schemaVersion)) ? Number(meta.schemaVersion) : 4,
      gw_id: meta.gw_id || "gw-default",
      mesh_id: meta.mesh_id || "mesh-default",
      sourceIp: meta.sourceIp || "",
    };
    seqStats.set(macNorm, stat);
  }
  stat.count += 1;
  stat.lost += gapLost;
  if (seq < stat.minSeq) stat.minSeq = seq;
  if (seq > stat.maxSeq) stat.maxSeq = seq;
  if (Number.isFinite(Number(meta.meshLevel))) stat.meshLevel = Number(meta.meshLevel);
  if (Number.isFinite(Number(meta.schemaVersion))) stat.schemaVersion = Number(meta.schemaVersion);
  if (meta.gw_id) stat.gw_id = meta.gw_id;
  if (meta.mesh_id) stat.mesh_id = meta.mesh_id;
  if (meta.sourceIp) stat.sourceIp = meta.sourceIp;
}

function trackHighRate(batch, sourceIp = "") {
  if (!batch || !batch.mac) return;
  const macNorm = String(batch.mac).trim().toUpperCase();
  let st = highRateStats.get(macNorm);
  if (!st) {
    st = { batches: 0, samples: 0, minSeq: batch.seq, maxSeq: batch.seq, lost: 0, rateHz: batch.rateHz };
    highRateStats.set(macNorm, st);
  }
  const portTag = Number.isFinite(Number(batch.port)) ? `hr_p${batch.port}` : "hr";
  const prevSeq = lastSeqByStream.get(`${macNorm}|${portTag}`);
  if (prevSeq !== undefined && typeof batch.seq === "number" && batch.seq > prevSeq) {
    const diff = batch.seq - prevSeq - 1;
    if (diff > 0 && diff <= 5000) st.lost += diff;
  }
  st.batches++;
  st.samples += Number(batch.sampleCount ?? batch.count ?? batch.samples?.length ?? 0);
  st.rateHz = batch.rateHz;
  if (batch.seq < st.minSeq) st.minSeq = batch.seq;
  if (batch.seq > st.maxSeq) st.maxSeq = batch.seq;

  // Feed high-rate MSBIN v4 sequence continuity into unified per-node Packet Loss tracking
  if (typeof batch.seq === "number" && Number.isFinite(batch.seq) && !batch.replayed) {
    recordStreamSeq(macNorm, portTag, batch.seq, {
      meshLevel: batch.meshLevel ?? batch.n ?? 2,
      schemaVersion: batch.v ?? 4,
      gw_id: batch.gw_id || batch.gwId,
      mesh_id: batch.mesh_id || batch.meshId,
      sourceIp,
    });
  }
}

function trackSeq(pkt, sourceIp = "") {
  if (!pkt || typeof pkt !== "object" || pkt.replayed) return;
  const ip = pkt.M || pkt.i;
  const seq = pkt.seq;
  if (typeof ip === "string" && typeof seq === "number") {
    const portTag = Number.isFinite(Number(pkt.port)) ? `p${pkt.port}` : "direct";
    recordStreamSeq(ip, portTag, seq, {
      meshLevel: pkt.n,
      schemaVersion: pkt.v,
      gw_id: pkt.gw_id || pkt.gwId,
      mesh_id: pkt.mesh_id || pkt.meshId,
      sourceIp,
    });
  }
}

function logMeshUdpJson(remoteIp, sourceTag, frameIdx, pkt) {
  const v = pkt.v;
  const n = pkt.n;
  const sta = pkt.M || pkt.i;
  const t = typeof pkt.t === "string" ? pkt.t : "";
  console.log(
    `[ws] ${sourceTag} from ${remoteIp} frame[${frameIdx}] header: schema(v)=${v}, mesh_level(n)=${n}, mac/ip=${sta}, rtc(t)=${t || "(missing)"}`
  );

  if (!Array.isArray(pkt.p) || pkt.p.length === 0) {
    console.log(`[ws] ${sourceTag} frame[${frameIdx}] p: (empty)`);
    return;
  }

  pkt.p.forEach((row, rowIdx) => {
    if (!Array.isArray(row) || row.length < 2) {
      console.log(`[ws] ${sourceTag} frame[${frameIdx}] p[${rowIdx}] invalid row: ${JSON.stringify(row)}`);
      return;
    }
    const portWire = row[0];
    const sensorType = row[1];
    const values = row.slice(2);
    const typeLabel = sensorTypeName(sensorType);
    const valsFmt = values.map(formatSensorScalar).join(", ");
    const labeled = formatMeshValuesLabeled(sensorType, values);
    console.log(
      `[ws] ${sourceTag} frame[${frameIdx}] p[${rowIdx}] port=${portWire} (wire Port ${portWire}), type=${sensorType} (${typeLabel})`
    );
    console.log(
      `[ws] ${sourceTag} frame[${frameIdx}] p[${rowIdx}] fields: ${labeled}`
    );
    console.log(
      `[ws] ${sourceTag} frame[${frameIdx}] p[${rowIdx}] raw v=[${valsFmt}]`
    );
  });
}

function parseUartFrames(parsed, state) {
  if (!parsed || parsed.type !== "uart_rx") return [];

  if (parsed.payload != null && typeof parsed.payload === "object" && looksLikeMeshUdpJson(parsed.payload)) {
    return [{ idx: 0, obj: parsed.payload }];
  }

  if (typeof parsed.payload === "string") {
    const raw = parsed.payload.trim();
    if (raw) {
      try {
        const obj = JSON.parse(raw);
        if (looksLikeMeshUdpJson(obj)) return [{ idx: 0, obj }];
      } catch {
        // Continue with line-based parsing below.
      }

      const packets = [];
      raw
        .split(/\r?\n/)
        .map((x) => x.trim())
        .filter(Boolean)
        .forEach((frame, idx) => {
          try {
            const obj = JSON.parse(frame);
            if (looksLikeMeshUdpJson(obj)) packets.push({ idx, obj });
          } catch {
            console.log(`[ws] uart_rx payload frame[${idx}] JSON parse failed`);
          }
        });
      if (packets.length) return packets;
    }
  }

  if (typeof parsed.hex !== "string") return [];
  const decoded = decodeHexUtf8(parsed.hex);
  if (!decoded) return [];

  const carry = typeof state.uartCarry === "string" ? state.uartCarry : "";
  const merged = `${carry}${decoded}`;
  const parts = merged.split(/\r?\n/);
  const hasTerminator = /\r?\n$/.test(merged);
  const complete = hasTerminator ? parts : parts.slice(0, -1);
  state.uartCarry = hasTerminator ? "" : (parts[parts.length - 1] || "").slice(-4096);

  const packets = [];
  complete
    .map((x) => x.trim())
    .filter(Boolean)
    .forEach((frame, idx) => {
      try {
        const obj = JSON.parse(frame);
        if (looksLikeMeshUdpJson(obj)) packets.push({ idx, obj });
      } catch {
        console.log(`[ws] uart_rx frame[${idx}] JSON parse failed`);
      }
    });
  return packets;
}

const { createSqliteStore } = require("./sqlite-store");
const defaultSqlitePath = path.join(__dirname, "mesh-data.sqlite");
const SQLITE_DB_PATH = process.env.SQLITE_DB_PATH || defaultSqlitePath;

const store = createSqliteStore({
  dbPath: SQLITE_DB_PATH,
  sensorValueFieldNames: SENSOR_VALUE_FIELD_NAMES,
  sensorTypeName,
});

const app = express();
app.use(cors());
app.use(express.json());

// --- Firmware Upload Configuration (In-Memory Buffer to SQLite BLOB) ---
const storage = multer.memoryStorage();
const upload = multer({
  storage,
  limits: { fileSize: 30 * 1024 * 1024 }, // 30MB max
});

// --- OTA REST Endpoints ---

/**
 * @swagger
 * /api/ota/upload:
 *   post:
 *     summary: Upload a firmware binary file (.bin)
 *     description: Stores the binary file directly as a BLOB in SQLite under 'namefile_version.bin'.
 */
app.post("/api/ota/upload", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No firmware binary file uploaded" });
    }

    const targetType = (req.body.targetType || "gateway").toLowerCase().trim();
    const version = (req.body.version || "1.0.0").trim().replace(/[^a-zA-Z0-9.-]/g, "_");
    const rawBaseName = path.parse(req.file.originalname).name.replace(/[^a-zA-Z0-9_-]/g, "_");
    const baseName = rawBaseName || targetType;
    const filename = `${baseName}_${version}.bin`;
    const channel = req.body.channel || "stable";
    const notes = req.body.notes || "";
    const originalName = req.file.originalname;
    const fileSize = req.file.size;
    const fileBuffer = req.file.buffer;

    // Calculate MD5 hash directly from buffer
    const checksum = crypto.createHash("md5").update(fileBuffer).digest("hex");

    const record = await store.saveFirmware({
      targetType,
      version: req.body.version || "1.0.0",
      filename,
      originalName,
      fileSize,
      checksum,
      bin: fileBuffer, // Stored directly as BLOB in SQLite!
      channel,
      notes,
    });

    console.log(`[ota] Firmware saved directly in SQLite: ${filename} (${(fileSize / (1024 * 1024)).toFixed(2)} MB), MD5: ${checksum}`);
    res.json({ success: true, firmware: record });
  } catch (err) {
    console.error("[ota] Upload error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * @swagger
 * /api/ota/firmwares:
 *   get:
 *     summary: Retrieve list of uploaded firmwares from SQLite
 */
app.get("/api/ota/firmwares", async (req, res) => {
  try {
    const targetType = req.query.targetType || null;
    const list = await store.getFirmwares(targetType);
    res.json({ firmwares: list });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * @swagger
 * /api/ota/firmwares/{id}:
 *   delete:
 *     summary: Delete a firmware record from SQLite
 */
app.delete("/api/ota/firmwares/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const item = await store.deleteFirmware(id);
    res.json({ success: true, deleted: item });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * @swagger
 * /api/ota/download/{filename}:
 *   get:
 *     summary: Endpoint for ESP32 Gateway/Nodes to download binary firmware from SQLite BLOB
 */
app.get("/api/ota/download/:filename", async (req, res) => {
  try {
    const filename = req.params.filename;
    const safeFilename = path.basename(filename);

    // Read directly from SQLite BLOB column
    const fw = await store.getFirmwareBinary(safeFilename);
    if (!fw || !fw.bin) {
      console.warn(`[ota] Download requested but firmware binary not found in SQLite: ${safeFilename}`);
      return res.status(404).send("Firmware binary not found in SQLite database");
    }

    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${safeFilename}"`);
    res.setHeader("Content-Length", fw.fileSize || fw.bin.length);

    console.log(`[ota] ESP32 streaming firmware from SQLite: ${safeFilename} (${fw.fileSize || fw.bin.length} bytes) to IP ${req.ip}`);
    res.end(fw.bin);
  } catch (err) {
    console.error("[ota] Download error:", err.message);
    res.status(500).send(err.message);
  }
});

/**
 * @swagger
 * /api/ota/trigger:
 *   post:
 *     summary: Trigger an OTA update command to Gateway/Mesh
 */
app.post("/api/ota/trigger", async (req, res) => {
  try {
    const { targetType = "gateway", targetDetail, targetMac, version, filename, firmwareId } = req.body;
    const finalTargetDetail = targetDetail || targetMac || (targetType === "gateway" ? "gateway" : "all");
    const isRootOrGateway = targetType === "gateway" || finalTargetDetail === "root";
    
    let fw = null;
    if (firmwareId) {
      fw = await store.getFirmwareById(firmwareId);
    } else if (filename) {
      fw = await store.getFirmwareByFilename(filename);
    } else if (version) {
      const allFw = await store.getFirmwares(targetType);
      fw = allFw.find(f => f.version === version) || allFw[0];
    } else if (isRootOrGateway) {
      const allFw = await store.getFirmwares(targetType);
      fw = allFw[0] || null;
    }

    if (isRootOrGateway && !fw) {
      return res.status(404).json({ error: "Firmware binary not found in database. Please upload a firmware file first." });
    }

    // Auto-detect domain/IP and protocol (HTTP/HTTPS) from request or fallback to LAN IP
    const hostHeader = req.get("host");
    const isDomain = hostHeader && !hostHeader.includes("localhost") && !/^\d+\.\d+\.\d+\.\d+/.test(hostHeader);
    const protocol = req.headers["x-forwarded-proto"] || (req.secure || isDomain ? "https" : "http");
    
    let baseUrl;
    if (hostHeader && hostHeader !== "localhost" && !hostHeader.startsWith("127.0.0.1")) {
      baseUrl = `${protocol}://${hostHeader}`;
    } else {
      const serverNet = getServerNetworkInfo();
      const serverIp = serverNet?.ip || "192.168.1.100";
      baseUrl = `http://${serverIp}:${PORT}`;
    }

    const downloadUrl = fw ? `${baseUrl}/api/ota/download/${fw.filename}` : "";
    const jobId = `JOB-${targetType.toUpperCase()}-${Date.now()}`;
    const fwVersion = fw ? fw.version : "root-active";

    const job = await store.createOtaJob({
      jobId,
      targetType,
      targetDetail: finalTargetDetail,
      targetMac: finalTargetDetail,
      version: fwVersion,
      firmwareUrl: downloadUrl || "internal://root-mesh-distribution",
      fileSize: fw?.fileSize || 0,
      checksum: fw?.checksum || "",
      summary: isRootOrGateway
        ? `Target: ${targetType.toUpperCase()} (${finalTargetDetail}) | Version: ${fwVersion}`
        : `Target: MESH NODES (${finalTargetDetail}) | Source: Root Node Internal Distribution`,
    });

    const commandPayload = {
      type: "ota_start",
      target: targetType,
      targetDetail: finalTargetDetail,
      targetMac: finalTargetDetail,
      jobId: jobId,
    };

    // Only include download URL, size, md5, ver if target is Gateway or Root Node (requires HTTP download)
    if (isRootOrGateway && fw) {
      commandPayload.url = downloadUrl;
      commandPayload.ver = fw.version;
      commandPayload.size = fw.fileSize;
      commandPayload.md5 = fw.checksum;
    }

    console.log(`[ota] Command sent to Gateway/Mesh:`, JSON.stringify(commandPayload));
    broadcast(commandPayload);

    res.json({ success: true, job, command: commandPayload });
  } catch (err) {
    console.error("[ota] Trigger error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * @swagger
 * /api/ota/jobs:
 *   get:
 *     summary: Retrieve OTA Jobs history from SQLite
 */
app.get("/api/ota/jobs", async (req, res) => {
  try {
    const targetType = req.query.targetType || null;
    const limit = Number(req.query.limit) || 50;
    const jobs = await store.getOtaJobs(targetType, limit);
    res.json({ jobs });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * @swagger
 * /api/ota/jobs/{jobId}/status:
 *   patch:
 *     summary: Update an OTA Job status directly (e.g. on client timeout)
 */
app.patch("/api/ota/jobs/:jobId/status", async (req, res) => {
  try {
    const { jobId } = req.params;
    const { status, progress, summary, errorMsg } = req.body;
    const completedAt = (status === "Completed" || status === "Failed" || status === "Success") ? new Date().toISOString() : null;

    const updated = await store.updateOtaJobProgress(jobId, {
      status,
      progress,
      summary,
      errorMsg,
      completedAt,
    });
    res.json({ success: true, job: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Swagger Configuration ---
const swaggerOptions = {
  definition: {
    openapi: "3.0.0",
    info: {
      title: "Wi-Fi Mesh Dashboard API",
      version: "1.0.0",
      description: "API Documentation for the Wi-Fi Mesh Dashboard Server",
    },
    servers: [
      {
        url: `http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`,
        description: "Local Server",
      },
    ],
  },
  apis: ["./server.js"], // Files containing annotations
};

const swaggerSpec = swaggerJsdoc(swaggerOptions);
app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(swaggerSpec));

// --- REST APIs for History ---

/**
 * @swagger
 * /api/nodes:
 *   get:
 *     summary: Retrieve a snapshot of all active nodes
 *     description: Fetches a summary of all active gateways and nodes, including their MAC addresses, last seen times, mesh levels, and packet loss statistics.
 *     responses:
 *       200:
 *         description: An array of node snapshot objects
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *       500:
 *         description: Internal server error
 */
app.get("/api/nodes", async (req, res) => {
  try {
    const nodeSnapshot = await store.getNodeSnapshot(req.query.gw_id);
    res.json(nodeSnapshot);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * @swagger
 * /api/nodes:
 *   delete:
 *     summary: Delete one or multiple nodes by MAC/IP
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               macs:
 *                 type: array
 *                 items:
 *                   type: string
 */
app.delete("/api/nodes", async (req, res) => {
  try {
    const macs = Array.isArray(req.body.macs) ? req.body.macs : (req.body.mac ? [req.body.mac] : []);
    if (macs.length === 0) {
      return res.status(400).json({ error: "macs array or mac string required" });
    }
    const count = await store.deleteNodes(macs);
    broadcastToDashboards({ type: "nodes_deleted", macs });
    res.json({ success: true, deleted: count, macs });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/nodes/meta", async (req, res) => {
  try {
    const list = typeof store.getNodesMeta === "function" ? await store.getNodesMeta() : [];
    res.json({ nodesMeta: list });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put("/api/nodes/:mac/meta", async (req, res) => {
  try {
    const { mac } = req.params;
    const { name, location, latitude, longitude, notes } = req.body;
    if (typeof store.updateNodeMeta !== "function") {
      return res.status(500).json({ error: "Store does not support updateNodeMeta" });
    }
    const updated = await store.updateNodeMeta(mac, { name, location, latitude, longitude, notes });
    broadcastToDashboards({ type: "node_meta_updated", mac, meta: updated });
    res.json({ success: true, node: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/nodes/:mac/meta", async (req, res) => {
  try {
    const { mac } = req.params;
    const { name, location, latitude, longitude, notes } = req.body;
    if (typeof store.updateNodeMeta !== "function") {
      return res.status(500).json({ error: "Store does not support updateNodeMeta" });
    }
    const updated = await store.updateNodeMeta(mac, { name, location, latitude, longitude, notes });
    broadcastToDashboards({ type: "node_meta_updated", mac, meta: updated });
    res.json({ success: true, node: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


/**
 * @swagger
 * /api/gateways:
 *   get:
 *     summary: Retrieve list of all registered Gateways and their status
 *     description: Returns all gateways, locations, assigned mesh networks, and active node counts.
 *     responses:
 *       200:
 *         description: List of gateways
 *   put:
 *     summary: Update Gateway metadata (name, location, notes)
 */
app.get("/api/gateways", async (req, res) => {
  try {
    const gateways = await store.getGateways();
    res.json({ gateways });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/gateways/events", async (req, res) => {
  try {
    if (typeof store.getGatewayConnectionEvents !== "function") {
      return res.json({ events: [] });
    }
    const gw_id = String(req.query.gw_id || "").trim();
    const limit = Number(req.query.limit || 100);
    const events = await store.getGatewayConnectionEvents({ gw_id, limit });
    res.json({ events });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/gateways/metrics", async (req, res) => {
  try {
    if (typeof store.getGatewayMetricsHistory !== "function") {
      return res.json({ metrics: [] });
    }
    const gw_id = String(req.query.gw_id || "").trim();
    const limit = Number(req.query.limit || 200);
    const metrics = await store.getGatewayMetricsHistory({ gw_id, limit });
    res.json({ metrics });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Local ESP32 SoftAP Direct WebSocket Bridge API ---
app.get("/api/connection/mode", (req, res) => {
  res.json(getLocalBridgeSnapshot());
});

app.post("/api/connection/mode", (req, res) => {
  const body = req.body || {};
  const nextMode =
    body.mode !== undefined ? String(body.mode).trim().toLowerCase() : localBridgeConfig.mode;
  if (!["off", "auto", "local_ap"].includes(nextMode)) {
    return res.status(400).json({ error: "Invalid mode. Use 'off', 'auto', or 'local_ap'." });
  }

  let nextUrl = localBridgeConfig.url;
  if (body.url !== undefined) {
    const rawUrl = String(body.url).trim();
    if (!/^wss?:\/\/.+/i.test(rawUrl)) {
      return res.status(400).json({ error: "Invalid WebSocket URL (must start with ws:// or wss://)." });
    }
    nextUrl = rawUrl;
  }

  const changed = nextMode !== localBridgeConfig.mode || nextUrl !== localBridgeConfig.url;
  localBridgeConfig.mode = nextMode;
  localBridgeConfig.url = nextUrl;
  saveLocalBridgeConfig();

  if (changed) {
    console.log(`[local-bridge] Mode updated -> mode=${nextMode}, url=${nextUrl}`);
    restartLocalBridge();
  } else {
    reconcileLocalBridge();
  }
  res.json(getLocalBridgeSnapshot());
});

app.post("/api/connection/reconnect", (req, res) => {
  if (localBridgeConfig.mode === "off") {
    localBridgeConfig.mode = "local_ap";
    saveLocalBridgeConfig();
  }
  restartLocalBridge();
  res.json(getLocalBridgeSnapshot());
});

app.put("/api/gateways/:gwId", async (req, res) => {
  try {
    const updated = await store.updateGatewayMeta(req.params.gwId, req.body || {});
    const gateways = await store.getGateways();
    broadcastToDashboards({ type: "gateways_update", gateways });
    res.json({ success: true, gateway: updated, gateways });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * @swagger
 * /api/gateways:
 *   delete:
 *     summary: Delete one or multiple gateways by gw_id
 */
app.delete("/api/gateways", async (req, res) => {
  try {
    const gwIds = Array.isArray(req.body.gw_ids) ? req.body.gw_ids : (req.body.gw_id ? [req.body.gw_id] : []);
    if (gwIds.length === 0) {
      return res.status(400).json({ error: "gw_ids array or gw_id required" });
    }
    const count = await store.deleteGateways(gwIds);
    broadcastToDashboards({ type: "gateways_deleted", gw_ids: gwIds });
    res.json({ success: true, deleted: count, gw_ids: gwIds });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete("/api/gateways/:gwId", async (req, res) => {
  try {
    const gwId = req.params.gwId;
    const count = await store.deleteGateway(gwId);
    broadcastToDashboards({ type: "gateways_deleted", gw_ids: [gwId] });
    res.json({ success: true, deleted: count, gw_id: gwId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Mesh Simulator Endpoints ---
const {
  startEmbeddedSimulator,
  stopEmbeddedSimulator,
  getSimulatorStatus,
} = require("./mesh-simulator");

app.get("/api/simulator/status", (req, res) => {
  res.json(getSimulatorStatus());
});

app.post("/api/simulator/start", (req, res) => {
  const started = startEmbeddedSimulator(store, broadcast);
  res.json({ success: true, started, status: getSimulatorStatus() });
});

app.post("/api/simulator/stop", (req, res) => {
  const stopped = stopEmbeddedSimulator();
  res.json({ success: true, stopped, status: getSimulatorStatus() });
});

/**
 * @swagger
 * /api/history/meta:
 *   get:
 *     summary: Retrieve a list of all MAC addresses
 *     description: Fetches a list of all unique MAC addresses (gateways and nodes) available in the history database.
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *         description: Maximum number of MACs to return (default 200).
 *     responses:
 *       200:
 *         description: A list of MAC addresses
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 macs:
 *                   type: array
 *                   items:
 *                     type: object
 *       500:
 *         description: Internal server error
 */
app.get("/api/history/meta", async (req, res) => {
  try {
    const limit = Number(req.query.limit) || 200;
    const gwId = req.query.gw_id || null;
    const from = req.query.from || null;
    const to = req.query.to || null;
    const macs = await store.getHistoryMacs(limit, gwId, from, to);
    res.json({ macs });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * @swagger
 * /api/history/series:
 *   get:
 *     summary: Retrieve history series data for charts
 *     description: Fetches up to 2000 data points for a specific sensor and field to be plotted on the dashboard.
 *     parameters:
 *       - in: query
 *         name: mac
 *         required: true
 *         schema:
 *           type: string
 *         description: The MAC address of the node.
 *       - in: query
 *         name: sensorName
 *         required: true
 *         schema:
 *           type: string
 *         description: The name of the sensor (e.g., wifi, system, memory).
 *       - in: query
 *         name: field
 *         required: true
 *         schema:
 *           type: string
 *         description: The specific field to retrieve (e.g., rssi, temp).
 *       - in: query
 *         name: from
 *         schema:
 *           type: string
 *           format: date-time
 *         description: ISO 8601 timestamp to fetch data from.
 *       - in: query
 *         name: to
 *         schema:
 *           type: string
 *           format: date-time
 *         description: ISO 8601 timestamp to fetch data to.
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *         description: Maximum number of data points (default 2000).
 *     responses:
 *       200:
 *         description: An array of time-series data points
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 items:
 *                   type: array
 *                   items:
 *                     type: object
 *       500:
 *         description: Internal server error
 */
app.get("/api/history/series", async (req, res) => {
  try {
    const items = await store.getHistorySeries({
      mac: req.query.mac,
      sensorName: req.query.sensorName,
      field: req.query.field,
      from: req.query.from,
      to: req.query.to,
      limit: Number(req.query.limit) || 2000,
    });
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * @swagger
 * /api/history/export:
 *   get:
 *     summary: Download all history data for a MAC address as CSV
 *     description: Streams a complete CSV file containing all sensor records for a given MAC address. The output is directly streamed using chunked transfer encoding for optimal performance.
 *     parameters:
 *       - in: query
 *         name: mac
 *         required: true
 *         schema:
 *           type: string
 *         description: The MAC address of the node to export data for.
 *       - in: query
 *         name: from
 *         schema:
 *           type: string
 *           format: date-time
 *         description: ISO 8601 timestamp to start exporting from.
 *       - in: query
 *         name: to
 *         schema:
 *           type: string
 *           format: date-time
 *         description: ISO 8601 timestamp to stop exporting at.
 *     responses:
 *       200:
 *         description: A streamed CSV file
 *         content:
 *           text/csv:
 *             schema:
 *               type: string
 *               format: binary
 *       400:
 *         description: Missing required parameters (mac)
 *       500:
 *         description: Internal server error
 */
app.get("/api/history/export", async (req, res) => {
  try {
    const { mac, from, to } = req.query;
    if (!mac) {
      return res.status(400).send("MAC address is required");
    }

    const safeMac = mac.replace(/:/g, "-");
    res.setHeader("Content-Type", "text/csv;charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="export_all_${safeMac}.csv"`);
    res.setHeader("Transfer-Encoding", "chunked");

    // Call store method and write to response stream
    const csvHeader = await store.getHistoryAllForMacCsv(mac, from, to, (progress, total, chunk) => {
      // With the new streaming setup, sqlite-store should ideally stream chunks directly.
      // We will adjust getHistoryAllForMacCsv to stream output directly into `res`.
    }, res);
    
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).send(err.message);
    }
  }
});

// --- Unified Frequency (0..10000 Hz) & Stress Test Mode Control Endpoints ---
app.post("/api/mesh/mode", (req, res) => {
  try {
    const body = req.body || {};
    const rawFreq = body.freq_hz !== undefined ? body.freq_hz : body.rate_hz;
    let freq_hz = 1;
    if (rawFreq !== undefined) {
      const parsedFreq = Number(rawFreq);
      if (!Number.isFinite(parsedFreq) || parsedFreq < 0 || parsedFreq > 10000) {
        return res.status(400).json({
          ok: false,
          error: "freq_hz must be between 0 and 10000 Hz",
        });
      }
      freq_hz = Math.round(parsedFreq);
    } else if (body.enable === false || body.mode === "stop") {
      freq_hz = 0;
    } else if (body.mode === "1000hz") {
      freq_hz = 1000;
    }

    const stress_test =
      typeof body.stress_test === "boolean" ? body.stress_test : undefined;
    const wave =
      typeof body.wave === "string" &&
      ["off", "triangle", "sine"].includes(body.wave.toLowerCase())
        ? body.wave.toLowerCase()
        : undefined;
    const encRaw =
      typeof body.encoding === "string" ? body.encoding.toLowerCase() : "binary";
    const encoding =
      encRaw === "json" ? "json" : encRaw === "base64" || encRaw === "b64" ? "base64" : "binary";
    const target = typeof body.target === "string" && body.target.trim()
      ? body.target.trim()
      : "all";

    const cmd = {
      type: "set_mode",
      freq_hz,
      encoding,
      target,
    };
    if (body.port !== undefined) {
      const p = Math.round(Number(body.port));
      if (!Number.isInteger(p) || p < 0 || p > 3) {
        return res.status(400).json({ ok: false, error: "port must be 0..3" });
      }
      cmd.port = p;
    }
    if (Array.isArray(body.port_freqs) && body.port_freqs.length >= 3) {
      const pf = body.port_freqs.slice(0, 3).map((v) => Math.round(Number(v)));
      if (pf.some((v) => !Number.isFinite(v) || v < 0 || v > 10000)) {
        return res.status(400).json({ ok: false, error: "port_freqs values must be 0..10000 Hz" });
      }
      cmd.port_freqs = pf;
    }
    if (stress_test !== undefined) {
      cmd.stress_test = stress_test;
    }
    if (wave !== undefined) {
      cmd.wave = wave;
    }
    broadcast(cmd, null);
    console.log("[ws] Broadcasted set_mode command:", JSON.stringify(cmd));
    res.json({ ok: true, command: cmd, clients: wss.clients.size });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/highrate/batches", async (req, res) => {
  try {
    const { mac, limit } = req.query;
    const rows = await store.getHighRateBatches(mac || null, limit || 50);
    res.json({ ok: true, count: rows.length, batches: rows });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/sensors/catalog", async (req, res) => {
  try {
    await ensureSensorCatalogLoaded();
    res.json({ ok: true, catalog: getSensorCatalogList() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/sensors/catalog/query", async (req, res) => {
  try {
    const reqType =
      req.body && req.body.sensor_type !== undefined && Number.isInteger(Number(req.body.sensor_type))
        ? Number(req.body.sensor_type)
        : -1;
    const cmd = { type: "sensor_schema_query", sensor_type: reqType };
    broadcast(cmd, null);
    console.log("[sensor-catalog] Broadcasted manual sensor_schema_query:", JSON.stringify(cmd));
    res.json({ ok: true, command: cmd, clients: wss.clients.size });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/nodes/freq", (req, res) => {
  res.json({ ok: true, nodes: Object.fromEntries(nodeFreqStates) });
});

app.post("/api/nodes/:mac/freq", (req, res) => {
  try {
    const target = decodeURIComponent(req.params.mac || "").trim() || "all";
    const { freq_hz, action, port, port_freqs } = req.body || {};
    const cmd = {
      type: "set_mode",
      target,
      action: action || "set",
      timestamp: Math.floor(Date.now() / 1000),
    };
    if (Array.isArray(port_freqs) && port_freqs.length >= 3) {
      const pf = port_freqs.slice(0, 3).map((v) => Math.round(Number(v)));
      if (pf.some((v) => !Number.isFinite(v) || v < 0 || v > 10000)) {
        return res.status(400).json({ ok: false, error: "port_freqs values must be 0..10000 Hz" });
      }
      cmd.port_freqs = pf;
    } else if (cmd.action !== "get" && freq_hz !== undefined) {
      const hz = Math.max(0, Math.min(10000, Math.round(Number(freq_hz))));
      if (!Number.isFinite(hz)) {
        return res.status(400).json({ ok: false, error: "Invalid freq_hz" });
      }
      cmd.freq_hz = hz;
      if (port !== undefined) {
        const p = Math.round(Number(port));
        if (!Number.isInteger(p) || p < 0 || p > 3) {
          return res.status(400).json({ ok: false, error: "port must be 0..3" });
        }
        cmd.port = p;
      }
    }
    recordDesiredNodeFreq(cmd);
    broadcast(cmd, null);
    console.log("[node-freq] Dispatched set_mode:", JSON.stringify(cmd));
    res.json({ ok: true, command: cmd, clients: wss.clients.size });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/api/nodes/:mac/ports/:port/freq", (req, res) => {
  try {
    const target = decodeURIComponent(req.params.mac || "").trim() || "all";
    const port = Math.round(Number(req.params.port));
    if (!Number.isInteger(port) || port < 1 || port > 3) {
      return res.status(400).json({ ok: false, error: "port must be 1..3" });
    }
    const { freq_hz, read_freq_hz, action } = req.body || {};
    const cmd = {
      type: "set_mode",
      target,
      port,
      action: action || "set",
      timestamp: Math.floor(Date.now() / 1000),
    };
    if (cmd.action !== "get") {
      if (freq_hz !== undefined) {
        const parsed = Number(freq_hz);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10000) {
          return res.status(400).json({ ok: false, error: "freq_hz must be between 0 and 10000 Hz" });
        }
        cmd.freq_hz = Math.round(parsed);
      }
      if (read_freq_hz !== undefined) {
        const parsedRead = Number(read_freq_hz);
        if (!Number.isFinite(parsedRead) || parsedRead < -1 || parsedRead > 1000) {
          return res.status(400).json({ ok: false, error: "read_freq_hz must be between 0 and 1000 Hz (or -1 for default)" });
        }
        cmd.read_freq_hz = Number(parsedRead.toFixed(2));
      }
    }
    recordDesiredNodeFreq(cmd);
    broadcast(cmd, null);
    console.log("[node-freq] Dispatched per-port set_mode:", JSON.stringify(cmd));
    res.json({ ok: true, command: cmd, clients: wss.clients.size });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

server.listen(PORT, HOST, () => {
  logMachineLanHint(PORT);
  startMdns(PORT);
});

const LOCAL_BRIDGE_CONFIG_FILE = path.join(__dirname, "local-bridge-config.json");
const DEFAULT_LOCAL_BRIDGE_URL = process.env.LOCAL_GATEWAY_WS || "ws://192.168.4.1/ws";

function loadLocalBridgeConfig() {
  const fallback = {
    mode: process.env.LOCAL_GATEWAY_WS ? "local_ap" : "auto",
    url: DEFAULT_LOCAL_BRIDGE_URL,
  };
  try {
    if (fs.existsSync(LOCAL_BRIDGE_CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(LOCAL_BRIDGE_CONFIG_FILE, "utf8"));
      if (parsed && typeof parsed === "object") {
        const m = String(parsed.mode || "").trim().toLowerCase();
        const u = String(parsed.url || "").trim();
        return {
          mode: ["off", "auto", "local_ap"].includes(m) ? m : fallback.mode,
          url: /^wss?:\/\/.+/i.test(u) ? u : fallback.url,
        };
      }
    }
  } catch (err) {
    console.warn("[local-bridge] Failed to read config file:", err.message);
  }
  return fallback;
}

const localBridgeConfig = loadLocalBridgeConfig();
let localBridgeWs = null;
let localBridgeTimer = null;
let localBridgeMonitorInterval = null;
const localBridgeRuntime = {
  connected: false,
  status: "disabled",
  detectedApIp: "",
  gwId: "",
  gwMac: "",
  lastConnectedAt: "",
  lastError: "",
};

function saveLocalBridgeConfig() {
  try {
    fs.writeFileSync(
      LOCAL_BRIDGE_CONFIG_FILE,
      JSON.stringify(localBridgeConfig, null, 2),
      "utf8"
    );
  } catch (err) {
    console.warn("[local-bridge] Failed to save config file:", err.message);
  }
}

function detectLaptopGatewayApIp() {
  try {
    const addrs = listIPv4Addresses();
    const match = addrs.find((x) => /^192\.168\.4\./.test(x.address) && x.address !== "192.168.4.1");
    return match ? match.address : "";
  } catch {
    return "";
  }
}

function getLocalBridgeSnapshot() {
  const detectedApIp = detectLaptopGatewayApIp();
  localBridgeRuntime.detectedApIp = detectedApIp;
  return {
    mode: localBridgeConfig.mode,
    url: localBridgeConfig.url,
    connected: Boolean(localBridgeWs && localBridgeWs.readyState === 1),
    status: localBridgeRuntime.status,
    detectedApIp,
    gwId: localBridgeRuntime.gwId,
    gwMac: localBridgeRuntime.gwMac,
    lastConnectedAt: localBridgeRuntime.lastConnectedAt,
    lastError: localBridgeRuntime.lastError,
  };
}

function broadcastLocalBridgeStatus() {
  broadcastToDashboards({
    type: "local_bridge_status",
    ...getLocalBridgeSnapshot(),
  });
}

function closeLocalBridgeSocket(reason = "closed") {
  if (localBridgeTimer) {
    clearTimeout(localBridgeTimer);
    localBridgeTimer = null;
  }
  const sock = localBridgeWs;
  localBridgeWs = null;
  localBridgeRuntime.connected = false;
  if (sock) {
    try {
      sock._manualClose = true;
      if (sock.readyState === 0 || sock.readyState === 1) {
        sock.close(1000, reason);
      } else {
        sock.terminate();
      }
    } catch {}
  }
}

function connectLocalBridgeNow() {
  if (localBridgeConfig.mode === "off") {
    localBridgeRuntime.status = "disabled";
    broadcastLocalBridgeStatus();
    return;
  }
  const detectedApIp = detectLaptopGatewayApIp();
  localBridgeRuntime.detectedApIp = detectedApIp;
  if (localBridgeConfig.mode === "auto" && !detectedApIp) {
    closeLocalBridgeSocket("not_on_ap_subnet");
    if (localBridgeRuntime.status !== "waiting_ap_wifi") {
      localBridgeRuntime.status = "waiting_ap_wifi";
      localBridgeRuntime.lastError = "";
      broadcastLocalBridgeStatus();
    }
    return;
  }

  if (localBridgeWs && (localBridgeWs.readyState === 0 || localBridgeWs.readyState === 1)) {
    return;
  }

  const targetUrl = localBridgeConfig.url;
  localBridgeRuntime.status = "connecting";
  localBridgeRuntime.lastError = "";
  broadcastLocalBridgeStatus();
  console.log(`[local-bridge] Connecting to Gateway SoftAP at ${targetUrl}...`);

  let ws;
  try {
    const wsOpts = { handshakeTimeout: 10000 };
    if (detectedApIp) {
      wsOpts.localAddress = detectedApIp;
    }
    ws = new WebSocket(targetUrl, wsOpts);
  } catch (err) {
    localBridgeRuntime.status = "reconnecting";
    localBridgeRuntime.lastError = err.message;
    broadcastLocalBridgeStatus();
    scheduleLocalBridgeReconnect();
    return;
  }

  localBridgeWs = ws;
  ws.isOutboundBridge = true;
  ws.isDeviceClient = true;
  ws.isAlive = true;

  ws.on("open", () => {
    if (localBridgeWs !== ws) return;
    localBridgeRuntime.connected = true;
    localBridgeRuntime.status = "connected";
    localBridgeRuntime.lastConnectedAt = new Date().toISOString();
    localBridgeRuntime.lastError = "";
    console.log(`[local-bridge] Connected to Gateway SoftAP (${targetUrl})`);
    broadcastLocalBridgeStatus();
  });

  ws.on("error", (err) => {
    if (localBridgeWs !== ws) return;
    localBridgeRuntime.lastError = err && err.message ? err.message : "Connection error";
    if (localBridgeRuntime.status !== "reconnecting") {
      console.warn(`[local-bridge] Socket error (${targetUrl}): ${localBridgeRuntime.lastError}`);
    }
  });

  attachWsSession(ws, targetUrl, { isOutboundBridge: true });

  ws.on("close", () => {
    if (localBridgeWs === ws) {
      localBridgeWs = null;
    }
    localBridgeRuntime.connected = false;
    if (ws._manualClose || localBridgeConfig.mode === "off") {
      localBridgeRuntime.status = localBridgeConfig.mode === "off" ? "disabled" : "waiting_ap_wifi";
      broadcastLocalBridgeStatus();
      return;
    }
    localBridgeRuntime.status = "reconnecting";
    broadcastLocalBridgeStatus();
    scheduleLocalBridgeReconnect();
  });
}

function scheduleLocalBridgeReconnect() {
  if (localBridgeTimer) return;
  if (localBridgeConfig.mode === "off") return;
  localBridgeTimer = setTimeout(() => {
    localBridgeTimer = null;
    connectLocalBridgeNow();
  }, 3000);
}

function reconcileLocalBridge() {
  if (localBridgeConfig.mode === "off") {
    closeLocalBridgeSocket("mode_off");
    if (localBridgeRuntime.status !== "disabled") {
      localBridgeRuntime.status = "disabled";
      localBridgeRuntime.lastError = "";
      broadcastLocalBridgeStatus();
    }
    return;
  }

  const detectedApIp = detectLaptopGatewayApIp();
  localBridgeRuntime.detectedApIp = detectedApIp;

  if (localBridgeConfig.mode === "auto") {
    if (!detectedApIp) {
      if (localBridgeWs) {
        console.log("[local-bridge] Laptop left 192.168.4.x subnet -> closing AP bridge");
        closeLocalBridgeSocket("left_ap_subnet");
      }
      if (localBridgeRuntime.status !== "waiting_ap_wifi") {
        localBridgeRuntime.status = "waiting_ap_wifi";
        localBridgeRuntime.lastError = "";
        broadcastLocalBridgeStatus();
      }
      return;
    }
  }

  if (!localBridgeWs || (localBridgeWs.readyState !== 0 && localBridgeWs.readyState !== 1)) {
    connectLocalBridgeNow();
  }
}

function restartLocalBridge() {
  closeLocalBridgeSocket("restarting");
  reconcileLocalBridge();
}

async function shutdown(signal) {
  console.log(`[server] ${signal} received, shutting down`);
  if (localBridgeMonitorInterval) {
    clearInterval(localBridgeMonitorInterval);
    localBridgeMonitorInterval = null;
  }
  closeLocalBridgeSocket("shutdown");
  stopMdns();
  try {
    if (typeof store.flushHighRateBatches === "function") {
      await store.flushHighRateBatches();
    }
  } catch (e) {
    console.error("[db] Final high-rate flush failed:", e.message);
  }
  try {
    wss.clients.forEach((c) => {
      try { c.terminate(); } catch (_) {}
    });
    if (typeof server.closeAllConnections === "function") {
      server.closeAllConnections();
    }
  } catch (_) {}
  setTimeout(() => process.exit(0), 1500).unref();
  server.close(() => process.exit(0));
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));

function broadcast(data, except) {
  const payload = typeof data === "string" ? data : JSON.stringify(data);
  wss.clients.forEach((client) => {
    if (client === except) return;
    if (client.readyState === 1) client.send(payload);
  });
  if (localBridgeWs && localBridgeWs !== except && localBridgeWs.readyState === 1) {
    localBridgeWs.send(payload);
  }
}

function broadcastToDashboards(data, except) {
  const payload = typeof data === "string" ? data : JSON.stringify(data);
  wss.clients.forEach((client) => {
    if (client === except || client.isDeviceClient) return;
    if (client.readyState === 1) client.send(payload);
  });
}

function sendToDeviceClients(data, targetGwId = "") {
  const payload = typeof data === "string" ? data : JSON.stringify(data);
  const wantGw = String(targetGwId || "").trim().toLowerCase();
  const deviceSockets = [];
  wss.clients.forEach((client) => {
    if (client.isDeviceClient && client.readyState === 1) {
      deviceSockets.push(client);
    }
  });
  if (localBridgeWs && localBridgeWs.readyState === 1) {
    deviceSockets.push(localBridgeWs);
  }

  let matched = 0;
  if (wantGw && wantGw !== "all" && wantGw !== "gw-default") {
    for (const client of deviceSockets) {
      const cGw = String(client.gwId || "").trim().toLowerCase();
      const cMac = String(client.gwMac || "").trim().toLowerCase();
      if (cGw === wantGw || cMac === wantGw) {
        client.send(payload);
        matched++;
      }
    }
  }

  if (matched > 0) return matched;

  for (const client of deviceSockets) {
    client.send(payload);
    matched++;
  }
  return matched;
}

/**
 * Split 1 or more concatenated MSBIN frames (0xAA 0x55 <len:u16_le> <payload> <crc16:u16_le>)
 * sent inside a single coalesced WebSocket binary packet.
 */
function splitMsbinFrames(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (buf.length < 6 || buf[0] !== 0xaa || buf[1] !== 0x55) {
    return [buf];
  }
  const frames = [];
  let offset = 0;
  while (offset + 6 <= buf.length && buf[offset] === 0xaa && buf[offset + 1] === 0x55) {
    const payloadLen = buf.readUInt16LE(offset + 2);
    const frameLen = payloadLen + 6;
    if (payloadLen < 1 || offset + frameLen > buf.length) {
      break;
    }
    frames.push(buf.subarray(offset, offset + frameLen));
    offset += frameLen;
  }
  return frames.length > 0 && offset === buf.length ? frames : [buf];
}

function attachWsSession(ws, ip, { isOutboundBridge = false } = {}) {
  ws.isAlive = true;
  ws.lastRxMs = Date.now();
  ws.isDeviceClient = Boolean(isOutboundBridge);
  ws.on('pong', () => {
    ws.isAlive = true;
    ws.lastRxMs = Date.now();
  });

  const state = { uartCarry: "", gwId: null, gwMac: null, meshId: null, clientType: null };

  // MUST attach listeners SYNCHRONOUSLY to avoid missing early messages
  ws.on("message", async (raw, isBinary) => {
    ws.isAlive = true;
    ws.lastRxMs = Date.now();
    if (isBinary) {
      ws.isDeviceClient = true;
      const receivedAt = new Date();
      const frames = splitMsbinFrames(raw);
      let handledAny = false;

      for (const frame of frames) {
        const binBurst = decodeBinaryHighRateBurst(frame);
        if (binBurst) {
          handledAny = true;
          binBurst.serverRxMs = receivedAt.getTime();
          stampGatewayContext(binBurst, state);
          trackHighRate(binBurst, ip);
          if (
            typeof store.persistHighRateBatch === "function" &&
            shouldPersistHighRateBatch(binBurst)
          ) {
            Promise.resolve(
              store.persistHighRateBatch(binBurst, ip, receivedAt)
            ).catch((error) =>
              console.error("[db] persistHighRateBatch failed:", error.message)
            );
          }
          broadcastToDashboards(binBurst, ws);
          continue;
        }

        const binTelemetry = decodeBinaryTelemetry(frame);
        if (binTelemetry) {
          handledAny = true;
          stampGatewayContext(binTelemetry, state);
          maybeQueryUnknownSensors(binTelemetry, ws, ip);
          trackSeq(binTelemetry, ip);
          logMeshUdpJson(ip, "msbin_v2", 0, binTelemetry);
          Promise.resolve(
            store.persistMeshPacket(binTelemetry, ip, receivedAt)
          ).catch((error) =>
            console.error("[db] persistMeshPacket (msbin_v2) failed:", error.message)
          );
          broadcastToDashboards(binTelemetry, ws);
          continue;
        }

        const binRootStatus = decodeBinaryRootStatus(frame);
        if (binRootStatus) {
          handledAny = true;
          stampGatewayContext(binRootStatus, state);
          if (typeof store.persistRootStatus === "function") {
            Promise.resolve(
              store.persistRootStatus(binRootStatus, ip, receivedAt)
            ).catch((error) =>
              console.error("[db] persistRootStatus (msbin_v3) failed:", error.message)
            );
          }
          broadcastToDashboards(binRootStatus, ws);
          continue;
        }

        const binSensorV4 = decodeBinarySensorV4(frame);
        if (binSensorV4) {
          handledAny = true;
          const pkt = binSensorV4.payload;
          stampGatewayContext(pkt, state);
          const isReplay = Boolean(pkt.replayed);
          const effectiveTime =
            isReplay && Number.isFinite(Number(pkt.t0Ms)) && Number(pkt.t0Ms) >= 1577836800000
              ? new Date(Number(pkt.t0Ms))
              : receivedAt;

          if (binSensorV4.kind === "burst") {
            pkt.serverRxMs = receivedAt.getTime();
            if (!isReplay) trackHighRate(pkt);
            if (
              typeof store.persistHighRateBatch === "function" &&
              shouldPersistHighRateBatch(pkt)
            ) {
              Promise.resolve(
                store.persistHighRateBatch(pkt, ip, effectiveTime)
              ).catch((error) =>
                console.error("[db] persistHighRateBatch (msbin_v4) failed:", error.message)
              );
            }
            /* Also persist a multi-field telemetry summary (~2 Hz) so SQLite History charts
             * have all fields (e.g. MPU9250 Accel X/Y/Z, Gyro, Temp) even at 100..1000 Hz! */
            if (
              !pkt.stressTest &&
              pkt.port >= 1 &&
              pkt.sensorType < 255 &&
              Array.isArray(pkt.latestFields) &&
              pkt.latestFields.length > 0
            ) {
              const sumKey = `${pkt.mac}:${pkt.port}`;
              const nowMs = receivedAt.getTime();
              if (!state.lastBurstSummaryMs) state.lastBurstSummaryMs = new Map();
              const prevSumMs = state.lastBurstSummaryMs.get(sumKey) || 0;
              if (isReplay || nowMs - prevSumMs >= 500) {
                state.lastBurstSummaryMs.set(sumKey, nowMs);
                const summaryPkt = {
                  v: 4,
                  seq: pkt.seq,
                  n: pkt.level,
                  M: pkt.mac,
                  gw_id: pkt.gw_id,
                  mesh_id: pkt.mesh_id,
                  t: formatEpochLocalIso(Math.floor(effectiveTime.getTime() / 1000)),
                  p: [[pkt.port, pkt.sensorType, ...pkt.latestFields]],
                  rateHz: pkt.rateHz,
                  port: pkt.port,
                  t0Ms: pkt.t0Ms,
                  replayed: isReplay,
                  encoding: "msbin_v4_i16_summary",
                };
                Promise.resolve(
                  store.persistMeshPacket(summaryPkt, ip, effectiveTime)
                ).catch((error) =>
                  console.error("[db] persistMeshPacket (v4 burst summary) failed:", error.message)
                );
              }
            }
          } else {
            maybeQueryUnknownSensors(pkt, ws, ip);
            if (!isReplay) trackSeq(pkt, ip);
            logMeshUdpJson(ip, isReplay ? "msbin_v4_replay" : "msbin_v4", 0, pkt);
            Promise.resolve(
              store.persistMeshPacket(pkt, ip, effectiveTime)
            ).catch((error) =>
              console.error("[db] persistMeshPacket (msbin_v4) failed:", error.message)
            );
          }
          /* Replayed history frames go to SQLite without jumping live dashboard cards backward */
          if (!isReplay) {
            broadcastToDashboards(pkt, ws);
          }
          continue;
        }

        const binNodeStatus = decodeBinaryNodeStatusV5(frame);
        if (binNodeStatus) {
          handledAny = true;
          stampGatewayContext(binNodeStatus, state);
          if (Array.isArray(binNodeStatus.err)) {
            const hasSdCapErr = binNodeStatus.err.some((e) => {
              const s = String(e || "").trim().toUpperCase();
              return s === "0X5053" || s === "0X5054";
            });
            if (hasSdCapErr && binNodeStatus.mac) {
              const cachedSd = nodeSdStates.get(String(binNodeStatus.mac).trim().toUpperCase());
              evaluateSdCapacityAlert({
                scope: "node",
                gwId: binNodeStatus.gw_id || state.gwId,
                mac: binNodeStatus.mac,
                usedPct: cachedSd?.used_pct ?? SD_CAP_ALERT_THRESHOLD_PCT,
                state: binNodeStatus.err.some((e) => String(e || "").toUpperCase() === "0X5054") ? "full" : "low",
                totalKb: cachedSd?.total_kb ?? null,
                freeKb: cachedSd?.free_kb ?? null,
                sourceWs: ws,
              });
            }
          }
          Promise.resolve(
            store.persistMeshPacket(binNodeStatus, ip, receivedAt)
          ).catch((error) =>
            console.error("[db] persistMeshPacket (msbin_v5) failed:", error.message)
          );
          if (!binNodeStatus.replayed) {
            broadcastToDashboards(binNodeStatus, ws);
          }
          continue;
        }
      }

      if (!handledAny) {
        console.log(`[ws] RX unknown binary from ${ip}: ${raw.length} bytes`);
        broadcastToDashboards(raw, ws);
      }
      return;
    }
    const text = raw.toString();
    const isQuietRaw =
      text.includes('"type":"burst"') || text.includes('"type":"sd_chunk"');
    if (!isQuietRaw) {
      console.log(`[ws] RX text from ${ip}: ${text}`);
    }

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      console.log(`[ws] Non-JSON text from ${ip}, forwarding as { type: "text" }`);
      broadcast({ type: "text", body: text }, ws);
      return;
    }

    const msgType =
      parsed && typeof parsed === "object"
        ? parsed.type || "unknown"
        : "non-object";
    if (msgType !== "burst" && msgType !== "sd_chunk") {
      console.log(`[ws] Parsed JSON from ${ip}: type=${msgType}`);
    }

    // Track Gateway identity per WebSocket connection
    if (parsed && typeof parsed === "object") {
      if (parsed.clientType) {
        state.clientType = String(parsed.clientType);
        if (state.clientType.toLowerCase() === "esp32") {
          ws.isDeviceClient = true;
        }
      }
      if (parsed.type === "register" || parsed.type === "gateway_status") {
        ws.isDeviceClient = true;
        const macStr = String(parsed.mac || parsed.sta_mac || "").trim();
        if (macStr) {
          state.gwMac = macStr;
          ws.gwMac = macStr;
        }
        const explicitGwId = String(parsed.gw_id || parsed.gwId || "").trim();
        if (explicitGwId) {
          state.gwId = explicitGwId;
        } else if (macStr) {
          state.gwId = deriveGwIdFromMac(macStr);
        }
        if (state.gwId) {
          ws.gwId = state.gwId;
        }
        if (isOutboundBridge) {
          let identityChanged = false;
          if (state.gwId && localBridgeRuntime.gwId !== state.gwId) {
            localBridgeRuntime.gwId = state.gwId;
            identityChanged = true;
          }
          if (state.gwMac && localBridgeRuntime.gwMac !== state.gwMac) {
            localBridgeRuntime.gwMac = state.gwMac;
            identityChanged = true;
          }
          if (identityChanged) {
            broadcastLocalBridgeStatus();
          }
        }
        const explicitMeshId = String(parsed.mesh_id || parsed.meshId || "").trim();
        if (explicitMeshId) {
          state.meshId = explicitMeshId;
        } else if (!state.meshId) {
          state.meshId = "mesh-default";
        }
        if (parsed.type === "gateway_status") {
          stampGatewayContext(parsed, state);
          evaluateSdCapacityAlert({
            scope: "gateway",
            gwId: parsed.gw_id || state.gwId,
            mac: parsed.mac || state.gwMac,
            usedPct: parsed.sd_used_pct,
            state: parsed.sd_state,
            totalKb: parsed.sd_total_mb != null ? Math.round(Number(parsed.sd_total_mb) * 1024) : null,
            freeKb: parsed.sd_free_mb != null ? Math.round(Number(parsed.sd_free_mb) * 1024) : null,
            sourceWs: ws,
          });
        }
        if (parsed.type === "register" && typeof store.recordGatewayConnectionEvent === "function") {
          Promise.resolve(
            store.recordGatewayConnectionEvent({
              gw_id: state.gwId || "gw-default",
              mesh_id: state.meshId || "mesh-default",
              mac: state.gwMac || "",
              event_type: "connected",
              reason: "WS_REGISTER",
              source_ip: ip,
            })
          ).catch((error) =>
            console.error("[db] recordGatewayConnectionEvent (register) failed:", error.message)
          );
        }
      }

      // Server-side authoritative auto-reply for Gateway/Node RTC sync requests
      const isTimeSyncReq =
        parsed.type === "request_time_sync" ||
        (parsed.type === "sync_time" &&
          (parsed.action === "get_time" || (!parsed.timestamp && !parsed.year)));
      if (isTimeSyncReq) {
        const syncReply = buildSyncTimePayload(new Date());
        if (ws.readyState === 1) {
          ws.send(JSON.stringify(syncReply));
          console.log(`[time] Replied sync_time to ${ip}: ${syncReply.datetime}`);
        }
        return;
      }
      // Record desired node frequency whenever a browser dispatches set_mode over WebSocket
      if (parsed.type === "set_mode" && !ws.isDeviceClient) {
        recordDesiredNodeFreq(parsed);
      }

      // Cache per-node telemetry send frequency reported from Mesh Nodes
      if (parsed.type === "node_freq_status") {
        ws.isDeviceClient = true;
        stampGatewayContext(parsed, state);
        handleIncomingNodeFreqStatus(parsed, state, ws);
        return;
      }

      // Gateway-scoped routing for node_power_cmd (especially 2-way mesh_pair_* commands)
      if (parsed.type === "node_power_cmd") {
        const targetGwId = String(parsed.gw_id || parsed.gwId || "").trim();
        if (targetGwId && targetGwId !== "all") {
          sendToDeviceClients(parsed, targetGwId);
          return;
        }
      }

      // 2-Way Mesh Pairing status & unbind notifications from Root -> Dashboards
      if (parsed.type === "mesh_pair_status") {
        ws.isDeviceClient = true;
        stampGatewayContext(parsed, state);
        const gwKey = String(parsed.gw_id || state.gwId || "gw-default").trim() || "gw-default";
        gatewayPairStates.set(gwKey, {
          ...parsed,
          gw_id: gwKey,
          updatedAtIso: new Date().toISOString(),
        });
        broadcastToDashboards(parsed, ws);
        return;
      }

      if (parsed.type === "mesh_pair_unbound") {
        ws.isDeviceClient = true;
        stampGatewayContext(parsed, state);
        broadcastToDashboards(parsed, ws);
        return;
      }

      // Remote SD Card Management relay (Dashboard <-> Gateway / Mesh Node)
      if (parsed.type === "sd_cmd") {
        const targetGwId = String(parsed.gw_id || parsed.gwId || "").trim();
        const sentCount = sendToDeviceClients(parsed, targetGwId);
        if (sentCount === 0 && ws.readyState === 1) {
          ws.send(
            JSON.stringify({
              type: "sd_resp",
              scope: parsed.scope || "gateway",
              gw_id: targetGwId,
              mac: parsed.target || "",
              req_id: parsed.req_id || "",
              action: parsed.action || "status",
              ok: false,
              error: "NO_GATEWAY_CONNECTED",
            })
          );
        }
        return;
      }

      if (parsed.type === "sd_resp" || parsed.type === "sd_chunk") {
        ws.isDeviceClient = true;
        stampGatewayContext(parsed, state);
        if (parsed.type === "sd_resp") {
          const respScope = parsed.scope === "node" ? "node" : "gateway";
          if (respScope === "node" && parsed.mac) {
            const macKey = String(parsed.mac).trim().toUpperCase();
            const prevSd = nodeSdStates.get(macKey) || {};
            const mergedSd = {
              ...prevSd,
              mac: macKey,
              gw_id: parsed.gw_id || state.gwId || prevSd.gw_id || "gw-default",
              state: parsed.state ?? prevSd.state ?? "unknown",
              mounted: parsed.mounted !== undefined ? Boolean(parsed.mounted) : Boolean(prevSd.mounted),
              total_kb: parsed.total_kb != null ? Number(parsed.total_kb) : (prevSd.total_kb ?? 0),
              free_kb: parsed.free_kb != null ? Number(parsed.free_kb) : (prevSd.free_kb ?? 0),
              used_pct: parsed.used_pct != null ? Number(parsed.used_pct) : (prevSd.used_pct ?? 0),
              boot_cnt: parsed.boot_cnt != null ? Number(parsed.boot_cnt) : (prevSd.boot_cnt ?? 0),
              outage_count: parsed.outage_count != null ? Number(parsed.outage_count) : (prevSd.outage_count ?? 0),
              replayed_frames: parsed.replayed_frames != null ? Number(parsed.replayed_frames) : (prevSd.replayed_frames ?? 0),
              ram_drops: parsed.ram_drops != null ? Number(parsed.ram_drops) : (prevSd.ram_drops ?? 0),
              cur_dir: parsed.cur_dir !== undefined ? String(parsed.cur_dir) : (prevSd.cur_dir ?? ""),
              cur_file: parsed.cur_file !== undefined ? String(parsed.cur_file) : (prevSd.cur_file ?? ""),
              updatedAtIso: new Date().toISOString(),
            };
            nodeSdStates.set(macKey, mergedSd);
            evaluateSdCapacityAlert({
              scope: "node",
              gwId: mergedSd.gw_id,
              mac: macKey,
              usedPct: mergedSd.used_pct,
              state: mergedSd.state,
              totalKb: mergedSd.total_kb,
              freeKb: mergedSd.free_kb,
              sourceWs: ws,
            });
          } else if (respScope === "gateway") {
            evaluateSdCapacityAlert({
              scope: "gateway",
              gwId: parsed.gw_id || state.gwId,
              mac: parsed.mac || state.gwMac,
              usedPct: parsed.used_pct,
              state: parsed.state,
              totalKb: parsed.total_kb,
              freeKb: parsed.free_kb,
              sourceWs: ws,
            });
          }
        }
        broadcastToDashboards(parsed, ws);
        return;
      }

      // Dynamic sensor catalog response from Root / Child Node
      if (parsed.type === "sensor_schema_info") {
        const normalized = normalizeSensorSchemaPayload(parsed);
        if (normalized) {
          applySensorSchemaToMemory(normalized);
          pendingSchemaQueries.delete(normalized.sensor_type);
          try {
            const saved = await store.upsertSensorSchema(normalized);
            applySensorSchemaToMemory(saved);
            console.log(
              `[sensor-catalog] Registered sensor_type=${saved.sensor_type} (${saved.name} / ${saved.display_name}, ${saved.read_freq_hz} Hz, ${saved.fields.length} fields)`
            );
          } catch (err) {
            console.error("[sensor-catalog] upsertSensorSchema failed:", err.message);
          }
          broadcastToDashboards(
            {
              type: "sensor_catalog_update",
              sensor: sensorCatalogMap.get(normalized.sensor_type),
              catalog: getSensorCatalogList(),
            },
            ws
          );
        }
        return;
      }
    }

    const receivedAt = new Date();
    let outboundPayload = parsed;
    let shouldSkipFinalBroadcast = false;
    try {
      const burstBatch = decodeHighRateBurst(parsed);
      if (burstBatch) {
        burstBatch.serverRxMs = receivedAt.getTime();
        stampGatewayContext(burstBatch, state);
        trackHighRate(burstBatch, ip);
        outboundPayload = burstBatch;
        if (
          typeof store.persistHighRateBatch === "function" &&
          shouldPersistHighRateBatch(burstBatch)
        ) {
          Promise.resolve(
            store.persistHighRateBatch(burstBatch, ip, receivedAt)
          ).catch((error) =>
            console.error("[db] persistHighRateBatch failed:", error.message)
          );
        }
      }

      const uartPackets = parseUartFrames(parsed, state);
      uartPackets.forEach(({ idx, obj }) => {
        stampGatewayContext(obj, state);
        if (obj && obj.type === "mesh_pair_status") {
          const gwKey = String(obj.gw_id || state.gwId || "gw-default").trim() || "gw-default";
          gatewayPairStates.set(gwKey, {
            ...obj,
            gw_id: gwKey,
            updatedAtIso: new Date().toISOString(),
          });
          broadcastToDashboards(obj, ws);
          return;
        }
        if (obj && obj.type === "mesh_pair_unbound") {
          broadcastToDashboards(obj, ws);
          return;
        }
        if (obj && obj.type === "node_freq_status") {
          handleIncomingNodeFreqStatus(obj, state, ws);
          return;
        }
        maybeQueryUnknownSensors(obj, ws, ip);
        trackSeq(obj, ip);
        logMeshUdpJson(ip, "uart_rx", idx, obj);
        Promise.resolve(store.persistMeshPacket(obj, ip, receivedAt)).catch(
          (error) =>
            console.error("[db] persistMeshPacket failed:", error.message)
        );
      });

      if (looksLikeMeshUdpJson(parsed)) {
        stampGatewayContext(parsed, state);
        maybeQueryUnknownSensors(parsed, ws, ip);
        trackSeq(parsed, ip);
        logMeshUdpJson(ip, "mesh", 0, parsed);
        Promise.resolve(store.persistMeshPacket(parsed, ip, receivedAt)).catch(
          (error) =>
            console.error("[db] persistMeshPacket failed:", error.message)
        );
      }
      
      if (
        parsed &&
        parsed.type === "gateway_status" &&
        typeof store.persistGatewayStatus === "function"
      ) {
        Promise.resolve(
          store.persistGatewayStatus(parsed, ip, receivedAt)
        ).catch((error) =>
          console.error("[db] persistGatewayStatus failed:", error.message)
        );
      }

      if (
        parsed &&
        parsed.type === "gateway_outage" &&
        typeof store.recordGatewayConnectionEvent === "function"
      ) {
        stampGatewayContext(parsed, state);
        console.log(
          `[outage] Gateway ${parsed.gw_id || state.gwId} recovered: ${parsed.start_time} -> ${parsed.end_time} (${parsed.duration_s}s, ${parsed.buffered_frames} frames buffered)`
        );
        Promise.resolve(
          store.recordGatewayConnectionEvent({
            gw_id: parsed.gw_id || state.gwId || "gw-default",
            mesh_id: parsed.mesh_id || state.meshId || "mesh-default",
            mac: parsed.mac || state.gwMac || "",
            event_type: "outage",
            start_time: parsed.start_time || "",
            end_time: parsed.end_time || "",
            duration_s: parsed.duration_s || 0,
            reason: parsed.reason || "SERVER_DISCONNECTED",
            buffered_frames: parsed.buffered_frames || 0,
            ws_reconnect_count: parsed.ws_reconnect_count || 0,
            source_ip: ip,
          })
        ).catch((error) =>
          console.error("[db] recordGatewayConnectionEvent (outage) failed:", error.message)
        );
      }

      if (
        parsed &&
        parsed.type === "root_status" &&
        typeof store.persistRootStatus === "function"
      ) {
        stampGatewayContext(parsed, state);
        Promise.resolve(
          store.persistRootStatus(parsed, ip, receivedAt)
        ).catch((error) =>
          console.error("[db] persistRootStatus failed:", error.message)
        );
      }

      // Handle OTA status/progress reports from Gateway / Mesh Nodes
      if (parsed && (parsed.type === "ota_progress" || parsed.type === "ota_status")) {
        const jobId = parsed.jobId;
        const status = parsed.status || (parsed.percent === 100 ? "Success" : "In progress");
        const progress = Number(parsed.percent ?? parsed.progress ?? 0);
        const bytesRead = Number(parsed.bytes_read || 0);
        const totalBytes = Number(parsed.total_bytes || 0);
        const runningPart = parsed.running_partition || "";
        const targetPart = parsed.target_partition || "";
        const message = parsed.message || parsed.msg || "";
        const errorMsg = parsed.error || parsed.err || (status === "Failed" ? message : "");
        
        let summaryParts = [`Status: ${status}`];
        if (runningPart && targetPart) {
          summaryParts.push(`Partition: ${runningPart} -> ${targetPart}`);
        }
        if (totalBytes > 0) {
          summaryParts.push(`${(bytesRead / 1024).toFixed(1)}KB / ${(totalBytes / 1024).toFixed(1)}KB (${progress}%)`);
        } else {
          summaryParts.push(`${progress}%`);
        }
        if (message) summaryParts.push(message);
        const summary = summaryParts.join(" | ");

        const completedAt = (status === "Completed" || status === "Failed" || status === "Success") ? new Date().toISOString() : null;

        if (jobId) {
          store.updateOtaJobProgress(jobId, { status, progress, summary, errorMsg, completedAt }).catch(e => console.error("[db] updateOtaJobProgress error:", e.message));
        }

        const finalTargetDetail = parsed.targetDetail || parsed.targetMac || (parsed.target === "gateway" ? "gateway" : "all");

        const otaBroadcastPayload = {
          type: "ota_progress",
          jobId,
          target: parsed.target || "gateway",
          targetDetail: finalTargetDetail,
          targetMac: finalTargetDetail,
          mac: parsed.mac || "",
          status,
          progress,
          percent: progress,
          bytes_read: bytesRead,
          total_bytes: totalBytes,
          running_partition: runningPart,
          target_partition: targetPart,
          message,
          summary,
          errorMsg,
        };

        console.log(`[ota] Progress update for ${parsed.target || "gateway"}: [${status} ${progress}%] ${runningPart ? `(${runningPart} -> ${targetPart})` : ""}`);
        broadcastToDashboards(otaBroadcastPayload, ws);
        shouldSkipFinalBroadcast = true;
      }
    } catch (error) {
      console.error(`[ws] Processing JSON from ${ip} failed:`, error.message);
    }

    if (shouldSkipFinalBroadcast) return;

    // Device telemetry/status only goes to dashboard browsers; browser control commands go to all (including Gateways)
    if (ws.isDeviceClient) {
      broadcastToDashboards(outboundPayload, ws);
    } else {
      broadcast(outboundPayload, ws);
    }
  });

  ws.on("close", () => {
    console.log(`[ws] client disconnected ${ip} (còn ${wss.clients.size})`);
    if (ws.isDeviceClient && state.gwId) {
      const offlineAt = new Date();
      if (typeof store.markGatewayOffline === "function") {
        Promise.resolve(store.markGatewayOffline(state.gwId, offlineAt)).catch((err) =>
          console.error("[db] markGatewayOffline failed:", err.message)
        );
      }
      if (typeof store.recordGatewayConnectionEvent === "function") {
        Promise.resolve(
          store.recordGatewayConnectionEvent({
            gw_id: state.gwId,
            mesh_id: state.meshId || "mesh-default",
            mac: state.gwMac || "",
            event_type: "disconnected",
            reason: "WS_CLOSED",
            source_ip: ip,
            created_at: offlineAt.toISOString(),
          })
        ).catch((err) =>
          console.error("[db] recordGatewayConnectionEvent (close) failed:", err.message)
        );
      }
      broadcastToDashboards(
        {
          type: "gateway_disconnected",
          gw_id: state.gwId,
          mesh_id: state.meshId || "mesh-default",
          mac: state.gwMac || "",
          at: offlineAt.toISOString(),
        },
        ws
      );
    }
  });
}

wss.on("connection", async (ws, req) => {
  const ip = clientIpPretty(req.socket.remoteAddress || "");
  console.log(`[ws] client connected ${ip} (tổng ${wss.clients.size})`);
  const serverNet = getServerNetworkInfo();

  attachWsSession(ws, ip, { isOutboundBridge: false });

  // Only send welcome if socket is still open
  if (ws.readyState === 1) {
    let gateways = [];
    try {
      await ensureSensorCatalogLoaded();
      gateways = await store.getGateways();
    } catch (e) {}

    ws.send(
      JSON.stringify({
        type: "welcome",
        t: Date.now(),
        message: "Dashboard WS server",
        serverNet,
        gateways,
        localBridge: getLocalBridgeSnapshot(),
        sensorCatalog: getSensorCatalogList(),
        nodeFreqStates: Object.fromEntries(nodeFreqStates),
        nodeSdStates: Object.fromEntries(nodeSdStates),
        gatewayPairStates: Object.fromEntries(gatewayPairStates),
        sdCapacityAlerts: Array.from(sdCapAlertState.values()),
      })
    );
  }
});

// Start periodic Local AP Bridge watcher (auto-detects 192.168.4.x or direct local_ap mode)
setTimeout(() => {
  reconcileLocalBridge();
  localBridgeMonitorInterval = setInterval(() => {
    reconcileLocalBridge();
  }, 3000);
}, 1000);

// --- WebSocket Heartbeat Interval ---
const interval = setInterval(() => {
  const nowMs = Date.now();
  wss.clients.forEach((ws) => {
    const idleMs = nowMs - (ws.lastRxMs || 0);
    if (ws.isAlive === false && idleMs > 45000) {
      console.log("[ws] Terminating zombie connection");
      return ws.terminate();
    }
    if (idleMs >= 25000) {
      ws.isAlive = false;
      try { ws.ping(); } catch (_) {}
    }
  });
  if (localBridgeWs && localBridgeWs.readyState === 1) {
    const bridgeIdleMs = nowMs - (localBridgeWs.lastRxMs || 0);
    if (localBridgeWs.isAlive === false && bridgeIdleMs > 45000) {
      console.log(`[local-bridge] Terminating unresponsive Gateway AP socket (idle ${Math.round(bridgeIdleMs / 1000)}s)`);
      localBridgeWs.terminate();
    } else if (bridgeIdleMs >= 25000) {
      localBridgeWs.isAlive = false;
      try { localBridgeWs.ping(); } catch (_) {}
    }
  }
}, 30000);

wss.on('close', () => {
  clearInterval(interval);
});

setInterval(() => {
  if (seqStats.size === 0) return;
  const updates = {};
  const now = new Date();
  
  for (const [ip, stat] of seqStats.entries()) {
    if (stat.count > 0) {
      const lost = Math.max(0, Number(stat.lost || 0));
      const expected = stat.count + lost;
      const loss = expected > 0 ? (lost / expected) * 100 : 0;
      updates[ip] = Number(loss.toFixed(2));
      
      const lossPkt = {
        v: stat.schemaVersion || 1,
        n: stat.meshLevel,
        M: ip,
        gw_id: stat.gw_id || "gw-default",
        mesh_id: stat.mesh_id || "mesh-default",
        packetloss: updates[ip],
        p: [],
        _packetLossOnly: true,
      };
      store.persistMeshPacket(lossPkt, stat.sourceIp || "127.0.0.1", now);
    }
  }
  
  if (Object.keys(updates).length > 0) {
    broadcastToDashboards({ type: "packetloss_update", data: updates }, null);
  }
  seqStats.clear();
}, 10000);

setInterval(() => {
  if (highRateStats.size === 0) return;
  for (const [mac, st] of highRateStats.entries()) {
    const lost = Math.max(0, Number(st.lost || 0));
    const actualHz = (st.samples / 5).toFixed(1);
    console.log(
      `[highrate] MAC=${mac} target=${st.rateHz}Hz actual=${actualHz}Hz batches=${st.batches}/5s lostBatches=${lost}`
    );
  }
  highRateStats.clear();
}, 5000);

let cachedHostInfo = null;
async function getHostInfo() {
  if (cachedHostInfo) return cachedHostInfo;
  try {
    const [cpu, osInfo, sys] = await Promise.all([
      si.cpu().catch(() => ({})),
      si.osInfo().catch(() => ({})),
      si.system().catch(() => ({})),
    ]);
    const cpuModel = cpu.brand || os.cpus()[0]?.model || "Unknown CPU";
    const cpuManufacturer = cpu.manufacturer || "";
    cachedHostInfo = {
      cpuBrand: `${cpuManufacturer} ${cpuModel}`.trim(),
      cpuCores: cpu.cores || cpu.physicalCores || os.cpus().length,
      cpuSpeed: cpu.speed ? `${cpu.speed} GHz` : `${(os.cpus()[0]?.speed / 1000).toFixed(2)} GHz`,
      osPlatform: osInfo.platform || os.platform(),
      osDistro: osInfo.distro || os.type(),
      osRelease: osInfo.release || os.release(),
      osArch: osInfo.arch || os.arch(),
      hostname: osInfo.hostname || os.hostname(),
      manufacturer: sys.manufacturer || "Generic System",
      model: sys.model || "Desktop / Server",
      nodeVersion: process.version,
      port: PORT,
    };
    return cachedHostInfo;
  } catch (err) {
    cachedHostInfo = {
      cpuBrand: os.cpus()[0]?.model || "Generic CPU",
      cpuCores: os.cpus().length,
      cpuSpeed: `${(os.cpus()[0]?.speed / 1000).toFixed(2)} GHz`,
      osPlatform: os.platform(),
      osDistro: os.type(),
      osRelease: os.release(),
      osArch: os.arch(),
      hostname: os.hostname(),
      manufacturer: "Generic System",
      model: "Desktop / Server",
      nodeVersion: process.version,
      port: PORT,
    };
    return cachedHostInfo;
  }
}

app.get("/api/system/info", async (req, res) => {
  try {
    const hw = await getHostInfo();
    const [load, mem, temp] = await Promise.all([
      si.currentLoad().catch(() => ({ currentLoad: 0 })),
      si.mem().catch(() => ({ total: os.totalmem(), active: os.totalmem() - os.freemem() })),
      si.cpuTemperature().catch(() => ({ main: null })),
    ]);
    const time = si.time();

    const totalRam = mem.total || os.totalmem();
    const activeRam = mem.active || mem.used || (mem.total - mem.available) || (os.totalmem() - os.freemem());
    const ramUsedPercent = (activeRam / totalRam) * 100;

    res.json({
      hardware: hw,
      metrics: {
        cpuLoadPercent: Number((load.currentLoad || 0).toFixed(1)),
        ramTotalMb: totalRam / 1048576,
        ramUsedMb: activeRam / 1048576,
        ramUsedPercent: Number(ramUsedPercent.toFixed(1)),
        chipTempC: temp.main || null,
        uptimeS: time?.uptime || os.uptime(),
        nodeUptimeS: process.uptime(),
        connectedClients: wss.clients.size,
        receivedAtIso: new Date().toISOString(),
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

setInterval(async () => {
  if (wss.clients.size === 0) return; // Save resources if no clients
  try {
    const hw = await getHostInfo();
    const [load, mem, temp] = await Promise.all([
      si.currentLoad().catch(() => ({ currentLoad: 0 })),
      si.mem().catch(() => ({ total: os.totalmem(), active: os.totalmem() - os.freemem() })),
      si.cpuTemperature().catch(() => ({ main: null })),
    ]);
    const time = si.time();

    const totalRam = mem.total || os.totalmem();
    const activeRam = mem.active || mem.used || (mem.total - mem.available) || (os.totalmem() - os.freemem());
    const ramUsedPercent = (activeRam / totalRam) * 100;

    const metrics = {
      type: "server_metrics",
      cpuLoadPercent: Number((load.currentLoad || 0).toFixed(1)),
      ramTotalMb: totalRam / 1048576,
      ramUsedMb: activeRam / 1048576,
      ramUsedPercent: Number(ramUsedPercent.toFixed(1)),
      chipTempC: temp.main || null,
      uptimeS: time?.uptime || os.uptime(),
      nodeUptimeS: process.uptime(),
      hardware: hw,
      connectedClients: wss.clients.size,
      receivedAtIso: new Date().toISOString(),
    };
    broadcastToDashboards(metrics, null);
  } catch (err) {
    console.error("[metrics] fetch failed:", err.message);
  }
}, 3000);

async function start() {
  try {
    await store.connect();
    console.log(`[db] connected to SQLite database: ${SQLITE_DB_PATH}`);
    await ensureSensorCatalogLoaded();
  } catch (err) {
    console.error(`[db] connect failed:`, err.message);
  }
  console.log(`[ws] server ready on ws://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`);
}

start();
