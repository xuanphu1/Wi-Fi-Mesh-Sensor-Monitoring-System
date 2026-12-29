import axios from 'axios';

import {
  DEFAULT_SERVER_WS_URL,
  deriveHttpUrlFromWs,
  loadConnectionConfig,
  persistConnectionConfig,
  resolveConnectionEndpoints,
} from '@/services/connectionConfig';
import { getStoredItem } from '@/services/storage';
import { useMeshStore } from '@/store/useMeshStore';
import type { ConnectionConfig } from '@/types/mesh';

export const API_BASE_URL_KEY = 'mesh_api_base_url';
export const WS_URL_KEY = 'mesh_ws_url';

export class DirectGatewayModeError extends Error {
  code = 'DIRECT_GATEWAY_MODE';
  constructor(message = 'Chế độ Gateway AP trực tiếp không sử dụng HTTP Server API.') {
    super(message);
    this.name = 'DirectGatewayModeError';
  }
}

let currentApiBaseUrl = deriveHttpUrlFromWs(DEFAULT_SERVER_WS_URL);

export const setGlobalApiBaseUrl = (url: string) => {
  currentApiBaseUrl = url;
};

const apiClient = axios.create({
  timeout: 10000,
  headers: { 'Content-Type': 'application/json' },
});

apiClient.interceptors.request.use(async (config) => {
  const state = useMeshStore.getState();
  if (!state.hasHttpBackend) {
    return Promise.reject(new DirectGatewayModeError());
  }

  const baseURL = state.apiBaseUrl || currentApiBaseUrl;
  config.baseURL = baseURL;

  const token = await getStoredItem('user_token');
  if (token && config.headers) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

export async function loadSavedEndpoint() {
  const cfg = await loadConnectionConfig();
  const endpoints = resolveConnectionEndpoints(cfg);
  setGlobalApiBaseUrl(endpoints.apiBaseUrl);
  useMeshStore.getState().applyConnectionConfig(cfg, { markLoaded: true });
  return {
    config: cfg,
    apiBaseUrl: endpoints.apiBaseUrl,
    wsUrl: endpoints.wsUrl,
    mode: endpoints.mode,
  };
}

export async function saveConnectionSettings(
  config: ConnectionConfig,
  options?: { clearData?: boolean }
) {
  const saved = await persistConnectionConfig(config);
  const endpoints = resolveConnectionEndpoints(saved);
  setGlobalApiBaseUrl(endpoints.apiBaseUrl);
  useMeshStore.getState().applyConnectionConfig(saved, {
    clearData: options?.clearData,
    markLoaded: true,
  });
  return {
    config: saved,
    endpoints,
  };
}

/** Legacy compatibility wrapper */
export async function saveEndpoint(apiBaseUrl: string, wsUrl: string) {
  const current = useMeshStore.getState().connectionConfig;
  const cleanApi = apiBaseUrl.trim().replace(/\/+$/, '');
  const cleanWs = wsUrl.trim();
  const next: ConnectionConfig = {
    ...current,
    mode: cleanWs.includes('192.168.4.1') ? 'gateway_ap' : current.mode,
    serverWsUrl: current.mode === 'server' ? cleanWs : current.serverWsUrl,
    gatewayApWsUrl: cleanWs.includes('192.168.4.1') ? cleanWs : current.gatewayApWsUrl,
  };
  setGlobalApiBaseUrl(cleanApi);
  await saveConnectionSettings(next);
}

export default apiClient;
