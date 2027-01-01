export type ConnectionMode = 'server' | 'local' | 'gateway_ap';

export type ConnectionConfig = {
  mode: ConnectionMode;
  serverWsUrl: string;
  localHost: string;
  localPort: string;
  gatewayApWsUrl: string;
  recentLocalHosts: string[];
};

export type ResolvedEndpoints = {
  mode: ConnectionMode;
  wsUrl: string;
  apiBaseUrl: string;
  hasHttpBackend: boolean;
  isDirectGatewayAp: boolean;
  label: string;
};

export type GatewayInfo = {
  gw_id: string;
  name?: string;
  location?: string;
  mesh_id?: string;
  root_mac?: string;
  mac?: string;
  ip?: string;
  sta_ip?: string;
  firmware_ver?: string;
  status?: 'online' | 'offline' | string;
  last_seen?: string;
  node_count?: number;
  notes?: string;
};

export type GatewayStatus = {
  type: 'gateway_status';
  clientType?: string;
  gw_id?: string;
  name?: string;
  location?: string;
  mesh_id?: string;
  mac?: string;
  sta_mac?: string;
  cpu_load_percent: number;
  ram_used_kb: number;
  ram_used_percent: number;
  battery_voltage_v: number;
  battery_percent: number;
  power_source: string;
  chip_temp_c: number | null;
  chip_temp_internal_supported?: boolean;
  uptime_s: number;
  wifi_ssid: string;
  wifi_rssi: number;
  sta_ip: string;
  sta_gateway: string;
  firmware_version?: string;
  firmware_ver?: string;
  ws_connected?: boolean;
  connection_mode?: string;
  ws_reconnect_count?: number;
  time_synced?: boolean;
  sd_ready?: boolean;
  sd_state?: string;
  sd_total_mb?: number;
  sd_free_mb?: number;
  sd_used_pct?: number;
  sd_replaying?: boolean;
  outage_count?: number;
};

export type RootStatus = {
  type: 'root_status';
  gw_id?: string;
  mesh_id?: string;
  mac: string;
  n: number;
  ver: string;
  uptime_s: number;
  wifi_channel: number;
  connected_nodes: number;
  rx_frames: number;
  queued_frames: number;
  dropped_frames: number;
  uart_queue_used: number;
  uart_queue_total: number;
  free_heap_kb: number;
  b: number;
  c: number;
  err: string[];
  encoding?: string;
};

export type NodeStatusPacket = {
  type: 'node_status';
  v: number;
  seq: number;
  n: number;
  M: string;
  mac: string;
  ver: string;
  b: number;
  c: number;
  rtc_valid?: boolean;
  rail_5v?: boolean;
  rail_3v3?: boolean;
  event_triggered?: boolean;
  replayed?: boolean;
  pps_enabled?: boolean;
  pps_active?: boolean;
  parent_rssi?: number;
  io_mask?: number;
  uptime_s?: number;
  free_heap_kb?: number;
  ram_used_pct?: number | null;
  cpu_load_pct?: number | null;
  gw_id?: string;
  mesh_id?: string;
  err: string[];
  encoding?: string;
};

export type HighRateBurstPacket = {
  type: 'burst';
  v: number;
  mac: string;
  M: string;
  seq: number;
  n: number;
  level: number;
  rateHz: number;
  fs: number;
  t0Ms: number;
  port: number;
  sensorType?: number;
  fieldCount?: number;
  scale: number;
  peak: number;
  stressTest: boolean;
  waveType: string;
  replayed?: boolean;
  encoding: string;
  count: number;
  sampleCount: number;
  min: number;
  max: number;
  avg: number;
  samples: number[];
};

export type ServerMetrics = {
  type: 'server_metrics';
  cpuLoadPercent: number;
  ramTotalMb: number;
  ramUsedMb: number;
  ramUsedPercent: number;
  chipTempC: number;
  uptimeS: number;
  receivedAtIso: string;
};

export type SensorReading = {
  index: number;
  key: string;
  label: string;
  unit: string;
  value: number;
};

export type SensorCatalogItem = {
  sensor_type: number;
  name?: string;
  display_name?: string;
  read_freq_hz?: number;
};

export type MeshPort = {
  wirePort: number;
  sensorType: number;
  sensorName: string;
  rateHz?: number;
  readings: SensorReading[];
};

export type ParsedMeshPacket = {
  schemaVersion: number;
  meshLevel: number;
  mac: string;
  gwId?: string;
  meshId?: string;
  rtcIso: string;
  firmwareVersion: string;
  runtimeErrors: string[];
  batteryPercent?: number;
  isCharging?: boolean;
  rateHz?: number;
  ports: MeshPort[];
  raw: unknown;
};

export type MeshNode = {
  ip: string;
  name: string;
  gwId?: string;
  meshId?: string;
  status: 'Online' | 'Offline';
  lastSeen: number | null;
  schemaVersion: number;
  firmwareVersion: string;
  meshLevel: number;
  validRtc: boolean;
  rtcIso?: string;
  latencyMs: number | null;
  reconnectCount?: number;
  runtimeErrors: string[];
  sensorEntries: Array<
    SensorReading & { sensorName: string; sensorType?: number; port: number; rateHz?: number }
  >;
  portCount: number;
  batteryPercent?: number;
  isCharging?: boolean;
  parentRssi?: number;
  uptimeS?: number;
  freeHeapKb?: number;
  ramUsedPct?: number | null;
  cpuLoadPct?: number | null;
  ioMask?: number;
  rail5v?: boolean;
  rail3v3?: boolean;
  ppsEnabled?: boolean;
  ppsActive?: boolean;
  ppsUpdatedAtMs?: number;
  packetLoss?: number;
  highRate?: {
    rateHz: number;
    waveType: string;
    stressTest: boolean;
    encoding: string;
    avg?: number;
    min?: number;
    max?: number;
  };
};

export type ServerNetwork = {
  adapter?: string;
  ip?: string;
  mac?: string;
};

export type HistoryMacRow = {
  mac: string;
  lastSeen?: string;
  sensors?: string[];
};

export type HistorySeriesItem = {
  mac: string;
  sensorName: string;
  sensorType?: number;
  port?: number;
  field: string;
  time: string;
  nodeTime?: string | null;
  value: number;
  nodeTimeValid?: boolean;
};

export type FirmwareMeta = {
  object: 'Gateway' | 'Node';
  version: string;
  size: number;
  uploadedAt?: string;
};
