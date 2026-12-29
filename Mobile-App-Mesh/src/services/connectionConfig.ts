import Constants from 'expo-constants';
import { Platform } from 'react-native';

import { getStoredItem, setStoredItem } from '@/services/storage';
import type { ConnectionConfig, ConnectionMode, ResolvedEndpoints } from '@/types/mesh';

export const CONNECTION_CONFIG_STORAGE_KEY = 'msms_connection_config_v1';
export const DEFAULT_SERVER_WS_URL = 'wss://systemmsems.msems.click/ws';
export const DEFAULT_LOCAL_PORT = '9090';
export const DEFAULT_GATEWAY_AP_WS_URL = 'ws://192.168.4.1/ws';

export function detectDefaultLocalHost(): string {
  const hostUri = Constants.expoConfig?.hostUri;
  if (typeof hostUri === 'string' && hostUri.includes(':')) {
    const candidate = hostUri.split(':')[0].trim();
    if (candidate && candidate !== 'localhost' && candidate !== '127.0.0.1') {
      return candidate;
    }
  }
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.hostname) {
    return window.location.hostname;
  }
  if (Platform.OS === 'android') {
    return '10.0.2.2';
  }
  return '192.168.1.100';
}

export function createDefaultConnectionConfig(): ConnectionConfig {
  const detectedHost = detectDefaultLocalHost();
  return {
    mode: 'server',
    serverWsUrl: DEFAULT_SERVER_WS_URL,
    localHost: detectedHost,
    localPort: DEFAULT_LOCAL_PORT,
    gatewayApWsUrl: DEFAULT_GATEWAY_AP_WS_URL,
    recentLocalHosts: detectedHost ? [detectedHost] : [],
  };
}

export function validateWebSocketUrl(raw: string): { valid: boolean; url?: string; error?: string } {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return { valid: false, error: 'URL WebSocket không được để trống' };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
      return { valid: false, error: 'URL phải bắt đầu bằng ws:// hoặc wss://' };
    }
    const clean = parsed.toString().replace(/\/+$/, '');
    return { valid: true, url: clean };
  } catch {
    return { valid: false, error: 'URL WebSocket không hợp lệ' };
  }
}

export function normalizeLocalHost(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^wss?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '');
}

export function normalizeLocalPort(raw: string): string {
  const digits = String(raw || '').replace(/[^\d]/g, '');
  const n = Number(digits);
  if (!Number.isFinite(n) || n < 1 || n > 65535) {
    return DEFAULT_LOCAL_PORT;
  }
  return String(n);
}

export function deriveHttpUrlFromWs(wsUrl: string): string {
  let httpUrl = String(wsUrl || '')
    .trim()
    .replace(/^wss:\/\//i, 'https://')
    .replace(/^ws:\/\//i, 'http://');
  if (httpUrl.endsWith('/ws')) {
    httpUrl = httpUrl.slice(0, -3);
  }
  return httpUrl.replace(/\/+$/, '');
}

export function getModeLabel(mode: ConnectionMode): string {
  switch (mode) {
    case 'server':
      return 'Server (Cloud)';
    case 'local':
      return 'Mạng Local (LAN)';
    case 'gateway_ap':
      return 'Gateway Wi-Fi AP';
    default:
      return 'Server (Cloud)';
  }
}

export function resolveConnectionEndpoints(config: ConnectionConfig): ResolvedEndpoints {
  const mode: ConnectionMode =
    config.mode === 'local' || config.mode === 'gateway_ap' ? config.mode : 'server';

  if (mode === 'local') {
    const host = normalizeLocalHost(config.localHost) || detectDefaultLocalHost();
    const port = normalizeLocalPort(config.localPort);
    const wsUrl = `ws://${host}:${port}/ws`;
    const apiBaseUrl = `http://${host}:${port}`;
    return {
      mode,
      wsUrl,
      apiBaseUrl,
      hasHttpBackend: true,
      isDirectGatewayAp: false,
      label: getModeLabel(mode),
    };
  }

  if (mode === 'gateway_ap') {
    const check = validateWebSocketUrl(config.gatewayApWsUrl);
    const wsUrl = check.valid && check.url ? check.url : DEFAULT_GATEWAY_AP_WS_URL;
    const apiBaseUrl = deriveHttpUrlFromWs(wsUrl);
    return {
      mode,
      wsUrl,
      apiBaseUrl,
      hasHttpBackend: false,
      isDirectGatewayAp: true,
      label: getModeLabel(mode),
    };
  }

  const check = validateWebSocketUrl(config.serverWsUrl);
  const wsUrl = check.valid && check.url ? check.url : DEFAULT_SERVER_WS_URL;
  const apiBaseUrl = deriveHttpUrlFromWs(wsUrl);
  return {
    mode: 'server',
    wsUrl,
    apiBaseUrl,
    hasHttpBackend: true,
    isDirectGatewayAp: false,
    label: getModeLabel('server'),
  };
}

export async function loadConnectionConfig(): Promise<ConnectionConfig> {
  const defaults = createDefaultConnectionConfig();
  try {
    const raw = await getStoredItem(CONNECTION_CONFIG_STORAGE_KEY);
    if (!raw) {
      return defaults;
    }
    const parsed = JSON.parse(raw) as Partial<ConnectionConfig>;
    const mode: ConnectionMode =
      parsed.mode === 'local' || parsed.mode === 'gateway_ap' || parsed.mode === 'server'
        ? parsed.mode
        : defaults.mode;
    const serverCheck = validateWebSocketUrl(parsed.serverWsUrl || '');
    const apCheck = validateWebSocketUrl(parsed.gatewayApWsUrl || '');
    const localHost = normalizeLocalHost(parsed.localHost || '') || defaults.localHost;
    const localPort = normalizeLocalPort(parsed.localPort || defaults.localPort);
    const recentLocalHosts = Array.isArray(parsed.recentLocalHosts)
      ? parsed.recentLocalHosts
          .map((h) => normalizeLocalHost(String(h)))
          .filter(Boolean)
          .slice(0, 5)
      : defaults.recentLocalHosts;

    return {
      mode,
      serverWsUrl: serverCheck.valid && serverCheck.url ? serverCheck.url : defaults.serverWsUrl,
      localHost,
      localPort,
      gatewayApWsUrl: apCheck.valid && apCheck.url ? apCheck.url : defaults.gatewayApWsUrl,
      recentLocalHosts,
    };
  } catch {
    return defaults;
  }
}

export async function persistConnectionConfig(config: ConnectionConfig): Promise<ConnectionConfig> {
  const defaults = createDefaultConnectionConfig();
  const cleanHost = normalizeLocalHost(config.localHost) || defaults.localHost;
  const cleanPort = normalizeLocalPort(config.localPort);
  const serverCheck = validateWebSocketUrl(config.serverWsUrl);
  const apCheck = validateWebSocketUrl(config.gatewayApWsUrl);

  const recentSet = new Set<string>(
    [cleanHost, ...(config.recentLocalHosts || [])].map((h) => normalizeLocalHost(h)).filter(Boolean)
  );

  const normalized: ConnectionConfig = {
    mode:
      config.mode === 'local' || config.mode === 'gateway_ap' || config.mode === 'server'
        ? config.mode
        : 'server',
    serverWsUrl: serverCheck.valid && serverCheck.url ? serverCheck.url : defaults.serverWsUrl,
    localHost: cleanHost,
    localPort: cleanPort,
    gatewayApWsUrl: apCheck.valid && apCheck.url ? apCheck.url : defaults.gatewayApWsUrl,
    recentLocalHosts: Array.from(recentSet).slice(0, 5),
  };

  await setStoredItem(CONNECTION_CONFIG_STORAGE_KEY, JSON.stringify(normalized));
  return normalized;
}

/**
 * Lightweight probe to verify connectivity before/after applying settings.
 * - Modes 1 & 2: checks HTTP /api/connection/mode or /api/v1/health (or WS fallback).
 * - Mode 3 (Direct Gateway AP): tests raw WebSocket handshake to ws://192.168.4.1/ws.
 */
export async function probeConnection(
  config: ConnectionConfig,
  timeoutMs = 4000
): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const endpoints = resolveConnectionEndpoints(config);
  const startedAt = Date.now();

  if (endpoints.hasHttpBackend) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${endpoints.apiBaseUrl}/api/connection/mode`, {
        method: 'GET',
        signal: controller.signal,
      });
      clearTimeout(timer);
      const latencyMs = Date.now() - startedAt;
      if (res.ok) {
        return {
          ok: true,
          latencyMs,
          message: `Kết nối thành công tới ${endpoints.apiBaseUrl} (${latencyMs} ms)`,
        };
      }
      // Fallback health check for older/cloud proxy paths
      const res2 = await fetch(`${endpoints.apiBaseUrl}/api/nodes`, {
        method: 'GET',
      });
      if (res2.ok) {
        return {
          ok: true,
          latencyMs: Date.now() - startedAt,
          message: `Server phản hồi OK tại ${endpoints.apiBaseUrl} (${Date.now() - startedAt} ms)`,
        };
      }
      return {
        ok: false,
        latencyMs,
        message: `Server trả về HTTP ${res.status}. Kiểm tra lại IP/Port.`,
      };
    } catch (err: any) {
      clearTimeout(timer);
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        message:
          err?.name === 'AbortError'
            ? `Hết thời gian chờ (${timeoutMs} ms) khi gọi ${endpoints.apiBaseUrl}`
            : `Không kết nối được ${endpoints.apiBaseUrl}: ${err?.message || 'Network error'}`,
      };
    }
  }

  // Direct Gateway AP: probe WebSocket handshake directly
  return new Promise((resolve) => {
    let settled = false;
    let ws: WebSocket | null = null;
    const finish = (ok: boolean, message: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws?.close();
      } catch {}
      resolve({ ok, latencyMs: Date.now() - startedAt, message });
    };

    const timer = setTimeout(() => {
      finish(
        false,
        `Hết thời gian chờ (${timeoutMs} ms). Kiểm tra điện thoại đã vào Wi-Fi AP của Gateway (192.168.4.x) và tạm tắt 4G chưa.`
      );
    }, timeoutMs);

    try {
      ws = new WebSocket(endpoints.wsUrl);
      ws.onopen = () => {
        finish(true, `Kết nối trực tiếp Gateway AP thành công (${Date.now() - startedAt} ms)`);
      };
      ws.onerror = () => {
        finish(
          false,
          `Không mở được ${endpoints.wsUrl}. Hãy chắc chắn điện thoại đang nối Wi-Fi AP của Gateway.`
        );
      };
    } catch (err: any) {
      finish(false, `Lỗi mở WebSocket: ${err?.message || 'Unknown error'}`);
    }
  });
}
