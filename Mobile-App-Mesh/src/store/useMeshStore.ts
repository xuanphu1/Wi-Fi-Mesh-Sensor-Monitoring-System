import { create } from 'zustand';

import { GATEWAY_OFFLINE_MS, NODE_OFFLINE_MS } from '@/constants/mesh';
import {
  createDefaultConnectionConfig,
  resolveConnectionEndpoints,
} from '@/services/connectionConfig';
import type {
  ConnectionConfig,
  ConnectionMode,
  GatewayInfo,
  GatewayStatus,
  HighRateBurstPacket,
  HistorySeriesItem,
  MeshNode,
  NodeStatusPacket,
  ParsedMeshPacket,
  RootStatus,
  SensorCatalogItem,
  ServerMetrics,
  ServerNetwork,
} from '@/types/mesh';
import { parseDeviceRtcMs } from '@/utils/format';

const MAX_LOCAL_HISTORY = 2000;
const MAX_GATEWAY_SERIES = 40;

type WsSenderFn = (payload: Record<string, unknown> | string) => boolean;
export type GatewaySeriesPoint = { t: number; cpu: number; ram: number; rssi: number | null };

export function isDefaultGatewayId(gwId?: string | null): boolean {
  const s = String(gwId || '').trim().toLowerCase();
  return !s || s === 'gw-default' || s === 'default';
}

export function deriveGatewayId(rawGwId?: unknown, mac?: unknown): string {
  const explicit = String(rawGwId || '').trim();
  if (explicit && explicit.toLowerCase() !== 'all') {
    return explicit;
  }
  const macStr = String(mac || '').trim();
  if (macStr) {
    const hex = macStr.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
    if (hex.length >= 6) {
      return `GW-${hex.slice(-6)}`;
    }
  }
  return 'gw-default';
}

export function nodeMatchesSelectedGateway(node: MeshNode, selectedGatewayId: string): boolean {
  if (!selectedGatewayId || selectedGatewayId === 'all') return true;
  const nodeGw = String(node.gwId || '').trim() || 'gw-default';
  return nodeGw === selectedGatewayId;
}

export function sortGatewaysForDisplay(
  gatewaysList: GatewayInfo[],
  gatewaySeenAtById: Record<string, number>,
  nowMs = Date.now()
): GatewayInfo[] {
  return [...gatewaysList].sort((a, b) => {
    const aDef = isDefaultGatewayId(a.gw_id) ? 1 : 0;
    const bDef = isDefaultGatewayId(b.gw_id) ? 1 : 0;
    if (aDef !== bDef) return aDef - bDef;

    const aSeen = gatewaySeenAtById[a.gw_id] || 0;
    const bSeen = gatewaySeenAtById[b.gw_id] || 0;
    const aOn = (aSeen > 0 && nowMs - aSeen <= GATEWAY_OFFLINE_MS) || a.status === 'online' ? 0 : 1;
    const bOn = (bSeen > 0 && nowMs - bSeen <= GATEWAY_OFFLINE_MS) || b.status === 'online' ? 0 : 1;
    if (aOn !== bOn) return aOn - bOn;

    return String(a.gw_id).localeCompare(String(b.gw_id));
  });
}

function isSeenOnline(seenAt: number | undefined, nowMs: number): boolean {
  return Boolean(seenAt && nowMs - seenAt <= GATEWAY_OFFLINE_MS);
}

/**
 * Picks which gateway's detailed telemetry is displayed in single-gateway views
 * (Gateway screen, Map, Gateway OTA) without flapping between real gateways and gw-default.
 */
function pickActiveGatewayId(
  selectedGatewayId: string,
  currentActiveId: string | null,
  gatewayById: Record<string, GatewayStatus>,
  gatewaySeenAtById: Record<string, number>,
  gatewaysList: GatewayInfo[],
  nowMs: number
): string | null {
  if (selectedGatewayId && selectedGatewayId !== 'all') {
    return selectedGatewayId;
  }

  // Keep currently pinned real online gateway so other gateways (especially gw-default) never hijack focus
  if (
    currentActiveId &&
    !isDefaultGatewayId(currentActiveId) &&
    gatewayById[currentActiveId] &&
    isSeenOnline(gatewaySeenAtById[currentActiveId], nowMs)
  ) {
    return currentActiveId;
  }

  const knownIds = Array.from(
    new Set([
      ...Object.keys(gatewayById),
      ...gatewaysList.map((g) => g.gw_id).filter(Boolean),
    ])
  ).sort((a, b) => {
    const aDef = isDefaultGatewayId(a) ? 1 : 0;
    const bDef = isDefaultGatewayId(b) ? 1 : 0;
    if (aDef !== bDef) return aDef - bDef;
    return a.localeCompare(b);
  });

  // 1. Prefer any online non-default gateway with live status
  const onlineReal = knownIds.find(
    (id) => !isDefaultGatewayId(id) && gatewayById[id] && isSeenOnline(gatewaySeenAtById[id], nowMs)
  );
  if (onlineReal) return onlineReal;

  // 2. Keep current online gateway even if default
  if (
    currentActiveId &&
    gatewayById[currentActiveId] &&
    isSeenOnline(gatewaySeenAtById[currentActiveId], nowMs)
  ) {
    return currentActiveId;
  }

  // 3. Any online gateway with status
  const anyOnline = knownIds.find(
    (id) => gatewayById[id] && isSeenOnline(gatewaySeenAtById[id], nowMs)
  );
  if (anyOnline) return anyOnline;

  // 4. Keep current if it has status
  if (currentActiveId && gatewayById[currentActiveId]) {
    return currentActiveId;
  }

  // 5. First gateway with status (preferring non-default)
  const firstWithStatus = knownIds.find((id) => Boolean(gatewayById[id]));
  if (firstWithStatus) return firstWithStatus;

  // 6. First known gateway from welcome list
  return knownIds[0] || null;
}

function resolveDerivedGatewayFields(
  selectedGatewayId: string,
  currentActiveId: string | null,
  gatewayById: Record<string, GatewayStatus>,
  gatewaySeenAtById: Record<string, number>,
  gatewaySeriesById: Record<string, GatewaySeriesPoint[]>,
  rootStatusByGw: Record<string, RootStatus>,
  rootSeenAtByGw: Record<string, number>,
  gatewaysList: GatewayInfo[],
  nowMs: number
) {
  const activeGatewayId = pickActiveGatewayId(
    selectedGatewayId,
    currentActiveId,
    gatewayById,
    gatewaySeenAtById,
    gatewaysList,
    nowMs
  );

  const gateway = activeGatewayId ? gatewayById[activeGatewayId] || null : null;
  const gatewaySeenAt = activeGatewayId ? gatewaySeenAtById[activeGatewayId] || null : null;
  const gatewaySeries = activeGatewayId ? gatewaySeriesById[activeGatewayId] || [] : [];

  let rootStatus: RootStatus | null = null;
  let rootSeenAt: number | null = null;
  if (activeGatewayId && rootStatusByGw[activeGatewayId]) {
    rootStatus = rootStatusByGw[activeGatewayId];
    rootSeenAt = rootSeenAtByGw[activeGatewayId] || null;
  } else if (selectedGatewayId === 'all') {
    const firstRootKey = Object.keys(rootStatusByGw)[0];
    if (firstRootKey) {
      rootStatus = rootStatusByGw[firstRootKey];
      rootSeenAt = rootSeenAtByGw[firstRootKey] || null;
    }
  }

  return {
    activeGatewayId,
    gateway,
    gatewaySeenAt,
    gatewaySeries,
    rootStatus,
    rootSeenAt,
  };
}

function resolveNodeGwId(
  incomingGwId: string | undefined,
  prevGwId: string | undefined,
  fallbackGwId: string | undefined
): string | undefined {
  const inc = String(incomingGwId || '').trim();
  const prev = String(prevGwId || '').trim();
  const fb = String(fallbackGwId || '').trim();

  if (inc && !isDefaultGatewayId(inc)) return inc;
  if (prev && !isDefaultGatewayId(prev)) return prev;
  if (inc) return inc;
  if (prev) return prev;
  if (fb && !isDefaultGatewayId(fb)) return fb;
  return fb || undefined;
}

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

  // Multi-Gateway state
  selectedGatewayId: string; // 'all' or specific gw_id
  activeGatewayId: string | null; // pinned gateway shown in single-gateway panels
  gatewaysList: GatewayInfo[];
  gatewayById: Record<string, GatewayStatus>;
  gatewaySeenAtById: Record<string, number>;
  gatewaySeriesById: Record<string, GatewaySeriesPoint[]>;
  rootStatusByGw: Record<string, RootStatus>;
  rootSeenAtByGw: Record<string, number>;

  // Derived active gateway views (locked to selectedGatewayId / activeGatewayId — zero flapping)
  gateway: GatewayStatus | null;
  gatewaySeenAt: number | null;
  gatewaySeries: GatewaySeriesPoint[];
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
  sensorCatalog: SensorCatalogItem[];
  wsSender: WsSenderFn | null;

  applyConnectionConfig: (
    config: ConnectionConfig,
    options?: { clearData?: boolean; markLoaded?: boolean }
  ) => void;
  triggerReconnect: () => void;
  setEndpoint: (apiBaseUrl: string, wsUrl: string) => void;
  setWsStatus: (status: MeshStore['wsStatus'], error?: string | null) => void;
  setWsSender: (sender: WsSenderFn | null) => void;
  sendWsMessage: (payload: Record<string, unknown> | string) => boolean;
  setSelectedGatewayId: (gwId: string) => void;
  applyWelcome: (payload: unknown) => void;
  ingestGateway: (gateway: GatewayStatus) => void;
  ingestGatewayRegister: (msg: Record<string, any>) => void;
  ingestGatewayDisconnected: (msg: Record<string, any>) => void;
  ingestGatewaysDeleted: (gwIds: string[]) => void;
  ingestRootStatus: (root: RootStatus, payloadBytes?: number) => void;
  ingestNodeStatus: (statusPkt: NodeStatusPacket, payloadBytes?: number) => void;
  ingestBurst: (burst: HighRateBurstPacket, payloadBytes?: number) => void;
  ingestPacketLoss: (lossMap: Record<string, number>) => void;
  ingestServerMetrics: (metrics: ServerMetrics) => void;
  ingestSdResp: (msg: Record<string, any>) => void;
  ingestNodePowerStatus: (msg: Record<string, any>) => void;
  ingestNodeActuatorStatus: (msg: Record<string, any>) => void;
  ingestNodeFreqStatus: (msg: Record<string, any>) => void;
  ingestSensorCatalog: (list: SensorCatalogItem[]) => void;
  ingestPacket: (packet: ParsedMeshPacket, payloadBytes?: number) => void;
  pushEvent: (level: 'info' | 'warn', message: string) => void;
  onlineNodes: () => MeshNode[];
  allNodes: () => MeshNode[];
  filteredNodes: () => MeshNode[];
  isGatewayOnline: (gwId?: string) => boolean;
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

  selectedGatewayId: 'all',
  activeGatewayId: null,
  gatewaysList: [],
  gatewayById: {},
  gatewaySeenAtById: {},
  gatewaySeriesById: {},
  rootStatusByGw: {},
  rootSeenAtByGw: {},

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
  sensorCatalog: [],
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
            selectedGatewayId: 'all',
            activeGatewayId: null,
            gatewaysList: [],
            gatewayById: {},
            gatewaySeenAtById: {},
            gatewaySeriesById: {},
            rootStatusByGw: {},
            rootSeenAtByGw: {},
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

  setSelectedGatewayId: (gwId) => {
    const nextSel = String(gwId || 'all').trim() || 'all';
    const nowMs = Date.now();
    set((state) => ({
      selectedGatewayId: nextSel,
      ...resolveDerivedGatewayFields(
        nextSel,
        state.activeGatewayId,
        state.gatewayById,
        state.gatewaySeenAtById,
        state.gatewaySeriesById,
        state.rootStatusByGw,
        state.rootSeenAtByGw,
        state.gatewaysList,
        nowMs
      ),
    }));
  },

  pushEvent: (level, message) =>
    set((state) => ({
      eventLog: [{ t: Date.now(), level, message }, ...state.eventLog].slice(0, 30),
    })),

  applyWelcome: (payload) => {
    if (!payload || typeof payload !== 'object') return;
    const data = payload as Record<string, unknown>;
    const nowMs = Date.now();
    const state = get();

    // 1. Hydrate gateways list & seeded root statuses
    const gwMap = new Map<string, GatewayInfo>();
    state.gatewaysList.forEach((g) => {
      if (g?.gw_id) gwMap.set(g.gw_id, g);
    });
    const nextRootByGw = { ...state.rootStatusByGw };
    const nextRootSeenByGw = { ...state.rootSeenAtByGw };

    if (Array.isArray(data.gateways)) {
      data.gateways.forEach((raw) => {
        if (!raw || typeof raw !== 'object') return;
        const g = raw as Record<string, any>;
        const gwId = deriveGatewayId(g.gw_id || g.id, g.mac || g.root_mac);
        const existing = gwMap.get(gwId);
        gwMap.set(gwId, {
          ...existing,
          gw_id: gwId,
          name: g.name || existing?.name || gwId,
          location: g.location || existing?.location || '',
          mesh_id: g.mesh_id || existing?.mesh_id || 'mesh-default',
          root_mac: g.root_mac || existing?.root_mac || '',
          mac: g.mac || g.root_mac || existing?.mac || '',
          ip: g.ip || g.sta_ip || existing?.ip || '',
          sta_ip: g.sta_ip || g.ip || existing?.sta_ip || '',
          firmware_ver: g.firmware_ver || g.firmware_version || existing?.firmware_ver,
          status:
            isSeenOnline(state.gatewaySeenAtById[gwId], nowMs)
              ? 'online'
              : String(g.status || existing?.status || 'offline').toLowerCase(),
          last_seen: g.last_seen || existing?.last_seen,
          node_count: Number.isFinite(Number(g.node_count))
            ? Number(g.node_count)
            : existing?.node_count,
          notes: g.notes ?? existing?.notes,
        });
        if (g.root_status && typeof g.root_status === 'object' && g.root_status.mac) {
          nextRootByGw[gwId] = {
            ...(g.root_status as RootStatus),
            gw_id: gwId,
            mesh_id: g.mesh_id || g.root_status.mesh_id,
          };
          nextRootSeenByGw[gwId] = nextRootSeenByGw[gwId] || nowMs;
        }
      });
    }
    const nextGatewaysList = sortGatewaysForDisplay(
      Array.from(gwMap.values()),
      state.gatewaySeenAtById,
      nowMs
    );

    // 2. Hydrate nodes snapshot
    const snapshot = Array.isArray(data.nodeSnapshot) ? data.nodeSnapshot : [];
    const nextNodes = { ...state.nodes };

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
        gwId: resolveNodeGwId(
          typeof n.gw_id === 'string' ? n.gw_id : typeof n.gwId === 'string' ? n.gwId : undefined,
          previous?.gwId,
          undefined
        ),
        meshId:
          (typeof n.mesh_id === 'string' && n.mesh_id) || previous?.meshId || undefined,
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

    const nextFreqByMac = { ...state.nodeFreqByMac };
    if (data.nodeFreqStates && typeof data.nodeFreqStates === 'object') {
      Object.entries(data.nodeFreqStates as Record<string, any>).forEach(([rawMac, val]) => {
        const k = String(rawMac || '').trim().toUpperCase();
        if (k && val && typeof val === 'object') {
          nextFreqByMac[k] = { ...nextFreqByMac[k], ...val };
        }
      });
    }

    const nextSdByKey = { ...state.sdStatusByKey };
    if (data.nodeSdStates && typeof data.nodeSdStates === 'object') {
      Object.entries(data.nodeSdStates as Record<string, any>).forEach(([rawMac, val]) => {
        const k = String(rawMac || '').trim().toUpperCase();
        if (k && val && typeof val === 'object') {
          nextSdByKey[`node:${k}`] = { ...nextSdByKey[`node:${k}`], ...val };
        }
      });
    }

    const nextCatalog = Array.isArray(data.sensorCatalog)
      ? (data.sensorCatalog as SensorCatalogItem[])
      : state.sensorCatalog;

    // Validate selectedGatewayId still exists (keep 'all' or existing selection)
    const derived = resolveDerivedGatewayFields(
      state.selectedGatewayId,
      state.activeGatewayId,
      state.gatewayById,
      state.gatewaySeenAtById,
      state.gatewaySeriesById,
      nextRootByGw,
      nextRootSeenByGw,
      nextGatewaysList,
      nowMs
    );

    set({
      lastRxAt: nowMs,
      serverNetwork: (data.serverNet as ServerNetwork) || null,
      gatewaysList: nextGatewaysList,
      rootStatusByGw: nextRootByGw,
      rootSeenAtByGw: nextRootSeenByGw,
      nodes: nextNodes,
      nodeFreqByMac: nextFreqByMac,
      sdStatusByKey: nextSdByKey,
      sensorCatalog: nextCatalog,
      ...derived,
    });
  },

  ingestGatewayRegister: (msg) => {
    if (!msg || typeof msg !== 'object') return;
    const nowMs = Date.now();
    const gwKey = deriveGatewayId(msg.gw_id || msg.gwId, msg.mac || msg.sta_mac);
    set((state) => {
      const nextSeenAtById = { ...state.gatewaySeenAtById, [gwKey]: nowMs };
      const existingIdx = state.gatewaysList.findIndex((g) => g.gw_id === gwKey);
      const updatedEntry: GatewayInfo = {
        ...(existingIdx >= 0 ? state.gatewaysList[existingIdx] : { gw_id: gwKey }),
        gw_id: gwKey,
        name:
          (existingIdx >= 0 && state.gatewaysList[existingIdx].name) ||
          msg.name ||
          gwKey,
        mesh_id: msg.mesh_id || (existingIdx >= 0 ? state.gatewaysList[existingIdx].mesh_id : 'mesh-default'),
        mac: msg.mac || msg.sta_mac || (existingIdx >= 0 ? state.gatewaysList[existingIdx].mac : ''),
        firmware_ver:
          msg.firmware_ver ||
          msg.firmware_version ||
          (existingIdx >= 0 ? state.gatewaysList[existingIdx].firmware_ver : undefined),
        status: 'online',
        last_seen: new Date(nowMs).toISOString(),
      };
      const rawList =
        existingIdx >= 0
          ? state.gatewaysList.map((g, idx) => (idx === existingIdx ? updatedEntry : g))
          : [...state.gatewaysList, updatedEntry];
      const nextGatewaysList = sortGatewaysForDisplay(rawList, nextSeenAtById, nowMs);
      return {
        gatewaysList: nextGatewaysList,
        gatewaySeenAtById: nextSeenAtById,
        ...resolveDerivedGatewayFields(
          state.selectedGatewayId,
          state.activeGatewayId,
          state.gatewayById,
          nextSeenAtById,
          state.gatewaySeriesById,
          state.rootStatusByGw,
          state.rootSeenAtByGw,
          nextGatewaysList,
          nowMs
        ),
      };
    });
  },

  ingestGatewayDisconnected: (msg) => {
    if (!msg || typeof msg !== 'object') return;
    const gwKey = String(msg.gw_id || msg.gwId || '').trim();
    if (!gwKey) return;
    const nowMs = Date.now();
    set((state) => {
      const nextSeenAtById = { ...state.gatewaySeenAtById, [gwKey]: 0 };
      const nextGatewaysList = sortGatewaysForDisplay(
        state.gatewaysList.map((g) => (g.gw_id === gwKey ? { ...g, status: 'offline' } : g)),
        nextSeenAtById,
        nowMs
      );
      return {
        gatewaysList: nextGatewaysList,
        gatewaySeenAtById: nextSeenAtById,
        ...resolveDerivedGatewayFields(
          state.selectedGatewayId,
          state.activeGatewayId,
          state.gatewayById,
          nextSeenAtById,
          state.gatewaySeriesById,
          state.rootStatusByGw,
          state.rootSeenAtByGw,
          nextGatewaysList,
          nowMs
        ),
      };
    });
  },

  ingestGatewaysDeleted: (gwIds) => {
    if (!Array.isArray(gwIds) || gwIds.length === 0) return;
    const delSet = new Set(gwIds.map((id) => String(id || '').trim()).filter(Boolean));
    if (delSet.size === 0) return;
    const nowMs = Date.now();
    set((state) => {
      const nextById = { ...state.gatewayById };
      const nextSeenById = { ...state.gatewaySeenAtById };
      const nextSeriesById = { ...state.gatewaySeriesById };
      const nextRootByGw = { ...state.rootStatusByGw };
      const nextRootSeenByGw = { ...state.rootSeenAtByGw };
      delSet.forEach((id) => {
        delete nextById[id];
        delete nextSeenById[id];
        delete nextSeriesById[id];
        delete nextRootByGw[id];
        delete nextRootSeenByGw[id];
      });
      const nextGatewaysList = state.gatewaysList.filter((g) => !delSet.has(g.gw_id));
      const nextSelected = delSet.has(state.selectedGatewayId) ? 'all' : state.selectedGatewayId;
      const nextActive =
        state.activeGatewayId && delSet.has(state.activeGatewayId) ? null : state.activeGatewayId;
      return {
        selectedGatewayId: nextSelected,
        gatewaysList: nextGatewaysList,
        gatewayById: nextById,
        gatewaySeenAtById: nextSeenById,
        gatewaySeriesById: nextSeriesById,
        rootStatusByGw: nextRootByGw,
        rootSeenAtByGw: nextRootSeenByGw,
        ...resolveDerivedGatewayFields(
          nextSelected,
          nextActive,
          nextById,
          nextSeenById,
          nextSeriesById,
          nextRootByGw,
          nextRootSeenByGw,
          nextGatewaysList,
          nowMs
        ),
      };
    });
  },

  ingestGateway: (gateway) => {
    const t = Date.now();
    const gwKey = deriveGatewayId(gateway.gw_id, gateway.mac || gateway.sta_mac);
    const normalized: GatewayStatus = {
      ...gateway,
      gw_id: gwKey,
      firmware_version: gateway.firmware_version || gateway.firmware_ver,
      firmware_ver: gateway.firmware_ver || gateway.firmware_version,
    };
    const rssiText = normalized.wifi_rssi === 0 ? 'AP Direct' : `${normalized.wifi_rssi} dBm`;
    const event = `[${gwKey}] CPU ${Math.round(normalized.cpu_load_percent ?? 0)}%, RAM ${Math.round(normalized.ram_used_percent ?? 0)}%, RSSI ${rssiText}`;

    set((state) => {
      const nextById = { ...state.gatewayById, [gwKey]: normalized };
      const nextSeenAtById = { ...state.gatewaySeenAtById, [gwKey]: t };
      const prevSeries = state.gatewaySeriesById[gwKey] || [];
      const nextSeriesPoint: GatewaySeriesPoint = {
        t,
        cpu: normalized.cpu_load_percent ?? 0,
        ram: normalized.ram_used_percent ?? 0,
        rssi: normalized.wifi_rssi === 0 ? null : normalized.wifi_rssi,
      };
      const nextSeriesById = {
        ...state.gatewaySeriesById,
        [gwKey]: [...prevSeries, nextSeriesPoint].slice(-MAX_GATEWAY_SERIES),
      };

      const existingIdx = state.gatewaysList.findIndex((g) => g.gw_id === gwKey);
      const prevInfo = existingIdx >= 0 ? state.gatewaysList[existingIdx] : undefined;
      const updatedInfo: GatewayInfo = {
        ...prevInfo,
        gw_id: gwKey,
        name: prevInfo?.name || normalized.name || gwKey,
        location: prevInfo?.location || normalized.location || '',
        mesh_id: normalized.mesh_id || prevInfo?.mesh_id || 'mesh-default',
        mac: normalized.mac || normalized.sta_mac || prevInfo?.mac || '',
        root_mac: prevInfo?.root_mac || normalized.mac || '',
        ip: normalized.sta_ip || prevInfo?.ip || '',
        sta_ip: normalized.sta_ip || prevInfo?.sta_ip || '',
        firmware_ver: normalized.firmware_ver || prevInfo?.firmware_ver,
        status: 'online',
        last_seen: new Date(t).toISOString(),
      };
      const rawList =
        existingIdx >= 0
          ? state.gatewaysList.map((g, idx) => (idx === existingIdx ? updatedInfo : g))
          : [...state.gatewaysList, updatedInfo];
      const nextGatewaysList = sortGatewaysForDisplay(rawList, nextSeenAtById, t);

      const derived = resolveDerivedGatewayFields(
        state.selectedGatewayId,
        state.activeGatewayId,
        nextById,
        nextSeenAtById,
        nextSeriesById,
        state.rootStatusByGw,
        state.rootSeenAtByGw,
        nextGatewaysList,
        t
      );

      return {
        lastRxAt: t,
        gatewaysList: nextGatewaysList,
        gatewayById: nextById,
        gatewaySeenAtById: nextSeenAtById,
        gatewaySeriesById: nextSeriesById,
        ...derived,
        eventLog: [{ t, level: 'info' as const, message: event }, ...state.eventLog].slice(0, 30),
      };
    });
  },

  ingestRootStatus: (root, payloadBytes = 0) => {
    const now = Date.now();
    set((state) => {
      const gwKey = deriveGatewayId(
        root.gw_id || state.activeGatewayId || undefined,
        undefined
      );
      const normalizedRoot: RootStatus = { ...root, gw_id: gwKey };
      const nextRootByGw = { ...state.rootStatusByGw, [gwKey]: normalizedRoot };
      const nextRootSeenByGw = { ...state.rootSeenAtByGw, [gwKey]: now };
      const derived = resolveDerivedGatewayFields(
        state.selectedGatewayId,
        state.activeGatewayId,
        state.gatewayById,
        state.gatewaySeenAtById,
        state.gatewaySeriesById,
        nextRootByGw,
        nextRootSeenByGw,
        state.gatewaysList,
        now
      );

      return {
        lastRxAt: now,
        rootStatusByGw: nextRootByGw,
        rootSeenAtByGw: nextRootSeenByGw,
        ...derived,
        throughputSeries:
          payloadBytes > 0
            ? [...state.throughputSeries, { value: payloadBytes }].slice(-30)
            : state.throughputSeries,
      };
    });
  },

  ingestNodeStatus: (statusPkt, payloadBytes = 0) => {
    const now = Date.now();
    const mac = String(statusPkt.mac || statusPkt.M || '').trim().toUpperCase();
    if (!mac) return;

    set((state) => {
      const prev = state.nodes[mac];
      const wasOffline = Boolean(prev?.lastSeen && now - prev.lastSeen > NODE_OFFLINE_MS);
      const nextReconnects = (prev?.reconnectCount || 0) + (wasOffline ? 1 : 0);
      const meshLevel = Number.isFinite(statusPkt.n) ? statusPkt.n : prev?.meshLevel || 2;
      const isStandalone = meshLevel === 255 || statusPkt.mesh_id === 'standalone';
      const defaultName = isStandalone ? 'Wi-Fi Node' : 'Mesh Node';
      return {
        lastRxAt: now,
        nodes: {
          ...state.nodes,
          [mac]: {
            ip: mac,
            name: prev?.name || defaultName,
            gwId: resolveNodeGwId(statusPkt.gw_id, prev?.gwId, state.gateway?.gw_id),
            meshId: statusPkt.mesh_id || prev?.meshId || state.gateway?.mesh_id,
            status: 'Online',
            lastSeen: now,
            schemaVersion: statusPkt.v || prev?.schemaVersion || 5,
            firmwareVersion: statusPkt.ver || prev?.firmwareVersion || '0.0.0',
            meshLevel,
            validRtc:
              statusPkt.rtc_valid !== undefined ? statusPkt.rtc_valid : prev?.validRtc || false,
            rtcIso: prev?.rtcIso,
            latencyMs: prev?.latencyMs ?? null,
            reconnectCount: nextReconnects,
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
            ramUsedPct:
              statusPkt.ram_used_pct != null && Number.isFinite(Number(statusPkt.ram_used_pct))
                ? Number(statusPkt.ram_used_pct)
                : prev?.ramUsedPct ?? null,
            cpuLoadPct:
              statusPkt.cpu_load_pct != null && Number.isFinite(Number(statusPkt.cpu_load_pct))
                ? Number(statusPkt.cpu_load_pct)
                : prev?.cpuLoadPct ?? null,
            ioMask: statusPkt.io_mask !== undefined ? statusPkt.io_mask : prev?.ioMask,
            rail5v: statusPkt.rail_5v !== undefined ? statusPkt.rail_5v : prev?.rail5v,
            rail3v3: statusPkt.rail_3v3 !== undefined ? statusPkt.rail_3v3 : prev?.rail3v3,
            ppsEnabled:
              statusPkt.pps_enabled !== undefined ? statusPkt.pps_enabled : prev?.ppsEnabled,
            ppsActive:
              statusPkt.pps_active !== undefined ? statusPkt.pps_active : prev?.ppsActive,
            ppsUpdatedAtMs:
              statusPkt.pps_enabled !== undefined || statusPkt.pps_active !== undefined
                ? now
                : prev?.ppsUpdatedAtMs,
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
            gwId: resolveNodeGwId((burst as any).gw_id, prev?.gwId, state.gateway?.gw_id),
            meshId: (burst as any).mesh_id || prev?.meshId,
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
            rtcIso: prev?.rtcIso,
            latencyMs: prev?.latencyMs ?? null,
            reconnectCount: prev?.reconnectCount,
            runtimeErrors: prev?.runtimeErrors || [],
            sensorEntries: prev?.sensorEntries || [],
            portCount: prev?.portCount || 0,
            batteryPercent: prev?.batteryPercent,
            isCharging: prev?.isCharging,
            parentRssi: prev?.parentRssi,
            uptimeS: prev?.uptimeS,
            freeHeapKb: prev?.freeHeapKb,
            ramUsedPct: prev?.ramUsedPct ?? null,
            cpuLoadPct: prev?.cpuLoadPct ?? null,
            ioMask: prev?.ioMask,
            rail5v: prev?.rail5v,
            rail3v3: prev?.rail3v3,
            ppsEnabled: prev?.ppsEnabled,
            ppsActive: prev?.ppsActive,
            ppsUpdatedAtMs: prev?.ppsUpdatedAtMs,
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
        : String(msg.gw_id || 'gw-default').trim().toUpperCase();
    const key = `${scope}:${idRaw || 'GW-DEFAULT'}`;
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
      const nextNodes = { ...state.nodes };
      if (scope === 'node' && idRaw && nextNodes[idRaw]) {
        const stLower = String(msg.state || '').toLowerCase();
        if (stLower === 'mounted' || stLower === 'ejected') {
          const filtered = (nextNodes[idRaw].runtimeErrors || []).filter((code) => {
            const c = String(code || '').trim().toUpperCase();
            return (
              c !== '0X5051' &&
              c !== '0X5052' &&
              c !== '0X5053' &&
              c !== '0X5054' &&
              c !== '0X5055' &&
              c !== '0X5056'
            );
          });
          if (filtered.length !== (nextNodes[idRaw].runtimeErrors || []).length) {
            nextNodes[idRaw] = { ...nextNodes[idRaw], runtimeErrors: filtered };
          }
        }
      }
      return {
        nodes: nextNodes,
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

  ingestSensorCatalog: (list) => {
    if (!Array.isArray(list)) return;
    set({ sensorCatalog: list });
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
        sensorType: port.sensorType,
        port: port.wirePort,
        rateHz: port.rateHz ?? packet.rateHz,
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
      const wasOffline = Boolean(prevNode?.lastSeen && now - prevNode.lastSeen > NODE_OFFLINE_MS);
      const nextReconnects = (prevNode?.reconnectCount || 0) + (wasOffline ? 1 : 0);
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

      const distinctPortCount = new Set(mergedSensorEntries.map((e) => e.port)).size;
      const meshLevel = packet.meshLevel || prevNode?.meshLevel || 0;
      const isStandalone = meshLevel === 255 || packet.meshId === 'standalone';
      const defaultName = isStandalone ? 'Wi-Fi Node' : 'Mesh Node';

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
            name: prevNode?.name || defaultName,
            gwId: resolveNodeGwId(packet.gwId, prevNode?.gwId, state.gateway?.gw_id),
            meshId: packet.meshId || prevNode?.meshId || state.gateway?.mesh_id,
            status: 'Online',
            lastSeen: now,
            schemaVersion: packet.schemaVersion || prevNode?.schemaVersion || 0,
            firmwareVersion: packet.firmwareVersion || prevNode?.firmwareVersion || '0.0.0',
            meshLevel,
            validRtc: rtcMs != null ? true : prevNode?.validRtc || false,
            rtcIso: rtcMs != null ? packet.rtcIso : prevNode?.rtcIso,
            latencyMs,
            reconnectCount: nextReconnects,
            runtimeErrors:
              packet.runtimeErrors.length > 0
                ? packet.runtimeErrors
                : prevNode?.runtimeErrors || [],
            sensorEntries: mergedSensorEntries,
            portCount: Math.max(prevNode?.portCount || 0, distinctPortCount, packet.ports.length),
            batteryPercent:
              packet.batteryPercent !== undefined
                ? packet.batteryPercent
                : prevNode?.batteryPercent,
            isCharging:
              packet.isCharging !== undefined ? packet.isCharging : prevNode?.isCharging,
            parentRssi: prevNode?.parentRssi,
            uptimeS: prevNode?.uptimeS,
            freeHeapKb: prevNode?.freeHeapKb,
            ramUsedPct: prevNode?.ramUsedPct ?? null,
            cpuLoadPct: prevNode?.cpuLoadPct ?? null,
            ioMask: prevNode?.ioMask,
            rail5v: prevNode?.rail5v,
            rail3v3: prevNode?.rail3v3,
            ppsEnabled: prevNode?.ppsEnabled,
            ppsActive: prevNode?.ppsActive,
            ppsUpdatedAtMs: prevNode?.ppsUpdatedAtMs,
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

  filteredNodes: () => {
    const sel = get().selectedGatewayId;
    return get()
      .allNodes()
      .filter((node) => nodeMatchesSelectedGateway(node, sel));
  },

  onlineNodes: () => get().filteredNodes().filter((node) => node.status === 'Online'),

  isGatewayOnline: (gwId?: string) => {
    const state = get();
    const targetId = gwId || state.activeGatewayId;
    if (!targetId) return false;
    const seenAt = state.gatewaySeenAtById[targetId];
    return Boolean(seenAt && Date.now() - seenAt <= GATEWAY_OFFLINE_MS);
  },

  checkTimeouts: () => {
    const now = Date.now();
    const state = get();
    let nodesChanged = false;
    const nextNodes = { ...state.nodes };

    Object.values(nextNodes).forEach((node) => {
      if (node.status === 'Online') {
        const age = now - (node.lastSeen || 0);
        if (age > NODE_OFFLINE_MS) {
          nextNodes[node.ip] = { ...node, status: 'Offline' };
          nodesChanged = true;
        }
      }
    });

    let gwChanged = false;
    const nextGatewaysList = state.gatewaysList.map((g) => {
      const seenAt = state.gatewaySeenAtById[g.gw_id];
      const liveOnline = Boolean(seenAt && now - seenAt <= GATEWAY_OFFLINE_MS);
      if (g.status === 'online' && seenAt !== undefined && !liveOnline) {
        gwChanged = true;
        return { ...g, status: 'offline' };
      }
      return g;
    });

    const derived = resolveDerivedGatewayFields(
      state.selectedGatewayId,
      state.activeGatewayId,
      state.gatewayById,
      state.gatewaySeenAtById,
      state.gatewaySeriesById,
      state.rootStatusByGw,
      state.rootSeenAtByGw,
      nextGatewaysList,
      now
    );
    const activeChanged = derived.activeGatewayId !== state.activeGatewayId;

    if (nodesChanged || gwChanged || activeChanged) {
      set({
        ...(nodesChanged ? { nodes: nextNodes } : {}),
        ...(gwChanged
          ? {
              gatewaysList: sortGatewaysForDisplay(
                nextGatewaysList,
                state.gatewaySeenAtById,
                now
              ),
            }
          : {}),
        ...derived,
      });
    }
  },
}));
