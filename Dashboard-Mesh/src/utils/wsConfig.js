export const WS_URL_STORAGE_KEY = "msms_websocket_url";
export const WS_SOURCE_STORAGE_KEY = "msms_websocket_source";
export const WS_SERVER_URL_STORAGE_KEY = "msms_server_ws_url";
export const WS_CONFIG_CHANGED_EVENT = "msms:websocket-config-changed";

export const WS_SOURCE_SERVER = "server";
export const WS_SOURCE_LOCAL = "local";
export const WS_SOURCE_CHANNEL = "ws_channel";
export const WS_SOURCE_CUSTOM = "custom";

export const SERVER_WEBSOCKET_URL = "wss://systemmsems.msems.click/ws";
export const DEFAULT_GATEWAY_AP_WS_URL = "ws://192.168.4.1/ws";

export function getLocalWebSocketUrl() {
  if (typeof window !== "undefined" && window.location) {
    const isHttps = window.location.protocol === "https:";
    const host = window.location.hostname || "localhost";
    const port = window.location.port;

    // Production environment (HTTPS / standard domain behind reverse proxy)
    if (isHttps) {
      return `wss://${window.location.host}/ws`;
    }
    if (host !== "localhost" && host !== "127.0.0.1" && (port === "" || port === "80")) {
      return `ws://${window.location.host}/ws`;
    }
    return `ws://${host}:9090/ws`;
  }
  return "ws://localhost:9090/ws";
}

export function getLocalHttpUrl() {
  const wsUrl = getLocalWebSocketUrl();
  let httpUrl = wsUrl
    .replace(/^ws:\/\//i, "http://")
    .replace(/^wss:\/\//i, "https://");
  if (httpUrl.endsWith("/ws")) {
    httpUrl = httpUrl.slice(0, -3);
  } else if (httpUrl.endsWith("/")) {
    httpUrl = httpUrl.slice(0, -1);
  }
  return httpUrl;
}

export function validateWebSocketUrl(value) {
  const text = String(value || "").trim();
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
      return { valid: false, error: "URL must start with ws:// or wss://" };
    }
    return { valid: true, url: parsed.toString().replace(/\/$/, "") };
  } catch {
    return { valid: false, error: "Invalid WebSocket URL" };
  }
}

export function getSavedServerWsUrl() {
  try {
    const saved = window.localStorage.getItem(WS_SERVER_URL_STORAGE_KEY);
    if (saved && /^wss?:\/\/.+/i.test(saved.trim())) {
      return saved.trim();
    }
  } catch {}
  return SERVER_WEBSOCKET_URL;
}

export function getWebSocketSourceSettings() {
  const isProdHttps =
    typeof window !== "undefined" &&
    window.location &&
    window.location.protocol === "https:";
  const defaultSource = isProdHttps ? WS_SOURCE_SERVER : WS_SOURCE_LOCAL;

  try {
    const rawSource = window.localStorage.getItem(WS_SOURCE_STORAGE_KEY);
    const source = [WS_SOURCE_SERVER, WS_SOURCE_LOCAL, WS_SOURCE_CHANNEL].includes(rawSource)
      ? rawSource
      : defaultSource;
    const url =
      source === WS_SOURCE_SERVER ? getSavedServerWsUrl() : getLocalWebSocketUrl();
    return { source, url };
  } catch {
    return {
      source: defaultSource,
      url: defaultSource === WS_SOURCE_SERVER ? SERVER_WEBSOCKET_URL : getLocalWebSocketUrl(),
    };
  }
}

export function getWebSocketUrl() {
  return getWebSocketSourceSettings().url;
}

export function saveWebSocketSourceSettings(source, customServerUrl) {
  const nextSource = [WS_SOURCE_SERVER, WS_SOURCE_LOCAL, WS_SOURCE_CHANNEL].includes(source)
    ? source
    : WS_SOURCE_LOCAL;

  if (nextSource === WS_SOURCE_SERVER && customServerUrl) {
    const check = validateWebSocketUrl(customServerUrl);
    if (!check.valid) return check;
    try {
      window.localStorage.setItem(WS_SERVER_URL_STORAGE_KEY, check.url);
    } catch {}
  }

  try {
    window.localStorage.setItem(WS_SOURCE_STORAGE_KEY, nextSource);
  } catch {}

  const url =
    nextSource === WS_SOURCE_SERVER ? getSavedServerWsUrl() : getLocalWebSocketUrl();

  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(WS_CONFIG_CHANGED_EVENT));
  }
  return { valid: true, source: nextSource, url };
}

export function getHttpUrl() {
  const wsUrl = getWebSocketUrl();
  let httpUrl = wsUrl
    .replace(/^ws:\/\//i, "http://")
    .replace(/^wss:\/\//i, "https://");
  if (httpUrl.endsWith("/ws")) {
    httpUrl = httpUrl.slice(0, -3);
  } else if (httpUrl.endsWith("/")) {
    httpUrl = httpUrl.slice(0, -1);
  }
  return httpUrl;
}
