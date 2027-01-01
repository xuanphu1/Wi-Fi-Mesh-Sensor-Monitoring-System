import type {
  HighRateBurstPacket,
  NodeStatusPacket,
  RootStatus,
} from '@/types/mesh';

export type DecodedTelemetryRaw = {
  v: number;
  seq: number;
  n: number;
  M: string;
  t: string;
  ver?: string;
  b?: number;
  c?: number;
  err?: string[];
  p: number[][];
  rateHz?: number;
  port?: number;
  t0Ms?: number;
  replayed?: boolean;
  encoding: string;
};

export type DecodedMsbinMessage =
  | { kind: 'telemetry'; payload: DecodedTelemetryRaw; byteLength: number }
  | { kind: 'burst'; payload: HighRateBurstPacket; byteLength: number }
  | { kind: 'root_status'; payload: RootStatus; byteLength: number }
  | { kind: 'node_status'; payload: NodeStatusPacket; byteLength: number };

export function crc16Ccitt(bytes: Uint8Array, length: number): number {
  let crc = 0xffff;
  for (let i = 0; i < length; i++) {
    crc ^= bytes[i] << 8;
    for (let b = 0; b < 8; b++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function readUInt64LEAsNumber(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return hi * 4294967296 + lo;
}

function formatMac(bytes: Uint8Array, offset: number): string {
  const parts: string[] = [];
  for (let i = 0; i < 6; i++) {
    parts.push(bytes[offset + i].toString(16).padStart(2, '0').toUpperCase());
  }
  return parts.join(':');
}

function formatEpochLocalIso(epochSec: number): string {
  if (!Number.isFinite(epochSec) || epochSec < 1577836800) {
    return '1970-01-01T00:00:00';
  }
  const d = new Date(epochSec * 1000);
  if (!Number.isFinite(d.getTime())) return '1970-01-01T00:00:00';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * Split 1 or more concatenated MSBIN frames (0xAA 0x55 <len:u16_le> <payload> <crc16:u16_le>)
 * sent inside a single coalesced WebSocket binary packet from ESP32 Gateway.
 */
export function splitMsbinFrames(bytes: Uint8Array): Uint8Array[] {
  if (bytes.length < 6 || bytes[0] !== 0xaa || bytes[1] !== 0x55) {
    return [bytes];
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frames: Uint8Array[] = [];
  let offset = 0;
  while (
    offset + 6 <= bytes.length &&
    bytes[offset] === 0xaa &&
    bytes[offset + 1] === 0x55
  ) {
    const payloadLen = view.getUint16(offset + 2, true);
    const frameLen = payloadLen + 6;
    if (payloadLen < 1 || offset + frameLen > bytes.length) {
      break;
    }
    frames.push(bytes.subarray(offset, offset + frameLen));
    offset += frameLen;
  }
  return frames.length > 0 && offset === bytes.length ? frames : [bytes];
}

function decodeV1Burst(bytes: Uint8Array, view: DataView, payloadLen: number): DecodedMsbinMessage | null {
  if (bytes.length < 36 || payloadLen < 30) return null;
  const flags = bytes[5];
  const meshLevel = bytes[6];
  const port = bytes[7];
  const mac = formatMac(bytes, 8);
  const rateHz = view.getUint16(14, true);
  const scaleRaw = view.getUint16(16, true);
  const scale = scaleRaw > 0 ? scaleRaw : 1;
  const peak = view.getUint16(18, true);
  const count = view.getUint16(20, true);
  const seq = view.getUint32(22, true);
  const t0Ms = readUInt64LEAsNumber(view, 26);
  if (30 + count * 2 !== payloadLen || count === 0) return null;

  const samples = new Array<number>(count);
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const val = view.getInt16(34 + i * 2, true) / scale;
    samples[i] = val;
    if (val < min) min = val;
    if (val > max) max = val;
    sum += val;
  }

  const stressTest = Boolean(flags & 0x01);
  const waveType = flags & 0x02 ? 'sine' : stressTest ? 'triangle' : 'sensor';

  return {
    kind: 'burst',
    byteLength: bytes.length,
    payload: {
      type: 'burst',
      v: 1,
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
      encoding: 'msbin_v1',
      count,
      sampleCount: count,
      min,
      max,
      avg: Number((sum / count).toFixed(3)),
      samples,
    },
  };
}

function decodeV2Telemetry(bytes: Uint8Array, view: DataView, payloadLen: number): DecodedMsbinMessage | null {
  if (bytes.length < 30 || payloadLen < 24) return null;
  const pOff = 4;
  const flags = bytes[pOff + 1];
  const meshLevel = bytes[pOff + 2];
  const batteryPct = bytes[pOff + 3];
  const mac = formatMac(bytes, pOff + 4);
  const fwVer = `${bytes[pOff + 10]}.${bytes[pOff + 11]}.${bytes[pOff + 12]}`;
  const errCount = bytes[pOff + 13];
  const seq = view.getUint32(pOff + 14, true);
  const epochSec = view.getUint32(pOff + 18, true);
  const portCount = bytes[pOff + 22];

  let off = 24;
  if (off + errCount * 2 > payloadLen) return null;
  const err: string[] = [];
  for (let i = 0; i < errCount; i++) {
    const code = view.getUint16(pOff + off, true);
    err.push(`0x${code.toString(16).toUpperCase().padStart(4, '0')}`);
    off += 2;
  }

  const ports: number[][] = [];
  for (let i = 0; i < portCount; i++) {
    if (off + 3 > payloadLen) return null;
    const portId = bytes[pOff + off];
    const sensorType = bytes[pOff + off + 1];
    const fieldCount = bytes[pOff + off + 2];
    off += 3;
    if (off + fieldCount * 4 > payloadLen) return null;
    const row: number[] = [portId, sensorType];
    for (let f = 0; f < fieldCount; f++) {
      const val = view.getFloat32(pOff + off, true);
      row.push(Number.isFinite(val) ? Number(val.toFixed(3)) : 0);
      off += 4;
    }
    ports.push(row);
  }

  const isCharging = flags & 0x01 ? 1 : 0;
  const rtcValid = Boolean(flags & 0x02);

  return {
    kind: 'telemetry',
    byteLength: bytes.length,
    payload: {
      v: 2,
      seq,
      n: meshLevel,
      M: mac,
      t: rtcValid ? formatEpochLocalIso(epochSec) : '1970-01-01T00:00:00',
      ver: fwVer,
      b: batteryPct,
      c: isCharging,
      err,
      p: ports,
      encoding: 'msbin_v2',
    },
  };
}

function decodeV3RootStatus(bytes: Uint8Array, view: DataView, payloadLen: number): DecodedMsbinMessage | null {
  if (bytes.length < 44 || payloadLen < 38) return null;
  const pOff = 4;
  const flags = bytes[pOff + 1];
  const wifiChannel = bytes[pOff + 2];
  const batteryPct = bytes[pOff + 3];
  const mac = formatMac(bytes, pOff + 4);
  const fwVer = `${bytes[pOff + 10]}.${bytes[pOff + 11]}.${bytes[pOff + 12]}`;
  const errCount = bytes[pOff + 13];
  const connectedNodes = bytes[pOff + 14];
  const uartQueueUsed = bytes[pOff + 15];
  const uartQueueTotal = bytes[pOff + 16];
  const uptimeS = view.getUint32(pOff + 18, true);
  const rxFrames = view.getUint32(pOff + 22, true);
  const queuedFrames = view.getUint32(pOff + 26, true);
  const droppedFrames = view.getUint32(pOff + 30, true);
  const freeHeapKb = view.getUint32(pOff + 34, true);

  if (38 + errCount * 2 > payloadLen) return null;
  const err: string[] = [];
  for (let i = 0; i < errCount; i++) {
    const code = view.getUint16(pOff + 38 + i * 2, true);
    err.push(`0x${code.toString(16).toUpperCase().padStart(4, '0')}`);
  }

  return {
    kind: 'root_status',
    byteLength: bytes.length,
    payload: {
      type: 'root_status',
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
      encoding: 'msbin_v3',
    },
  };
}

function decodeV4Sensor(bytes: Uint8Array, view: DataView, payloadLen: number): DecodedMsbinMessage | null {
  if (bytes.length < 38 || payloadLen < 32) return null;
  const pOff = 4;
  const flags = bytes[pOff + 1];
  const meshLevel = bytes[pOff + 2];
  const port = bytes[pOff + 3];
  const mac = formatMac(bytes, pOff + 4);
  const sensorType = bytes[pOff + 10];
  const fieldCount = bytes[pOff + 11];
  const rateHz = view.getUint16(pOff + 12, true);
  const scaleRaw = view.getUint16(pOff + 14, true);
  const scale = scaleRaw > 0 ? scaleRaw : 1;
  const sampleCount = view.getUint16(pOff + 16, true);
  const seq = view.getUint32(pOff + 18, true);
  const t0Ms = readUInt64LEAsNumber(view, pOff + 22);
  const peak = view.getUint16(pOff + 30, true);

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

  if (isFloat32 && sampleCount === 1) {
    const row: number[] = [port, sensorType];
    let off = pOff + 32;
    for (let f = 0; f < fieldCount; f++) {
      const val = view.getFloat32(off, true);
      row.push(Number.isFinite(val) ? Number(val.toFixed(3)) : 0);
      off += 4;
    }
    return {
      kind: 'telemetry',
      byteLength: bytes.length,
      payload: {
        v: 4,
        seq,
        n: meshLevel,
        M: mac,
        t: rtcValid ? formatEpochLocalIso(Math.floor(t0Ms / 1000)) : '1970-01-01T00:00:00',
        p: [row],
        rateHz,
        port,
        t0Ms,
        replayed,
        encoding: 'msbin_v4_f32',
      },
    };
  }

  const totalVals = sampleCount * fieldCount;
  const samples = new Array<number>(totalVals);
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let off = pOff + 32;
  for (let i = 0; i < totalVals; i++) {
    const val = isFloat32
      ? view.getFloat32(off, true)
      : view.getInt16(off, true) / scale;
    samples[i] = val;
    if (val < min) min = val;
    if (val > max) max = val;
    sum += val;
    off += elemSize;
  }

  const waveType = waveSine ? 'sine' : stressTest ? 'triangle' : 'sensor';
  return {
    kind: 'burst',
    byteLength: bytes.length,
    payload: {
      type: 'burst',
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
      encoding: isFloat32 ? 'msbin_v4_f32' : 'msbin_v4_i16',
      count: samples.length,
      sampleCount: samples.length,
      min,
      max,
      avg: Number((sum / samples.length).toFixed(3)),
      samples,
    },
  };
}

function decodeV5NodeStatus(bytes: Uint8Array, view: DataView, payloadLen: number): DecodedMsbinMessage | null {
  if (bytes.length < 34 || payloadLen < 28) return null;
  const pOff = 4;
  const flags = bytes[pOff + 1];
  const meshLevel = bytes[pOff + 2];
  const batteryPct = bytes[pOff + 3];
  const mac = formatMac(bytes, pOff + 4);
  const fwVer = `${bytes[pOff + 10]}.${bytes[pOff + 11]}.${bytes[pOff + 12]}`;
  const errCount = bytes[pOff + 13];
  const parentRssi = view.getInt8(pOff + 14);
  const ioMask = bytes[pOff + 15];
  const seq = view.getUint32(pOff + 16, true);
  const uptimeS = view.getUint32(pOff + 20, true);
  const freeHeapKb = view.getUint16(pOff + 24, true);
  const ramUsedPctRaw = bytes[pOff + 26];
  const cpuLoadPctRaw = bytes[pOff + 27];
  const hasPerfMetrics = ramUsedPctRaw > 0 || cpuLoadPctRaw > 0;
  const ramUsedPct = hasPerfMetrics ? Math.min(100, ramUsedPctRaw) : null;
  const cpuLoadPct = hasPerfMetrics ? Math.min(100, cpuLoadPctRaw) : null;

  if (28 + errCount * 2 > payloadLen) return null;
  const err: string[] = [];
  for (let i = 0; i < errCount; i++) {
    const code = view.getUint16(pOff + 28 + i * 2, true);
    err.push(`0x${code.toString(16).toUpperCase().padStart(4, '0')}`);
  }

  return {
    kind: 'node_status',
    byteLength: bytes.length,
    payload: {
      type: 'node_status',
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
      encoding: 'msbin_v5',
    },
  };
}

/**
 * Decode a single MSBIN v1/v2/v3/v4/v5 binary frame with CRC16-CCITT validation.
 */
export function decodeMsbinFrame(bytes: Uint8Array): DecodedMsbinMessage | null {
  if (bytes.length < 7 || bytes[0] !== 0xaa || bytes[1] !== 0x55) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const payloadLen = view.getUint16(2, true);
  if (payloadLen + 6 !== bytes.length) {
    return null;
  }
  const rxCrc = view.getUint16(4 + payloadLen, true);
  if (crc16Ccitt(bytes, 4 + payloadLen) !== rxCrc) {
    return null;
  }

  const ver = bytes[4];
  switch (ver) {
    case 1:
      return decodeV1Burst(bytes, view, payloadLen);
    case 2:
      return decodeV2Telemetry(bytes, view, payloadLen);
    case 3:
      return decodeV3RootStatus(bytes, view, payloadLen);
    case 4:
      return decodeV4Sensor(bytes, view, payloadLen);
    case 5:
      return decodeV5NodeStatus(bytes, view, payloadLen);
    default:
      return null;
  }
}

export function decodeMsbinPacketBuffer(buf: ArrayBuffer): DecodedMsbinMessage[] {
  const bytes = new Uint8Array(buf);
  const frames = splitMsbinFrames(bytes);
  const decoded: DecodedMsbinMessage[] = [];
  for (const frame of frames) {
    const msg = decodeMsbinFrame(frame);
    if (msg) {
      decoded.push(msg);
    }
  }
  return decoded;
}

/**
 * Build sync_time reply for ESP32 Gateway when connected directly in Mode 3 (Gateway AP).
 * Matches Dashboard-Mesh/websocket-server/server.js buildSyncTimePayload() verbatim.
 */
export function buildSyncTimePayload(now = new Date()) {
  const epochSec = Math.floor(now.getTime() / 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const timeStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  return {
    type: 'sync_time',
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
