import { create } from 'zustand';

import { GATEWAY_OFFLINE_MS, NODE_OFFLINE_MS } from '@/constants/mesh';
import {
  createDefaultConnectionConfig,
  resolveConnectionEndpoints,
} from '@/services/connectionConfig';
import type {
  ConnectionConfig,
  ConnectionMode,
  GatewayStatus,
  HighRateBurstPacket,
  HistorySeriesItem,
  MeshNode,
  NodeStatusPacket,
  ParsedMeshPacket,
  RootStatus,
  ServerMetrics,
  ServerNetwork,
} from '@/types/mesh';
import { parseDeviceRtcMs } from '@/utils/format';

const MAX_LOCAL_HISTORY = 2000;

type WsSenderFn = (payload: Record<string, unknown> | string) => boolean;

type MeshStore = {
  configLoaded: boolean;
  connectionConfig: ConnectionConfig;
  connectionMode: ConnectionMode;
  apiBaseUrl: string;
  wsUrl: string;
  hasHttpBackend: boolean;
  isDirectGatewayAp: boolean;
  connectionRevision: number;
  wsStatus: 'Disconnected' | 'Connecting' | 'Connected';
  wsLastError: string | null;
  lastRxAt: number | null;
  serverNetwork: ServerNetwork | null;
  gateway: GatewayStatus | null;
  gatewaySeenAt: number | null;
  gatewaySeries: Array<{ t: number; cpu: number; ram: number; rssi: number | null }>;
  rootStatus: RootStatus | null;
  rootSeenAt: number | null;
  throughputSeries: Array<{ value: number }>;
  nodes: Record<string, MeshNode>;
  localHistory: HistorySeriesItem[];
  eventLog: Array<{ t: number; level: 'info' | 'warn'; message: string }>;
  serverMetrics: ServerMetrics | null;
  serverMetricsSeries: Array<{ t: number; cpu: number; ram: number }>;
  sdStatusByKey: Record<string, Record<string, any>>;
  sdFilesByKey: Record<string, Array<{ p: string; s?: number }>>;
  nodePowerByMac: Record<string, Record<string, any>>;
  nodeActuatorByMac: Record<string, Record<string, any>>;
  nodeFreqByMac: Record<string, Record<string, any>>;
  wsSender: WsSenderFn | null;

  applyConnectionConfig: (config: ConnectionConfig, options?: { clearData?: boolean; markLoaded?: boolean }) => void;
  triggerReconnect: () => void;
  setEndpoint: (apiBaseUrl: string, wsUrl: string) => void;
  setWsStatus: (status: MeshStore['wsStatus'], error?: string | null) => void;
  setWsSender: (sender: WsSenderFn | null) => void;
  sendWsMessage: (payload: Record<string, unknown> | string) => boolean;
  applyWelcome: (payload: unknown) => void;
  ingestGateway: (gateway: GatewayStatus) => void;
  ingestRootStatus: (root: RootStatus, payloadBytes?: number) => void;
  ingestNodeStatus: (statusPkt: NodeStatusPacket, payloadBytes?: number) => void;
  ingestBurst: (burst: HighRateBurstPacket, payloadBytes?: number) => void;
  ingestPacketLoss: (lossMap: Record<string, number>) => void;
  ingestServerMetrics: (metrics: ServerMetrics) => void;
  ingestSdResp: (msg: Record<string, any>) => void;
  ingestNodePowerStatus: (msg: Record<string, any>) => void;
  ingestNodeActuatorStatus: (msg: Record<string, any>) => void;
  ingestNodeFreqStatus: (msg: Record<string, any>) => void;
  ingestPacket: (packet: ParsedMeshPacket, payloadBytes?: number) => void;
  pushEvent: (level: 'info' | 'warn', message: string) => void;
  onlineNodes: () => MeshNode[];
  allNodes: () => MeshNode[];
  isGatewayOnline: () => boolean;
  checkTimeouts: () => void;
};

const initialConfig = createDefaultConnectionConfig();
const initialEndpoints = resolveConnectionEndpoints(initialConfig);

function nodeStatus(lastSeen: number | null): 'Online' | 'Offline' {
  if (!lastSeen) return 'Offline';
  const age = Date.now() - lastSeen;
  return age >= 0 && age <= NODE_OFFLINE_MS ? 'Online' : 'Offline';
}

export const useMeshStore = create<MeshStore>((set, get) => ({
  configLoaded: false,
  connectionConfig: initialConfig,
  connectionMode: initialEndpoints.mode,
  apiBaseUrl: initialEndpoints.apiBaseUrl,
  wsUrl: initialEndpoints.wsUrl,
  hasHttpBackend: initialEndpoints.hasHttpBackend,
  isDirectGatewayAp: initialEndpoints.isDirectGatewayAp,
  connectionRevision: 0,
  wsStatus: 'Disconnected',
  wsLastError: null,
  lastRxAt: null,
  serverNetwork: null,
  gateway: null,
  gatewaySeenAt: null,
  gatewaySeries: [],
  rootStatus: null,
  rootSeenAt: null,
  throughputSeries: Array.from({ length: 30 }, () => ({ value: 0 })),
  nodes: {},
  localHistory: [],
  eventLog: [],
  serverMetrics: null,
  serverMetricsSeries: [],
  sdStatusByKey: {},
  sdFilesByKey: {},
  nodePowerByMac: {},
  nodeActuatorByMac: {},
  nodeFreqByMac: {},
  wsSender: null,

  applyConnectionConfig: (config, options = {}) => {
    const endpoints = resolveConnectionEndpoints(config);
    const shouldClear = Boolean(options.clearData);
    set((state) => ({
      configLoaded: options.markLoaded ? true : state.configLoaded,
      connectionConfig: config,
      connectionMode: endpoints.mode,
      apiBaseUrl: endpoints.apiBaseUrl,
      wsUrl: endpoints.wsUrl,
      hasHttpBackend: endpoints.hasHttpBackend,
      isDirectGatewayAp: endpoints.isDirectGatewayAp,
      connectionRevision: state.connectionRevision + 1,
      wsLastError: null,
      ...(shouldClear
        ? {
            nodes: {},
            gateway: null,
            gatewaySeenAt: null,
            gatewaySeries: [],
            rootStatus: null,
            rootSeenAt: null,
            serverMetrics: null,
            serverMetricsSeries: [],
            localHistory: [],
            throughputSeries: Array.from({ length: 30 }, () => ({ value: 0 })),
          }
        : {}),
    }));
  },

  triggerReconnect: () =>
    set((state) => ({
      connectionRevision: state.connectionRevision + 1,
      wsLastError: null,
    })),

  setEndpoint: (apiBaseUrl, wsUrl) =>
    set((state) => ({
      apiBaseUrl,
      wsUrl,
      connectionRevision: state.connectionRevision + 1,
    })),

  setWsStatus: (status, error = null) =>
    set((state) => ({
      wsStatus: status,
      wsLastError: error !== undefined ? error : state.wsLastError,
    })),

  setWsSender: (sender) => set({ wsSender: sender }),

  sendWsMessage: (payload) => {
    const sender = get().wsSender;
    if (!sender) return false;
    return sender(payload);
  },

  pushEvent: (level, message) =>
    set((state) => ({
      eventLog: [{ t: Date.now(), level, message }, ...state.eventLog].slice(0, 30),
    })),

  applyWelcome: (payload) => {
    if (!payload || typeof payload !== 'object') return;
    const data = payload as Record<string, unknown>;
    const snapshot = Array.isArray(data.nodeSnapshot) ? data.nodeSnapshot : [];
    const nextNodes = { ...get().nodes };

    snapshot.forEach((row) => {
      if (!row || typeof row !== 'object') return;
      const n = row as Record<string, unknown>;
      const ip = String(n.mac || n.ip || n.id || '').trim().toUpperCase();
      if (!ip) return;
      const lastSeenMs = n.lastSeen ? new Date(String(n.lastSeen)).getTime() : null;
      const previous = nextNodes[ip];
      nextNodes[ip] = {
        ip,
        name: String(n.node_name || n.name || previous?.name || 'Mesh Node'),
        status: nodeStatus(lastSeenMs),
        lastSeen: Number.isFinite(lastSeenMs) ? lastSeenMs : previous?.lastSeen || null,
        schemaVersion: Number(n.schemaVersion || previous?.schemaVersion || 0),
        firmwareVersion: String(n.firmwareVersion || previous?.firmwareVersion || '0.0.0'),
        meshLevel: Number(n.meshLevel || previous?.meshLevel || 0),
        validRtc: previous?.validRtc || false,
        latencyMs: previous?.latencyMs || null,
        runtimeErrors: Array.isArray(n.runtimeErrors)
          ? n.runtimeErrors.map(String)
          : previous?.runtimeErrors || [],
        sensorEntries: previous?.sensorEntries || [],
        portCount: previous?.portCount || 0,
        batteryPercent:
          n.b != null && Number.isFinite(Number(n.b)) ? Number(n.b) : previous?.batteryPercent,
        isCharging: n.c != null ? Boolean(n.c) : previous?.isCharging,
        packetLoss:
          n.packetLoss != null && Number.isFinite(Number(n.packetLoss))
            ? Number(n.packetLoss)
            : previous?.packetLoss,
      };
    });

    set({
      lastRxAt: Date.now(),
      serverNetwork: (data.serverNet as ServerNetwork) || null,
      nodes: nextNodes,
    });
  },

  ingestGateway: (gateway) => {
    const t = Date.now();
    const normalized: GatewayStatus = {
      ...gateway,
      firmware_version: gateway.firmware_version || gateway.firmware_ver,
    };
    const rssiText = normalized.wifi_rssi === 0 ? 'AP Direct' : `${normalized.wifi_rssi} dBm`;
    const event = `Gateway CPU ${Math.round(normalized.cpu_load_percent)}%, RAM ${Math.round(normalized.ram_used_percent)}%, RSSI ${rssiText}`;
    set((state) => ({
      gateway: normalized,
      gatewaySeenAt: t,
      lastRxAt: t,
      gatewaySeries: [
        ...state.gatewaySeries,
        {
          t,
          cpu: normalized.cpu_load_percent,
          ram: normalized.ram_used_percent,
          rssi: normalized.wifi_rssi === 0 ? null : normalized.wifi_rssi,
        },
      ].slice(-40),
      eventLog: [{ t, level: 'info' as const, message: event }, ...state.eventLog].slice(0, 30),
    }));
  },

  ingestRootStatus: (root, payloadBytes = 0) => {
    const now = Date.now();
    set((state) => ({
      rootStatus: root,
      rootSeenAt: now,
      lastRxAt: now,
      throughputSeries:
        payloadBytes > 0
          ? [...state.throughputSeries, { value: payloadBytes }].slice(-30)
          : state.throughputSeries,
    }));
  },

  ingestNodeStatus: (statusPkt, payloadBytes = 0) => {
    const now = Date.now();
    const mac = String(statusPkt.mac || statusPkt.M || '').trim().toUpperCase();
    if (!mac) return;

    set((state) => {
      const prev = state.nodes[mac];
      return {
        lastRxAt: now,
        nodes: {
          ...state.nodes,
          [mac]: {
            ip: mac,
            name: prev?.name || 'Mesh Node',
            status: 'Online',
            lastSeen: now,
            schemaVersion: statusPkt.v || prev?.schemaVersion || 5,
            firmwareVersion: statusPkt.ver || prev?.firmwareVersion || '0.0.0',
            meshLevel: Number.isFinite(statusPkt.n) ? statusPkt.n : prev?.meshLevel || 2,
            validRtc:
              statusPkt.rtc_valid !== undefined ? statusPkt.rtc_valid : prev?.validRtc || false,
            latencyMs: prev?.latencyMs ?? null,
            runtimeErrors: Array.isArray(statusPkt.err)
              ? statusPkt.err.map(String)
              : prev?.runtimeErrors || [],
            sensorEntries: prev?.sensorEntries || [],
            portCount: prev?.portCount || 0,
            batteryPercent: Number.isFinite(statusPkt.b) ? statusPkt.b : prev?.batteryPercent,
            isCharging: statusPkt.c !== undefined ? Boolean(statusPkt.c) : prev?.isCharging,
            parentRssi:
              statusPkt.parent_rssi !== undefined ? statusPkt.parent_rssi : prev?.parentRssi,
            uptimeS: statusPkt.uptime_s !== undefined ? statusPkt.uptime_s : prev?.uptimeS,
            freeHeapKb:
              statusPkt.free_heap_kb !== undefined ? statusPkt.free_heap_kb : prev?.freeHeapKb,
            rail5v: statusPkt.rail_5v !== undefined ? statusPkt.rail_5v : prev?.rail5v,
            rail3v3: statusPkt.rail_3v3 !== undefined ? statusPkt.rail_3v3 : prev?.rail3v3,
            ppsEnabled:
              statusPkt.pps_enabled !== undefined ? statusPkt.pps_enabled : prev?.ppsEnabled,
            ppsActive:
              statusPkt.pps_active !== undefined ? statusPkt.pps_active : prev?.ppsActive,
            packetLoss: prev?.packetLoss,
            highRate: prev?.highRate,
          },
        },
        throughputSeries:
          payloadBytes > 0
            ? [...state.throughputSeries, { value: payloadBytes }].slice(-30)
            : state.throughputSeries,
      };
    });
  },

  ingestBurst: (burst, payloadBytes = 0) => {
    const now = Date.now();
    const mac = String(burst.mac || burst.M || '').trim().toUpperCase();
    if (!mac) return;

    set((state) => {
      const prev = state.nodes[mac];
      return {
        lastRxAt: now,
        nodes: {
          ...state.nodes,
          [mac]: {
            ip: mac,
            name: prev?.name || 'Mesh Node',
            status: 'Online',
            lastSeen: now,
            schemaVersion: burst.v || prev?.schemaVersion || 4,
            firmwareVersion: prev?.firmwareVersion || '0.0.0',
            meshLevel: Number.isFinite(burst.level)
              ? burst.level
              : Number.isFinite(burst.n)
                ? burst.n
                : prev?.meshLevel || 2,
            validRtc: prev?.validRtc || Boolean(burst.t0Ms && burst.t0Ms >= 1577836800000),
            latencyMs: prev?.latencyMs ?? null,
            runtimeErrors: prev?.runtimeErrors || [],
            sensorEntries: prev?.sensorEntries || [],
            portCount: prev?.portCount || 0,
            batteryPercent: prev?.batteryPercent,
            isCharging: prev?.isCharging,
            parentRssi: prev?.parentRssi,
            uptimeS: prev?.uptimeS,
            freeHeapKb: prev?.freeHeapKb,
            rail5v: prev?.rail5v,
            rail3v3: prev?.rail3v3,
            ppsEnabled: prev?.ppsEnabled,
            ppsActive: prev?.ppsActive,
            packetLoss: prev?.packetLoss,
            highRate: {
              rateHz: burst.rateHz || burst.fs || 0,
              waveType: burst.waveType || 'sensor',
              stressTest: Boolean(burst.stressTest),
              encoding: burst.encoding || '',
              avg: burst.avg,
              min: burst.min,
              max: burst.max,
            },
          },
        },
        throughputSeries:
          payloadBytes > 0
            ? [...state.throughputSeries, { value: payloadBytes }].slice(-30)
            : state.throughputSeries,
      };
    });
  },

  ingestPacketLoss: (lossMap) => {
    if (!lossMap || typeof lossMap !== 'object') return;
    set((state) => {
      let changed = false;
      const nextNodes = { ...state.nodes };
      Object.entries(lossMap).forEach(([rawMac, lossVal]) => {
        const mac = rawMac.trim().toUpperCase();
        const existing = nextNodes[mac];
        const num = Number(lossVal);
        if (existing && Number.isFinite(num)) {
          nextNodes[mac] = { ...existing, packetLoss: num };
          changed = true;
        }
      });
      return changed ? { nodes: nextNodes } : state;
    });
  },

  ingestServerMetrics: (metrics) => {
    const t = Date.now();
    set((state) => ({
      lastRxAt: t,
      serverMetrics: metrics,
      serverMetricsSeries: [
        ...state.serverMetricsSeries,
        { t, cpu: metrics.cpuLoadPercent, ram: metrics.ramUsedPercent },
      ].slice(-30),
    }));
  },

  ingestSdResp: (msg) => {
    if (!msg || typeof msg !== 'object') return;
    const scope = String(msg.scope || 'gateway').toLowerCase();
    const idRaw =
      scope === 'node'
        ? String(msg.mac || msg.target || '').trim().toUpperCase()
        : String(msg.gw_id || 'default').trim().toUpperCase();
    const key = `${scope}:${idRaw || 'DEFAULT'}`;
    set((state) => {
      const prev = state.sdStatusByKey[key] || {};
      const nextStatus = {
        ...prev,
        ...msg,
        updatedAt: Date.now(),
      };
      const nextFilesByKey = { ...state.sdFilesByKey };
      if (Array.isArray(msg.files)) {
        const page = Number(msg.page || 0);
        const existing = page > 0 ? nextFilesByKey[key] || [] : [];
        const merged = [...existing, ...msg.files].sort((a, b) =>
          String(b?.p || '').localeCompare(String(a?.p || ''))
        );
        nextFilesByKey[key] = merged;
      } else if (msg.action === 'eject' || msg.action === 'reset' || msg.state === 'ejected') {
        nextFilesByKey[key] = [];
      }
      return {
        sdStatusByKey: { ...state.sdStatusByKey, [key]: nextStatus },
        sdFilesByKey: nextFilesByKey,
      };
    });
  },

  ingestNodePowerStatus: (msg) => {
    const mac = String(msg?.mac || msg?.targetMac || msg?.M || '').trim().toUpperCase();
    if (!mac) return;
    set((state) => ({
      nodePowerByMac: {
        ...state.nodePowerByMac,
        [mac]: { ...(state.nodePowerByMac[mac] || {}), ...msg, updatedAt: Date.now() },
      },
    }));
  },

  ingestNodeActuatorStatus: (msg) => {
    const mac = String(msg?.mac || msg?.targetMac || msg?.M || '').trim().toUpperCase();
    if (!mac) return;
    set((state) => ({
      nodeActuatorByMac: {
        ...state.nodeActuatorByMac,
        [mac]: { ...(state.nodeActuatorByMac[mac] || {}), ...msg, updatedAt: Date.now() },
      },
    }));
  },

  ingestNodeFreqStatus: (msg) => {
    const mac = String(msg?.mac || msg?.target || msg?.M || '').trim().toUpperCase();
    if (!mac) return;
    set((state) => ({
      nodeFreqByMac: {
        ...state.nodeFreqByMac,
        [mac]: { ...(state.nodeFreqByMac[mac] || {}), ...msg, updatedAt: Date.now() },
      },
    }));
  },

  ingestPacket: (packet, payloadBytes = 0) => {
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const rtcMs = parseDeviceRtcMs(packet.rtcIso);
    const latencyMs = rtcMs != null ? Math.max(0, now - rtcMs) : null;
    const incomingSensorEntries = packet.ports.flatMap((port) =>
      port.readings.map((reading) => ({
        ...reading,
        sensorName: port.sensorName,
        port: port.wirePort,
      }))
    );

    const historyAdds: HistorySeriesItem[] = packet.ports.flatMap((port) =>
      port.readings.map((reading) => ({
        mac: packet.mac,
        sensorName: port.sensorName,
        sensorType: port.sensorType,
        port: port.wirePort,
        field: reading.key,
        time: nowIso,
        nodeTime: rtcMs != null ? packet.rtcIso : null,
        value: reading.value,
        nodeTimeValid: rtcMs != null,
      }))
    );

    set((state) => {
      const prevNode = state.nodes[packet.mac];
      const mergedSensorEntries = [...(prevNode?.sensorEntries || [])];

      incomingSensorEntries.forEach((newEntry) => {
        const existingIdx = mergedSensorEntries.findIndex(
          (e) => e.port === newEntry.port && e.key === newEntry.key
        );
        if (existingIdx >= 0) {
          mergedSensorEntries[existingIdx] = newEntry;
        } else {
          mergedSensorEntries.push(newEntry);
        }
      });

      const nextLocalHistory =
        historyAdds.length > 0
          ? [...state.localHistory, ...historyAdds].slice(-MAX_LOCAL_HISTORY)
          : state.localHistory;

      return {
        lastRxAt: now,
        nodes: {
          ...state.nodes,
          [packet.mac]: {
            ip: packet.mac,
            name: prevNode?.name || 'Mesh Node',
            status: 'Online',
            lastSeen: now,
            schemaVersion: packet.schemaVersion || prevNode?.schemaVersion || 0,
            firmwareVersion: packet.firmwareVersion || prevNode?.firmwareVersion || '0.0.0',
            meshLevel: packet.meshLevel || prevNode?.meshLevel || 0,
            validRtc: rtcMs != null ? true : prevNode?.validRtc || false,
            latencyMs,
            runtimeErrors:
              packet.runtimeErrors.length > 0
                ? packet.runtimeErrors
                : prevNode?.runtimeErrors || [],
            sensorEntries: mergedSensorEntries,
            portCount: Math.max(prevNode?.portCount || 0, packet.ports.length),
            batteryPercent:
              packet.batteryPercent !== undefined
                ? packet.batteryPercent
                : prevNode?.batteryPercent,
            isCharging:
              packet.isCharging !== undefined ? packet.isCharging : prevNode?.isCharging,
            parentRssi: prevNode?.parentRssi,
            uptimeS: prevNode?.uptimeS,
            freeHeapKb: prevNode?.freeHeapKb,
            rail5v: prevNode?.rail5v,
            rail3v3: prevNode?.rail3v3,
            ppsEnabled: prevNode?.ppsEnabled,
            ppsActive: prevNode?.ppsActive,
            packetLoss: prevNode?.packetLoss,
            highRate: prevNode?.highRate,
          },
        },
        localHistory: nextLocalHistory,
        throughputSeries: [...state.throughputSeries, { value: payloadBytes }].slice(-30),
        eventLog: [
          {
            t: now,
            level: packet.runtimeErrors.length ? ('warn' as const) : ('info' as const),
            message: `${packet.mac} ${incomingSensorEntries.length} readings, ${payloadBytes} bytes`,
          },
          ...state.eventLog,
        ].slice(0, 30),
      };
    });
  },

  allNodes: () =>
    Object.values(get().nodes).map((node) => ({ ...node, status: nodeStatus(node.lastSeen) })),
  onlineNodes: () => get().allNodes().filter((node) => node.status === 'Online'),
  isGatewayOnline: () => {
    const seenAt = get().gatewaySeenAt;
    return Boolean(seenAt && Date.now() - seenAt <= GATEWAY_OFFLINE_MS);
  },
  checkTimeouts: () => {
    const now = Date.now();
    let hasChanges = false;
    const nextNodes = { ...get().nodes };

    Object.values(nextNodes).forEach((node) => {
      if (node.status === 'Online') {
        const age = now - (node.lastSeen || 0);
        if (age > NODE_OFFLINE_MS) {
          nextNodes[node.ip] = { ...node, status: 'Offline' };
          hasChanges = true;
        }
      }
    });

    if (hasChanges) {
      set({ nodes: nextNodes });
    }
  },
}));
