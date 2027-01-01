/**
 * Client-side decoder for ESP32 SD Card binary log files (DATA.MSB / RETRY.MSB)
 * written by Node (StorageManager.c) and Gateway (SdStorage.c).
 *
 * Supported containers:
 *  - DATA.MSB : [status_flag:1B, 0x00:1B, frame_len:u16_le] + MSBIN frame
 *  - RETRY.MSB: [frame_len:u16_le] + MSBIN frame
 *  - Raw MSBIN stream (0xAA 0x55 ...)
 *
 * Supported MSBIN frame versions:
 *  - v4: Per-port sensor data (float32 1..10Hz & int16 high-rate batch up to 10kHz)
 *  - v5: Node status (0.5Hz + event-driven)
 *  - v2: Legacy multi-port telemetry
 *  - v1: Legacy high-rate burst
 *  - v3: Root status
 */

import * as XLSX from "xlsx";
import { getAllSensorSchemas, getSensorRegistryFields } from "utils/meshUdpJsonSchema";

const SD_STATUS_LABELS = {
  0: "LIVE_OK",
  1: "LOST_ROOT",
  2: "LOST_SERVER",
};

function crc16Ccitt(bytes, start, len) {
  let crc = 0xffff;
  for (let i = 0; i < len; i++) {
    crc ^= bytes[start + i] << 8;
    for (let b = 0; b < 8; b++) {
      if (crc & 0x8000) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc;
}

function readU16LE(bytes, off) {
  return bytes[off] | (bytes[off + 1] << 8);
}

function readI16LE(bytes, off) {
  const v = bytes[off] | (bytes[off + 1] << 8);
  return v & 0x8000 ? v - 0x10000 : v;
}

function readU32LE(bytes, off) {
  return (
    (bytes[off] |
      (bytes[off + 1] << 8) |
      (bytes[off + 2] << 16) |
      (bytes[off + 3] << 24)) >>>
    0
  );
}

function readU64LEAsNumber(bytes, off) {
  const lo = readU32LE(bytes, off);
  const hi = readU32LE(bytes, off + 4);
  return lo + hi * 4294967296;
}

function readFloat32LE(view, byteOffset) {
  const v = view.getFloat32(byteOffset, true);
  return Number.isFinite(v) ? Number(v.toFixed(4)) : 0;
}

function formatMac(bytes, off) {
  const parts = [];
  for (let i = 0; i < 6; i++) {
    parts.push(bytes[off + i].toString(16).padStart(2, "0").toUpperCase());
  }
  return parts.join(":");
}

function formatTimestampMs(epochMs) {
  if (!Number.isFinite(epochMs) || epochMs < 1577836800000) {
    return "";
  }
  const d = new Date(epochMs);
  if (!Number.isFinite(d.getTime())) return "";
  const pad2 = (n) => String(n).padStart(2, "0");
  const pad3 = (n) => String(n).padStart(3, "0");
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(
    d.getHours()
  )}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${pad3(d.getMilliseconds())}`;
}

function getSensorMetaMap() {
  const map = new Map();
  getAllSensorSchemas().forEach((s) => {
    map.set(Number(s.sensorType), {
      name: s.displayName || s.dbName || `SENSOR_${s.sensorType}`,
      fields: Array.isArray(s.fields) ? s.fields : [],
    });
  });
  return map;
}

function fieldColumnName(sensorType, fieldIdx, metaMap) {
  const meta = metaMap.get(sensorType);
  const fields = meta?.fields?.length ? meta.fields : getSensorRegistryFields(sensorType);
  const f = fields[fieldIdx];
  if (f) {
    const key = f.key || `v${fieldIdx}`;
    return f.unit ? `${key} (${f.unit})` : key;
  }
  return `field_${fieldIdx}`;
}

function sensorDisplayName(sensorType, metaMap) {
  const meta = metaMap.get(sensorType);
  return meta?.name || `TYPE_${sensorType}`;
}

function decodeMsbinFrame(bytes, frameOff, frameLen, sourceFile, sdStatus, metaMap, acc) {
  if (frameLen < 10 || bytes[frameOff] !== 0xaa || bytes[frameOff + 1] !== 0x55) {
    acc.crcErrors += 1;
    return;
  }
  const payloadLen = readU16LE(bytes, frameOff + 2);
  if (payloadLen + 6 !== frameLen) {
    acc.crcErrors += 1;
    return;
  }
  const rxCrc = readU16LE(bytes, frameOff + 4 + payloadLen);
  const calcCrc = crc16Ccitt(bytes, frameOff, 4 + payloadLen);
  if (rxCrc !== calcCrc) {
    acc.crcErrors += 1;
    return;
  }

  const pOff = frameOff + 4;
  const ver = bytes[pOff];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (ver === 4) {
    if (payloadLen < 32) {
      acc.crcErrors += 1;
      return;
    }
    const flags = bytes[pOff + 1];
    const meshLevel = bytes[pOff + 2];
    const port = bytes[pOff + 3];
    const mac = formatMac(bytes, pOff + 4);
    const sensorType = bytes[pOff + 10];
    const fieldCount = bytes[pOff + 11];
    const rateHz = readU16LE(bytes, pOff + 12);
    const scaleRaw = readU16LE(bytes, pOff + 14);
    const scale = scaleRaw > 0 ? scaleRaw : 1;
    const sampleCount = readU16LE(bytes, pOff + 16);
    const seq = readU32LE(bytes, pOff + 18);
    const t0Ms = readU64LEAsNumber(bytes, pOff + 22);

    const stressTest = Boolean(flags & 0x01);
    const isFloat32 = Boolean(flags & 0x04);
    const rtcValid = Boolean(flags & 0x08);
    const replayed = Boolean(flags & 0x10);
    const elemSize = isFloat32 ? 4 : 2;

    if (
      sampleCount === 0 ||
      fieldCount === 0 ||
      fieldCount > 8 ||
      32 + sampleCount * fieldCount * elemSize !== payloadLen
    ) {
      acc.crcErrors += 1;
      return;
    }

    acc.v4Frames += 1;
    acc.macs.add(mac);
    const sName = stressTest ? "STRESS_TEST" : sensorDisplayName(sensorType, metaMap);
    acc.sensors.add(sName);

    const colNames = [];
    for (let f = 0; f < fieldCount; f++) {
      const col = stressTest ? "wave_value" : fieldColumnName(sensorType, f, metaMap);
      colNames.push(col);
      acc.fieldColumns.add(col);
    }

    let valOff = pOff + 32;
    const dtMs = rateHz > 0 ? 1000 / rateHz : 0;
    for (let s = 0; s < sampleCount; s++) {
      const epochMs =
        rtcValid && t0Ms >= 1577836800000 ? Math.round(t0Ms + s * dtMs) : 0;
      if (epochMs > 0) {
        if (acc.minEpochMs === 0 || epochMs < acc.minEpochMs) acc.minEpochMs = epochMs;
        if (epochMs > acc.maxEpochMs) acc.maxEpochMs = epochMs;
      }
      const fieldValues = {};
      for (let f = 0; f < fieldCount; f++) {
        const val = isFloat32
          ? readFloat32LE(view, valOff)
          : Number((readI16LE(bytes, valOff) / scale).toFixed(4));
        fieldValues[colNames[f]] = val;
        valOff += elemSize;
      }
      acc.sensorRows.push({
        sourceFile,
        timestamp: formatTimestampMs(epochMs),
        epochMs,
        sdStatus,
        replayed: replayed ? 1 : 0,
        mac,
        meshLevel,
        port,
        sensor: sName,
        rateHz,
        seq,
        sampleIdx: s,
        encoding: isFloat32 ? "msbin_v4_f32" : "msbin_v4_i16",
        values: fieldValues,
      });
    }
    return;
  }

  if (ver === 5) {
    if (payloadLen < 28) {
      acc.crcErrors += 1;
      return;
    }
    const flags = bytes[pOff + 1];
    const meshLevel = bytes[pOff + 2];
    const batteryPct = bytes[pOff + 3];
    const mac = formatMac(bytes, pOff + 4);
    const fwVer = `${bytes[pOff + 10]}.${bytes[pOff + 11]}.${bytes[pOff + 12]}`;
    const errCount = bytes[pOff + 13];
    const parentRssi = bytes[pOff + 14] > 127 ? bytes[pOff + 14] - 256 : bytes[pOff + 14];
    const ioMask = bytes[pOff + 15];
    const seq = readU32LE(bytes, pOff + 16);
    const uptimeS = readU32LE(bytes, pOff + 20);
    const freeHeapKb = readU16LE(bytes, pOff + 24);
    const ramUsedPctRaw = bytes[pOff + 26];
    const cpuLoadPctRaw = bytes[pOff + 27];
    const hasPerf = ramUsedPctRaw > 0 || cpuLoadPctRaw > 0;
    const ramUsedPct = hasPerf ? Math.min(100, ramUsedPctRaw) : "";
    const cpuLoadPct = hasPerf ? Math.min(100, cpuLoadPctRaw) : "";
    if (28 + errCount * 2 > payloadLen) {
      acc.crcErrors += 1;
      return;
    }
    const errs = [];
    for (let i = 0; i < errCount; i++) {
      const code = readU16LE(bytes, pOff + 28 + i * 2);
      errs.push(`0x${code.toString(16).toUpperCase().padStart(4, "0")}`);
    }
    acc.v5Frames += 1;
    acc.macs.add(mac);
    acc.statusRows.push({
      sourceFile,
      sdStatus,
      replayed: flags & 0x20 ? 1 : 0,
      mac,
      meshLevel,
      fwVer,
      batteryPct,
      charging: flags & 0x01 ? 1 : 0,
      rtcValid: flags & 0x02 ? 1 : 0,
      rail5v: flags & 0x04 ? 1 : 0,
      rail3v3: flags & 0x08 ? 1 : 0,
      eventTriggered: flags & 0x10 ? 1 : 0,
      parentRssi,
      ioMask: `0x${ioMask.toString(16).toUpperCase().padStart(2, "0")}`,
      seq,
      uptimeS,
      freeHeapKb,
      ramUsedPct,
      cpuLoadPct,
      errors: errs.join(" "),
      encoding: "msbin_v5",
    });
    return;
  }

  if (ver === 2) {
    if (payloadLen < 24) {
      acc.crcErrors += 1;
      return;
    }
    const flags = bytes[pOff + 1];
    const meshLevel = bytes[pOff + 2];
    const mac = formatMac(bytes, pOff + 4);
    const errCount = bytes[pOff + 13];
    const seq = readU32LE(bytes, pOff + 14);
    const epochSec = readU32LE(bytes, pOff + 18);
    const portCount = bytes[pOff + 22];
    const rtcValid = Boolean(flags & 0x02);
    const epochMs = rtcValid && epochSec >= 1577836800 ? epochSec * 1000 : 0;

    let off = 24 + errCount * 2;
    if (off > payloadLen) {
      acc.crcErrors += 1;
      return;
    }
    acc.legacyFrames += 1;
    acc.macs.add(mac);
    if (epochMs > 0) {
      if (acc.minEpochMs === 0 || epochMs < acc.minEpochMs) acc.minEpochMs = epochMs;
      if (epochMs > acc.maxEpochMs) acc.maxEpochMs = epochMs;
    }
    for (let i = 0; i < portCount; i++) {
      if (off + 3 > payloadLen) break;
      const portId = bytes[pOff + off];
      const sensorType = bytes[pOff + off + 1];
      const fieldCount = bytes[pOff + off + 2];
      off += 3;
      if (off + fieldCount * 4 > payloadLen) break;
      const sName = sensorDisplayName(sensorType, metaMap);
      acc.sensors.add(sName);
      const fieldValues = {};
      for (let f = 0; f < fieldCount; f++) {
        const col = fieldColumnName(sensorType, f, metaMap);
        acc.fieldColumns.add(col);
        fieldValues[col] = readFloat32LE(view, pOff + off);
        off += 4;
      }
      acc.sensorRows.push({
        sourceFile,
        timestamp: formatTimestampMs(epochMs),
        epochMs,
        sdStatus,
        replayed: 0,
        mac,
        meshLevel,
        port: portId,
        sensor: sName,
        rateHz: 1,
        seq,
        sampleIdx: 0,
        encoding: "msbin_v2",
        values: fieldValues,
      });
    }
    return;
  }

  if (ver === 1) {
    if (payloadLen < 30) {
      acc.crcErrors += 1;
      return;
    }
    const flags = bytes[pOff + 1];
    const meshLevel = bytes[pOff + 2];
    const port = bytes[pOff + 3];
    const mac = formatMac(bytes, pOff + 4);
    const rateHz = readU16LE(bytes, pOff + 10);
    const scaleRaw = readU16LE(bytes, pOff + 12);
    const scale = scaleRaw > 0 ? scaleRaw : 1;
    const count = readU16LE(bytes, pOff + 16);
    const seq = readU32LE(bytes, pOff + 18);
    const t0Ms = readU64LEAsNumber(bytes, pOff + 22);
    if (count === 0 || 30 + count * 2 !== payloadLen) {
      acc.crcErrors += 1;
      return;
    }
    acc.legacyFrames += 1;
    acc.macs.add(mac);
    const sName = flags & 0x01 ? "STRESS_TEST" : "BURST_V1";
    acc.sensors.add(sName);
    acc.fieldColumns.add("value");
    const dtMs = rateHz > 0 ? 1000 / rateHz : 0;
    for (let s = 0; s < count; s++) {
      const epochMs = t0Ms >= 1577836800000 ? Math.round(t0Ms + s * dtMs) : 0;
      if (epochMs > 0) {
        if (acc.minEpochMs === 0 || epochMs < acc.minEpochMs) acc.minEpochMs = epochMs;
        if (epochMs > acc.maxEpochMs) acc.maxEpochMs = epochMs;
      }
      const val = Number((readI16LE(bytes, pOff + 30 + s * 2) / scale).toFixed(4));
      acc.sensorRows.push({
        sourceFile,
        timestamp: formatTimestampMs(epochMs),
        epochMs,
        sdStatus,
        replayed: 0,
        mac,
        meshLevel,
        port,
        sensor: sName,
        rateHz,
        seq,
        sampleIdx: s,
        encoding: "msbin_v1",
        values: { value: val },
      });
    }
    return;
  }

  acc.unknownFrames += 1;
}

function parseSingleFileBuffer(arrayBuffer, fileName, metaMap, acc) {
  const bytes = new Uint8Array(arrayBuffer);
  const len = bytes.length;
  const isRetryHint = /retry/i.test(fileName || "");
  let pos = 0;

  while (pos < len) {
    // 1. DATA.MSB 4-byte record header: [status_flag(0..2), 0x00, len_lo, len_hi] + [0xAA, 0x55, payload_len_lo, payload_len_hi, ...]
    if (
      pos + 10 <= len &&
      bytes[pos] <= 2 &&
      bytes[pos + 1] === 0 &&
      bytes[pos + 4] === 0xaa &&
      bytes[pos + 5] === 0x55
    ) {
      const recLen = readU16LE(bytes, pos + 2);
      if (recLen >= 10 && recLen <= 1024 && pos + 4 + recLen <= len) {
        const innerPayloadLen = readU16LE(bytes, pos + 6);
        if (innerPayloadLen + 6 === recLen) {
          const statusFlag = bytes[pos];
          const sdStatus = SD_STATUS_LABELS[statusFlag] || `STATUS_${statusFlag}`;
          if (statusFlag !== 0) acc.offlineFrames += 1;
          decodeMsbinFrame(bytes, pos + 4, recLen, fileName, sdStatus, metaMap, acc);
          pos += 4 + recLen;
          continue;
        }
      }
    }

    // 2. RETRY.MSB 2-byte length header: [len_lo, len_hi] + [0xAA, 0x55, payload_len_lo, payload_len_hi, ...]
    if (pos + 8 <= len && bytes[pos + 2] === 0xaa && bytes[pos + 3] === 0x55) {
      const recLen = readU16LE(bytes, pos);
      if (recLen >= 10 && recLen <= 1024 && pos + 2 + recLen <= len) {
        const innerPayloadLen = readU16LE(bytes, pos + 4);
        if (innerPayloadLen + 6 === recLen) {
          acc.offlineFrames += 1;
          decodeMsbinFrame(
            bytes,
            pos + 2,
            recLen,
            fileName,
            isRetryHint ? "RETRY_OFFLINE" : "BUFFERED_OFFLINE",
            metaMap,
            acc
          );
          pos += 2 + recLen;
          continue;
        }
      }
    }

    // 3. Raw MSBIN frame fallback: [0xAA, 0x55, payload_len_lo, payload_len_hi, ...]
    if (pos + 10 <= len && bytes[pos] === 0xaa && bytes[pos + 1] === 0x55) {
      const payloadLen = readU16LE(bytes, pos + 2);
      const frameLen = payloadLen + 6;
      if (payloadLen >= 4 && frameLen <= 1024 && pos + frameLen <= len) {
        decodeMsbinFrame(bytes, pos, frameLen, fileName, "RAW", metaMap, acc);
        pos += frameLen;
        continue;
      }
    }

    // Resync byte-by-byte past any trailing/corrupt data
    pos += 1;
    acc.skippedBytes += 1;
  }
}

function isSessionJsonlFile(fileName) {
  return /\.jsonl$/i.test(fileName || "") || /^session\.json/i.test(fileName || "");
}

/**
 * Parse a unified SESSION.JSONL text stream into structured session/event rows.
 */
export function parseSessionJsonlText(text, sourceFile = "SESSION.JSONL") {
  const events = [];
  let badLines = 0;
  const lines = String(text || "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj === "object") {
        events.push({ ...obj, _sourceFile: sourceFile, _line: i + 1 });
      } else {
        badLines += 1;
      }
    } catch {
      badLines += 1;
    }
  }
  return { events, badLines };
}

/**
 * Decode a single in-memory Uint8Array / ArrayBuffer (.MSB) directly.
 */
export function decodeMsbBuffer(bufferOrBytes, fileName = "DATA.MSB") {
  const metaMap = getSensorMetaMap();
  const ab =
    bufferOrBytes instanceof ArrayBuffer
      ? bufferOrBytes
      : bufferOrBytes.buffer.slice(
          bufferOrBytes.byteOffset,
          bufferOrBytes.byteOffset + bufferOrBytes.byteLength
        );
  const acc = {
    files: [{ name: fileName, size: ab.byteLength }],
    totalBytes: ab.byteLength,
    v4Frames: 0,
    v5Frames: 0,
    legacyFrames: 0,
    unknownFrames: 0,
    offlineFrames: 0,
    crcErrors: 0,
    skippedBytes: 0,
    minEpochMs: 0,
    maxEpochMs: 0,
    macs: new Set(),
    sensors: new Set(),
    fieldColumns: new Set(),
    sensorRows: [],
    statusRows: [],
    sessionEvents: [],
    jsonlErrors: 0,
  };
  parseSingleFileBuffer(ab, fileName, metaMap, acc);
  return {
    files: acc.files,
    totalBytes: acc.totalBytes,
    v4Frames: acc.v4Frames,
    v5Frames: acc.v5Frames,
    legacyFrames: acc.legacyFrames,
    unknownFrames: acc.unknownFrames,
    offlineFrames: acc.offlineFrames,
    crcErrors: acc.crcErrors,
    skippedBytes: acc.skippedBytes,
    minEpochMs: acc.minEpochMs,
    maxEpochMs: acc.maxEpochMs,
    minTime: formatTimestampMs(acc.minEpochMs),
    maxTime: formatTimestampMs(acc.maxEpochMs),
    macs: Array.from(acc.macs),
    sensors: Array.from(acc.sensors),
    fieldColumns: Array.from(acc.fieldColumns),
    sensorRows: acc.sensorRows,
    statusRows: acc.statusRows,
    sessionEvents: acc.sessionEvents,
    jsonlErrors: acc.jsonlErrors,
  };
}

/**
 * Decode one or more browser File objects (.msb / .bin / SESSION.JSONL) into structured rows.
 * @param {File[]} files
 */
export async function decodeMsbFiles(files) {
  const metaMap = getSensorMetaMap();
  const acc = {
    files: [],
    totalBytes: 0,
    v4Frames: 0,
    v5Frames: 0,
    legacyFrames: 0,
    unknownFrames: 0,
    offlineFrames: 0,
    crcErrors: 0,
    skippedBytes: 0,
    minEpochMs: 0,
    maxEpochMs: 0,
    macs: new Set(),
    sensors: new Set(),
    fieldColumns: new Set(),
    sensorRows: [],
    statusRows: [],
    sessionEvents: [],
    jsonlErrors: 0,
  };

  for (const file of files) {
    if (isSessionJsonlFile(file.name)) {
      const text = await file.text();
      acc.files.push({ name: file.name, size: file.size || text.length, kind: "jsonl" });
      acc.totalBytes += file.size || text.length;
      const parsed = parseSessionJsonlText(text, file.name);
      acc.jsonlErrors += parsed.badLines;
      parsed.events.forEach((ev) => {
        if (ev.mac) acc.macs.add(String(ev.mac));
        acc.sessionEvents.push(ev);
      });
    } else {
      const buf = await file.arrayBuffer();
      acc.files.push({ name: file.name, size: buf.byteLength, kind: "msb" });
      acc.totalBytes += buf.byteLength;
      parseSingleFileBuffer(buf, file.name, metaMap, acc);
    }
  }

  return {
    files: acc.files,
    totalBytes: acc.totalBytes,
    v4Frames: acc.v4Frames,
    v5Frames: acc.v5Frames,
    legacyFrames: acc.legacyFrames,
    unknownFrames: acc.unknownFrames,
    offlineFrames: acc.offlineFrames,
    crcErrors: acc.crcErrors,
    skippedBytes: acc.skippedBytes,
    minEpochMs: acc.minEpochMs,
    maxEpochMs: acc.maxEpochMs,
    minTime: formatTimestampMs(acc.minEpochMs),
    maxTime: formatTimestampMs(acc.maxEpochMs),
    macs: Array.from(acc.macs),
    sensors: Array.from(acc.sensors),
    fieldColumns: Array.from(acc.fieldColumns),
    sensorRows: acc.sensorRows,
    statusRows: acc.statusRows,
    sessionEvents: acc.sessionEvents,
    jsonlErrors: acc.jsonlErrors,
  };
}

function escapeCsvCell(val) {
  if (val === null || val === undefined) return "";
  const s = String(val);
  if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Build UTF-8 BOM CSV text from decoded sensor rows.
 */
export function buildSensorCsvFromDecoded(decoded, includeSourceFile = false) {
  const fieldCols = decoded.fieldColumns || [];
  const headers = [
    ...(includeSourceFile ? ["source_file"] : []),
    "timestamp",
    "epoch_ms",
    "sd_status",
    "replayed",
    "mac",
    "mesh_level",
    "port",
    "sensor",
    "rate_hz",
    "seq",
    "sample_idx",
    ...fieldCols,
    "encoding",
  ];

  const lines = new Array(decoded.sensorRows.length + 1);
  lines[0] = headers.map(escapeCsvCell).join(",");

  for (let i = 0; i < decoded.sensorRows.length; i++) {
    const r = decoded.sensorRows[i];
    const row = [
      ...(includeSourceFile ? [r.sourceFile] : []),
      r.timestamp,
      r.epochMs || "",
      r.sdStatus,
      r.replayed,
      r.mac,
      r.meshLevel,
      r.port,
      r.sensor,
      r.rateHz,
      r.seq,
      r.sampleIdx,
      ...fieldCols.map((c) => (r.values[c] !== undefined ? r.values[c] : "")),
      r.encoding,
    ];
    lines[i + 1] = row.map(escapeCsvCell).join(",");
  }

  return "\uFEFF" + lines.join("\r\n");
}

/**
 * Build UTF-8 BOM CSV text from decoded MSBIN v5 node status rows.
 */
export function buildStatusCsvFromDecoded(decoded, includeSourceFile = false) {
  const headers = [
    ...(includeSourceFile ? ["source_file"] : []),
    "sd_status",
    "replayed",
    "mac",
    "mesh_level",
    "fw_ver",
    "battery_pct",
    "charging",
    "rtc_valid",
    "rail_5v",
    "rail_3v3",
    "event_triggered",
    "parent_rssi_dbm",
    "io_mask",
    "seq",
    "uptime_s",
    "free_heap_kb",
    "ram_used_pct",
    "cpu_load_pct",
    "errors",
    "encoding",
  ];

  const lines = new Array(decoded.statusRows.length + 1);
  lines[0] = headers.map(escapeCsvCell).join(",");

  for (let i = 0; i < decoded.statusRows.length; i++) {
    const r = decoded.statusRows[i];
    const row = [
      ...(includeSourceFile ? [r.sourceFile] : []),
      r.sdStatus,
      r.replayed,
      r.mac,
      r.meshLevel,
      r.fwVer,
      r.batteryPct,
      r.charging,
      r.rtcValid,
      r.rail5v,
      r.rail3v3,
      r.eventTriggered,
      r.parentRssi,
      r.ioMask,
      r.seq,
      r.uptimeS,
      r.freeHeapKb,
      r.ramUsedPct ?? "",
      r.cpuLoadPct ?? "",
      r.errors,
      r.encoding,
    ];
    lines[i + 1] = row.map(escapeCsvCell).join(",");
  }

  return "\uFEFF" + lines.join("\r\n");
}

export function buildSessionEventsCsv(sessionEvents = []) {
  const headers = [
    "source_file",
    "event",
    "ts",
    "role",
    "mac",
    "boot_cnt",
    "fw",
    "reset_reason",
    "closed_cleanly",
    "reason",
    "start_ts",
    "end_ts",
    "duration_s",
    "buffered_frames",
    "free_pct",
    "detail_json",
  ];
  const lines = new Array(sessionEvents.length + 1);
  lines[0] = headers.map(escapeCsvCell).join(",");
  for (let i = 0; i < sessionEvents.length; i++) {
    const ev = sessionEvents[i] || {};
    const { _sourceFile, _line, ...clean } = ev;
    const row = [
      _sourceFile || "",
      ev.ev || "",
      ev.ts || "",
      ev.role || "",
      ev.mac || "",
      ev.boot ?? ev.boot_cnt ?? "",
      ev.fw || "",
      ev.rst || ev.reset_reason || "",
      ev.closed_cleanly !== undefined ? (ev.closed_cleanly ? "true" : "false") : "",
      ev.reason || "",
      ev.start || ev.start_ts || "",
      ev.end || ev.end_ts || "",
      ev.dur_s ?? ev.duration_s ?? "",
      ev.frames ?? ev.buffered_frames ?? "",
      ev.free_pct ?? "",
      JSON.stringify(clean),
    ];
    lines[i + 1] = row.map(escapeCsvCell).join(",");
  }
  return "\uFEFF" + lines.join("\r\n");
}

export function triggerCsvDownload(csvText, fileName) {
  const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function triggerBinaryDownload(bytes, fileName, mimeType = "application/octet-stream") {
  const blob = new Blob([bytes], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Format sampling interval in microseconds as <m>e<n> (Rule R4.2: m has no trailing zero, no decimal dot).
 * Examples: 1 Hz -> 1e6, 0.5 Hz -> 2e6, 2 Hz -> 5e5, 4 Hz -> 25e4, 1000 Hz -> 1e3, 10000 Hz -> 1e2.
 */
export function formatSampleUsR42(rateHz) {
  const hz = Number(rateHz);
  if (!Number.isFinite(hz) || hz <= 0) return "1e6";
  let us = Math.round(1000000 / hz);
  if (us < 1) us = 1;
  let exp = 0;
  while (us >= 10 && us % 10 === 0) {
    us = Math.floor(us / 10);
    exp += 1;
  }
  return `${us}e${exp}`;
}

function sanitizeAsciiId(text, maxLen = 20) {
  if (!text) return "";
  const cleaned = String(text)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, maxLen);
  return cleaned;
}

/**
 * Build standard export filename following Rule R4.1 / R4.4 / R4.5:
 *  - Valid RTC: <node_id>_<unix_s>_<sample_us>.<ext>
 *  - No RTC   : <node_id>_BOOT<NNNN>_<SSSSSS>_<sample_us>.<ext>
 */
export function buildStandardExportFileName(decoded, options = {}) {
  const { nodeName = "", fallbackId = "", bootCnt = 0, ext = "xlsx" } = options;
  const macs = Array.isArray(decoded?.macs) ? decoded.macs : [];
  const rows = Array.isArray(decoded?.sensorRows) ? decoded.sensorRows : [];

  const isGenericName = /^(mesh[\s_-]*node|root[\s_-]*node|gateway|node)$/i.test(
    String(nodeName || "").trim()
  );
  let nodeId = !isGenericName ? sanitizeAsciiId(nodeName, 18) : "";
  if (!nodeId && fallbackId) {
    nodeId = sanitizeAsciiId(fallbackId, 18);
  }
  if (!nodeId) {
    if (macs.length === 1) {
      const hex = String(macs[0]).replace(/[^0-9A-Fa-f]/g, "").toUpperCase();
      nodeId = hex.length >= 6 ? `NODE_${hex.slice(-6)}` : "NODE_01";
    } else if (macs.length > 1) {
      nodeId = "GW_MULTI";
    } else {
      nodeId = "NODE_01";
    }
  }

  // Pick fastest (highest Hz -> smallest sample_us) active rate in decoded rows
  let maxRateHz = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = Number(rows[i].rateHz);
    if (Number.isFinite(r) && r > maxRateHz) maxRateHz = r;
  }
  const sampleUs = formatSampleUsR42(maxRateHz > 0 ? maxRateHz : 1);

  let minEpochMs = Number(decoded?.minEpochMs || 0);
  if (!minEpochMs && rows.length > 0) {
    for (let i = 0; i < rows.length; i++) {
      const ms = Number(rows[i].epochMs || 0);
      if (ms >= 1577836800000 && (minEpochMs === 0 || ms < minEpochMs)) {
        minEpochMs = ms;
      }
    }
  }

  let timePart = "";
  if (minEpochMs >= 1577836800000) {
    timePart = String(Math.floor(minEpochMs / 1000));
  } else {
    let resolvedBoot = Number(bootCnt || 0);
    if (!resolvedBoot && Array.isArray(decoded?.sessionEvents)) {
      const startEv = decoded.sessionEvents.find((e) => e.boot != null || e.boot_cnt != null);
      if (startEv) resolvedBoot = Number(startEv.boot ?? startEv.boot_cnt ?? 0);
    }
    const bootStr = String(Math.max(0, Math.floor(resolvedBoot)) % 10000).padStart(4, "0");
    timePart = `BOOT${bootStr}_000000`;
  }

  // Keep total base name <= 60 chars (R4.5: <= 64 chars incl. extension)
  const cleanExt = String(ext || "xlsx").replace(/^\.+/, "").toLowerCase();
  const base = `${nodeId}_${timePart}_${sampleUs}`.slice(0, 63 - cleanExt.length);
  return `${base}.${cleanExt}`;
}

function makeUniqueSheetName(rawName, usedNames) {
  const base = String(rawName || "Sheet")
    .replace(/[\\/?*[\]:]/g, "_")
    .replace(/\s+/g, "_")
    .slice(0, 31) || "Sheet";
  if (!usedNames.has(base.toLowerCase())) {
    usedNames.add(base.toLowerCase());
    return base;
  }
  for (let i = 2; i < 99; i++) {
    const suffix = `_${i}`;
    const candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    if (!usedNames.has(candidate.toLowerCase())) {
      usedNames.add(candidate.toLowerCase());
      return candidate;
    }
  }
  return `S_${usedNames.size + 1}`;
}

/**
 * Group decoded sensor rows by Port (and MAC if multiple nodes exist in file).
 */
export function groupSensorRowsByPort(decoded) {
  const rows = Array.isArray(decoded?.sensorRows) ? decoded.sensorRows : [];
  const multiNode = Array.isArray(decoded?.macs) && decoded.macs.length > 1;
  const groups = new Map();

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const macShort = String(r.mac || "").replace(/[^0-9A-Fa-f]/g, "").toUpperCase().slice(-6);
    const key = multiNode
      ? `${r.mac}__P${r.port}__${r.sensor}`
      : `P${r.port}__${r.sensor}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        mac: r.mac,
        macShort,
        port: r.port,
        sensor: r.sensor,
        rateHz: r.rateHz,
        fields: new Set(),
        rows: [],
        offlineCount: 0,
        minEpochMs: 0,
        maxEpochMs: 0,
      };
      groups.set(key, g);
    }
    g.rows.push(r);
    if (r.sdStatus && r.sdStatus !== "LIVE_OK" && r.sdStatus !== "RAW") {
      g.offlineCount += 1;
    }
    if (r.epochMs > 0) {
      if (g.minEpochMs === 0 || r.epochMs < g.minEpochMs) g.minEpochMs = r.epochMs;
      if (r.epochMs > g.maxEpochMs) g.maxEpochMs = r.epochMs;
    }
    if (r.values && typeof r.values === "object") {
      Object.keys(r.values).forEach((k) => g.fields.add(k));
    }
  }

  return Array.from(groups.values()).sort((a, b) => {
    if (a.mac !== b.mac) return String(a.mac).localeCompare(String(b.mac));
    if (Number(a.port) !== Number(b.port)) return Number(a.port) - Number(b.port);
    return String(a.sensor).localeCompare(String(b.sensor));
  });
}

function autoFitCols(aoa) {
  if (!Array.isArray(aoa) || aoa.length === 0) return [];
  const colCount = aoa[0].length;
  const widths = new Array(colCount).fill(10);
  const sampleLimit = Math.min(aoa.length, 200);
  for (let r = 0; r < sampleLimit; r++) {
    const row = aoa[r];
    if (!row) continue;
    for (let c = 0; c < colCount; c++) {
      const cellLen = row[c] != null ? String(row[c]).length : 0;
      if (cellLen + 2 > widths[c]) widths[c] = Math.min(cellLen + 2, 34);
    }
  }
  return widths.map((wch) => ({ wch }));
}

/**
 * Export decoded SD data as a multi-sheet Excel (.xlsx) workbook:
 *  - Sheet "Summary": overview & per-port statistics
 *  - One dedicated sheet per sensor port (e.g. "Port1_HTU21D", "Port2_MH-Z14A")
 *  - Sheet "Node_Status" (if MSBIN v5 frames present)
 *  - Sheet "Session_Events" (if SESSION.JSONL events present)
 */
export function triggerExcelWorkbookDownload(decoded, fileName, options = {}) {
  const wb = XLSX.utils.book_new();
  const usedNames = new Set();
  const includeSource = Boolean(options.includeSourceFile ?? (decoded?.files?.length > 1));
  const groups = groupSensorRowsByPort(decoded);
  const multiNode = Array.isArray(decoded?.macs) && decoded.macs.length > 1;

  // Pre-assign unique sheet names for every port group
  const groupSheetMeta = groups.map((g) => {
    const rawName = multiNode
      ? `${g.macShort || "N"}_P${g.port}_${g.sensor}`
      : `Port${g.port}_${g.sensor}`;
    return { ...g, sheetName: makeUniqueSheetName(rawName, usedNames) };
  });

  // 1. Summary Sheet
  const summaryName = makeUniqueSheetName("Summary", usedNames);
  const summaryAoa = [
    ["MSMS SD Card Export Summary (Rule R4.1/R4.4)"],
    ["Export File", fileName],
    ["Nodes (MAC)", (decoded?.macs || []).join(", ") || "—"],
    ["Time Range", decoded?.minTime ? `${decoded.minTime} -> ${decoded.maxTime}` : "—"],
    ["Total Sensor Rows", decoded?.sensorRows?.length || 0],
    ["Status Frames (v5)", decoded?.statusRows?.length || 0],
    ["Offline Marked Frames", decoded?.offlineFrames || 0],
    ["CRC Errors / Skipped Bytes", `${decoded?.crcErrors || 0} / ${decoded?.skippedBytes || 0} B`],
    ["Source Files", (decoded?.files || []).map((f) => f.name).join(", ")],
    [],
    ["Sheet Name", "MAC", "Port", "Sensor", "Rate (Hz)", "Rows", "Offline Rows", "Start Time", "End Time"],
    ...groupSheetMeta.map((g) => [
      g.sheetName,
      g.mac,
      g.port,
      g.sensor,
      g.rateHz,
      g.rows.length,
      g.offlineCount,
      formatTimestampMs(g.minEpochMs) || "—",
      formatTimestampMs(g.maxEpochMs) || "—",
    ]),
  ];
  const summaryWs = XLSX.utils.aoa_to_sheet(summaryAoa);
  summaryWs["!cols"] = autoFitCols(summaryAoa);
  XLSX.utils.book_append_sheet(wb, summaryWs, summaryName);

  // 2. One dedicated sheet per sensor port
  groupSheetMeta.forEach((g) => {
    const fieldCols = Array.from(g.fields);
    const headers = [
      ...(includeSource ? ["source_file"] : []),
      "timestamp",
      "epoch_ms",
      "sd_status",
      "replayed",
      "mac",
      "mesh_level",
      "port",
      "sensor",
      "rate_hz",
      "seq",
      "sample_idx",
      ...fieldCols,
      "encoding",
    ];
    const aoa = new Array(g.rows.length + 1);
    aoa[0] = headers;
    for (let i = 0; i < g.rows.length; i++) {
      const r = g.rows[i];
      aoa[i + 1] = [
        ...(includeSource ? [r.sourceFile] : []),
        r.timestamp,
        r.epochMs || "",
        r.sdStatus,
        r.replayed,
        r.mac,
        r.meshLevel,
        r.port,
        r.sensor,
        r.rateHz,
        r.seq,
        r.sampleIdx,
        ...fieldCols.map((c) => (r.values[c] !== undefined ? r.values[c] : "")),
        r.encoding,
      ];
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!cols"] = autoFitCols(aoa);
    XLSX.utils.book_append_sheet(wb, ws, g.sheetName);
  });

  // 3. Node_Status Sheet (MSBIN v5)
  if (Array.isArray(decoded?.statusRows) && decoded.statusRows.length > 0) {
    const stName = makeUniqueSheetName("Node_Status", usedNames);
    const stHeaders = [
      ...(includeSource ? ["source_file"] : []),
      "sd_status",
      "replayed",
      "mac",
      "mesh_level",
      "fw_ver",
      "battery_pct",
      "charging",
      "rtc_valid",
      "rail_5v",
      "rail_3v3",
      "event_triggered",
      "parent_rssi_dbm",
      "io_mask",
      "seq",
      "uptime_s",
      "free_heap_kb",
      "ram_used_pct",
      "cpu_load_pct",
      "errors",
      "encoding",
    ];
    const stAoa = new Array(decoded.statusRows.length + 1);
    stAoa[0] = stHeaders;
    for (let i = 0; i < decoded.statusRows.length; i++) {
      const r = decoded.statusRows[i];
      stAoa[i + 1] = [
        ...(includeSource ? [r.sourceFile] : []),
        r.sdStatus,
        r.replayed,
        r.mac,
        r.meshLevel,
        r.fwVer,
        r.batteryPct,
        r.charging,
        r.rtcValid,
        r.rail5v,
        r.rail3v3,
        r.eventTriggered,
        r.parentRssi,
        r.ioMask,
        r.seq,
        r.uptimeS,
        r.freeHeapKb,
        r.ramUsedPct ?? "",
        r.cpuLoadPct ?? "",
        r.errors,
        r.encoding,
      ];
    }
    const stWs = XLSX.utils.aoa_to_sheet(stAoa);
    stWs["!cols"] = autoFitCols(stAoa);
    XLSX.utils.book_append_sheet(wb, stWs, stName);
  }

  // 4. Session_Events Sheet (SESSION.JSONL)
  if (Array.isArray(decoded?.sessionEvents) && decoded.sessionEvents.length > 0) {
    const evName = makeUniqueSheetName("Session_Events", usedNames);
    const evHeaders = [
      "source_file",
      "event",
      "ts",
      "role",
      "mac",
      "boot_cnt",
      "fw",
      "reset_reason",
      "closed_cleanly",
      "reason",
      "start_ts",
      "end_ts",
      "duration_s",
      "buffered_frames",
      "free_pct",
      "detail_json",
    ];
    const evAoa = new Array(decoded.sessionEvents.length + 1);
    evAoa[0] = evHeaders;
    for (let i = 0; i < decoded.sessionEvents.length; i++) {
      const ev = decoded.sessionEvents[i] || {};
      const { _sourceFile, _line, ...clean } = ev;
      evAoa[i + 1] = [
        _sourceFile || "",
        ev.ev || "",
        ev.ts || "",
        ev.role || "",
        ev.mac || "",
        ev.boot ?? ev.boot_cnt ?? "",
        ev.fw || "",
        ev.rst || ev.reset_reason || "",
        ev.closed_cleanly !== undefined ? (ev.closed_cleanly ? "true" : "false") : "",
        ev.reason || "",
        ev.start || ev.start_ts || "",
        ev.end || ev.end_ts || "",
        ev.dur_s ?? ev.duration_s ?? "",
        ev.frames ?? ev.buffered_frames ?? "",
        ev.free_pct ?? "",
        JSON.stringify(clean),
      ];
    }
    const evWs = XLSX.utils.aoa_to_sheet(evAoa);
    evWs["!cols"] = autoFitCols(evAoa);
    XLSX.utils.book_append_sheet(wb, evWs, evName);
  }

  const outBuf = XLSX.write(wb, { bookType: "xlsx", type: "array" });
  triggerBinaryDownload(
    outBuf,
    fileName,
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
  return { sheetCount: wb.SheetNames.length, sheetNames: wb.SheetNames };
}
