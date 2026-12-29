#include "WSHandle.h"
#include "esp_crt_bundle.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "mdns.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "sdkconfig.h"
#include <limits.h>
#include <stdio.h>
#include <string.h>

#define WS_TEXT_OPCODE 0x01
#define WS_BINARY_OPCODE 0x02
#define WS_MDNS_QUERY_TIMEOUT_MS 3000

#ifndef CONFIG_WS_LOCAL_URL
#define CONFIG_WS_LOCAL_URL "ws://systemmsems.local:9090/ws"
#endif

#ifndef CONFIG_WS_SERVER_URL
#define CONFIG_WS_SERVER_URL "wss://systemmsems.msems.click/ws"
#endif

static const char *TAG_WS = "WSHandle";

typedef struct {
  esp_websocket_client_handle_t client;
  SemaphoreHandle_t lock;
  SemaphoreHandle_t send_lock;
  char url[WS_HANDLE_URL_MAX_LEN];
  char headers[256];
  ws_handle_target_t target;
  bool nvs_loaded;
  bool restart_requested;
  int network_timeout_ms;
  int reconnect_timeout_ms;
  size_t ping_interval_sec;
  bool connected;
  bool initialized;
  ws_handle_event_cb_t event_cb;
  ws_handle_rx_cb_t rx_cb;
  void *user_ctx;
} ws_handle_state_t;

static ws_handle_state_t s_ws = {
#if defined(CONFIG_WS_TARGET_SERVER)
    .target = WS_HANDLE_TARGET_SERVER,
#else
    .target = WS_HANDLE_TARGET_LOCAL,
#endif
    .network_timeout_ms = 10000,
    .reconnect_timeout_ms = 5000,
    .ping_interval_sec = 10,
};

static void websocket_event_handler(void *arg, esp_event_base_t base,
                                    int32_t event_id, void *event_data);

static esp_err_t ws_lock_init(void) {
  if (s_ws.lock == NULL) {
    s_ws.lock = xSemaphoreCreateMutex();
    if (s_ws.lock == NULL) {
      return ESP_ERR_NO_MEM;
    }
  }
  if (s_ws.send_lock == NULL) {
    s_ws.send_lock = xSemaphoreCreateMutex();
    if (s_ws.send_lock == NULL) {
      return ESP_ERR_NO_MEM;
    }
  }
  return ESP_OK;
}

static bool ws_take_lock(TickType_t timeout_ticks) {
  return s_ws.lock != NULL &&
         xSemaphoreTake(s_ws.lock, timeout_ticks) == pdTRUE;
}

static void ws_give_lock(void) {
  if (s_ws.lock != NULL) {
    xSemaphoreGive(s_ws.lock);
  }
}

static void ws_copy_string(char *dst, size_t dst_len, const char *src) {
  if (dst == NULL || dst_len == 0) {
    return;
  }
  if (src == NULL) {
    dst[0] = '\0';
    return;
  }
  strncpy(dst, src, dst_len - 1);
  dst[dst_len - 1] = '\0';
}

static void ws_load_nvs_once_locked(void) {
  if (s_ws.nvs_loaded) {
    return;
  }
  s_ws.nvs_loaded = true;

  nvs_handle_t h;
  if (nvs_open(WS_HANDLE_DEFAULT_NVS_NAMESPACE, NVS_READONLY, &h) != ESP_OK) {
    return;
  }

  uint8_t saved_target = 0xFF;
  if (nvs_get_u8(h, WS_HANDLE_TARGET_NVS_KEY, &saved_target) == ESP_OK &&
      saved_target <= (uint8_t)WS_HANDLE_TARGET_CUSTOM) {
    s_ws.target = (ws_handle_target_t)saved_target;
  }

  size_t req_len = sizeof(s_ws.url);
  if (nvs_get_str(h, WS_HANDLE_DEFAULT_NVS_KEY, s_ws.url, &req_len) != ESP_OK) {
    s_ws.url[0] = '\0';
  }
  nvs_close(h);
}

static const char *ws_effective_url_locked(void) {
  ws_load_nvs_once_locked();
  if (s_ws.target == WS_HANDLE_TARGET_LOCAL) {
    return CONFIG_WS_LOCAL_URL;
  }
  if (s_ws.target == WS_HANDLE_TARGET_SERVER) {
    return CONFIG_WS_SERVER_URL;
  }
  if (s_ws.url[0] != '\0') {
    return s_ws.url;
  }
  return CONFIG_WS_LOCAL_URL;
}

esp_err_t WSHandle_ResolveLocalUrl(const char *url, char *resolved_out,
                                   size_t resolved_sz) {
  if (url == NULL || url[0] == '\0' || resolved_out == NULL ||
      resolved_sz == 0) {
    return ESP_ERR_INVALID_ARG;
  }

  const char *scheme = NULL;
  size_t scheme_len = 0;
  if (strncmp(url, "ws://", 5) == 0) {
    scheme = "ws://";
    scheme_len = 5;
  } else if (strncmp(url, "wss://", 6) == 0) {
    scheme = "wss://";
    scheme_len = 6;
  } else {
    ws_copy_string(resolved_out, resolved_sz, url);
    return ESP_OK;
  }

  const char *local_suffix = ".local";
  const char *host_begin = url + scheme_len;
  const char *suffix = strstr(host_begin, local_suffix);
  if (suffix == NULL) {
    ws_copy_string(resolved_out, resolved_sz, url);
    return ESP_OK;
  }

  const char *tail = suffix + strlen(local_suffix);
  if (*tail != '\0' && *tail != ':' && *tail != '/') {
    ws_copy_string(resolved_out, resolved_sz, url);
    return ESP_OK;
  }

  size_t hostname_len = (size_t)(suffix - host_begin);
  if (hostname_len == 0 || hostname_len >= 64) {
    ESP_LOGE(TAG_WS, "Invalid mDNS hostname in URL: %s", url);
    return ESP_ERR_INVALID_ARG;
  }

  char hostname[64];
  memcpy(hostname, host_begin, hostname_len);
  hostname[hostname_len] = '\0';

  esp_ip4_addr_t address = {0};
  esp_err_t err = mdns_query_a(hostname, WS_MDNS_QUERY_TIMEOUT_MS, &address);
  if (err != ESP_OK) {
    ESP_LOGW(TAG_WS, "mDNS lookup failed for %s.local: %s", hostname,
             esp_err_to_name(err));
    return err;
  }

  int written = snprintf(resolved_out, resolved_sz, "%s" IPSTR "%s", scheme,
                         IP2STR(&address), tail);
  if (written < 0 || (size_t)written >= resolved_sz) {
    return ESP_ERR_NO_MEM;
  }

  ESP_LOGI(TAG_WS, "mDNS resolved %s.local -> " IPSTR " (%s)", hostname,
           IP2STR(&address), resolved_out);
  return ESP_OK;
}

static esp_err_t ws_create_client_locked(void) {
  if (s_ws.client != NULL) {
    return ESP_OK;
  }

  const char *configured_url = ws_effective_url_locked();
  if (configured_url == NULL || configured_url[0] == '\0') {
    return ESP_ERR_INVALID_ARG;
  }

  char resolved_url[256];
  esp_err_t res_err =
      WSHandle_ResolveLocalUrl(configured_url, resolved_url, sizeof(resolved_url));
  if (res_err != ESP_OK) {
    return res_err;
  }

  const bool use_tls = (strncmp(resolved_url, "wss://", 6) == 0);
  esp_websocket_client_config_t cfg = {
      .uri = resolved_url,
      .network_timeout_ms = s_ws.network_timeout_ms,
      .reconnect_timeout_ms = s_ws.reconnect_timeout_ms,
      .task_stack = 6144,
      .buffer_size = 3600,
      .keep_alive_enable = true,
      .crt_bundle_attach = use_tls ? esp_crt_bundle_attach : NULL,
  };

  if (s_ws.headers[0] != '\0') {
    cfg.headers = s_ws.headers;
  }

  ESP_LOGI(TAG_WS, "Starting WS client (%s): %s", use_tls ? "TLS" : "plain",
           resolved_url);

  s_ws.client = esp_websocket_client_init(&cfg);
  if (s_ws.client == NULL) {
    return ESP_FAIL;
  }

  if (s_ws.ping_interval_sec > 0) {
    (void)esp_websocket_client_set_ping_interval_sec(s_ws.client,
                                                     s_ws.ping_interval_sec);
  }

  esp_err_t ret = esp_websocket_register_events(
      s_ws.client, WEBSOCKET_EVENT_ANY, websocket_event_handler, NULL);
  if (ret != ESP_OK) {
    esp_websocket_client_destroy(s_ws.client);
    s_ws.client = NULL;
    return ret;
  }

  return ESP_OK;
}

static void ws_dispatch_event(const ws_handle_event_data_t *event) {
  ws_handle_event_cb_t event_cb = NULL;
  ws_handle_rx_cb_t rx_cb = NULL;
  void *user_ctx = NULL;

  if (ws_take_lock(pdMS_TO_TICKS(100))) {
    event_cb = s_ws.event_cb;
    rx_cb = s_ws.rx_cb;
    user_ctx = s_ws.user_ctx;
    ws_give_lock();
  }

  if (event_cb != NULL) {
    event_cb(event, user_ctx);
  }

  if (event != NULL && event->event == WS_HANDLE_EVENT_DATA && rx_cb != NULL) {
    rx_cb(event->data, event->data_len, event->is_binary, user_ctx);
  }
}

static void websocket_event_handler(void *arg, esp_event_base_t base,
                                    int32_t event_id, void *event_data) {
  (void)arg;
  (void)base;

  esp_websocket_event_data_t *data = (esp_websocket_event_data_t *)event_data;
  ws_handle_event_data_t event = {
      .event = WS_HANDLE_EVENT_ERROR,
      .data = NULL,
      .data_len = 0,
      .is_binary = false,
      .fin = false,
      .op_code = 0,
      .payload_len = 0,
      .payload_offset = 0,
      .error = NULL,
  };

  if (data != NULL) {
    event.data = (const uint8_t *)data->data_ptr;
    event.data_len = data->data_len > 0 ? (size_t)data->data_len : 0;
    event.is_binary = (data->op_code == WS_BINARY_OPCODE);
    event.fin = data->fin;
    event.op_code = data->op_code;
    event.payload_len = data->payload_len;
    event.payload_offset = data->payload_offset;
    event.error = &data->error_handle;
  }

  switch (event_id) {
  case WEBSOCKET_EVENT_CONNECTED:
    if (ws_take_lock(pdMS_TO_TICKS(100))) {
      s_ws.connected = true;
      ws_give_lock();
    }
    event.event = WS_HANDLE_EVENT_CONNECTED;
    ESP_LOGI(TAG_WS, "WebSocket connected");
    break;

  case WEBSOCKET_EVENT_DISCONNECTED:
    if (ws_take_lock(pdMS_TO_TICKS(100))) {
      s_ws.connected = false;
      ws_give_lock();
    }
    event.event = WS_HANDLE_EVENT_DISCONNECTED;
    ESP_LOGW(TAG_WS, "WebSocket disconnected");
    break;

  case WEBSOCKET_EVENT_DATA:
    event.event = WS_HANDLE_EVENT_DATA;
    ESP_LOGD(TAG_WS, "rx %u bytes, opcode=%u, fin=%d",
             (unsigned)event.data_len, (unsigned)event.op_code,
             event.fin ? 1 : 0);
    break;

  case WEBSOCKET_EVENT_ERROR:
    event.event = WS_HANDLE_EVENT_ERROR;
    ESP_LOGW(TAG_WS, "WebSocket transport error");
    break;

  default:
    return;
  }

  ws_dispatch_event(&event);
}

esp_err_t WSHandle_Init(const ws_handle_config_t *config) {
  esp_err_t ret = ws_lock_init();
  if (ret != ESP_OK) {
    return ret;
  }

  if (!ws_take_lock(pdMS_TO_TICKS(1000))) {
    return ESP_ERR_TIMEOUT;
  }

  ws_load_nvs_once_locked();

  if (config != NULL) {
    if (config->uri != NULL && config->uri[0] != '\0') {
      ws_copy_string(s_ws.url, sizeof(s_ws.url), config->uri);
    }
    if (config->headers != NULL) {
      ws_copy_string(s_ws.headers, sizeof(s_ws.headers), config->headers);
    }
    if (config->network_timeout_ms > 0) {
      s_ws.network_timeout_ms = config->network_timeout_ms;
    }
    if (config->reconnect_timeout_ms > 0) {
      s_ws.reconnect_timeout_ms = config->reconnect_timeout_ms;
    }
    if (config->ping_interval_sec > 0) {
      s_ws.ping_interval_sec = config->ping_interval_sec;
    }
    s_ws.event_cb = config->event_cb;
    s_ws.rx_cb = config->rx_cb;
    s_ws.user_ctx = config->user_ctx;
  }

  s_ws.initialized = true;
  bool auto_start = (config != NULL && config->auto_start);
  ws_give_lock();

  if (auto_start) {
    return WSHandle_Start();
  }
  return ESP_OK;
}

esp_err_t WSHandle_SetCallbacks(ws_handle_event_cb_t event_cb,
                                ws_handle_rx_cb_t rx_cb, void *user_ctx) {
  esp_err_t ret = ws_lock_init();
  if (ret != ESP_OK) {
    return ret;
  }

  if (!ws_take_lock(pdMS_TO_TICKS(1000))) {
    return ESP_ERR_TIMEOUT;
  }

  s_ws.event_cb = event_cb;
  s_ws.rx_cb = rx_cb;
  s_ws.user_ctx = user_ctx;
  ws_give_lock();
  return ESP_OK;
}

esp_err_t WSHandle_Start(void) {
  esp_err_t ret = ws_lock_init();
  if (ret != ESP_OK) {
    return ret;
  }

  if (!ws_take_lock(pdMS_TO_TICKS(5000))) {
    return ESP_ERR_TIMEOUT;
  }

  ret = ws_create_client_locked();
  if (ret == ESP_OK) {
    ret = esp_websocket_client_start(s_ws.client);
    if (ret != ESP_OK) {
      esp_websocket_client_destroy(s_ws.client);
      s_ws.client = NULL;
    }
  }

  ws_give_lock();
  return ret;
}

esp_err_t WSHandle_Stop(void) {
  if (s_ws.lock == NULL) {
    return ESP_OK;
  }

  if (!ws_take_lock(pdMS_TO_TICKS(1000))) {
    return ESP_ERR_TIMEOUT;
  }

  esp_websocket_client_handle_t client = s_ws.client;
  s_ws.client = NULL;
  s_ws.connected = false;
  ws_give_lock();

  if (client == NULL) {
    return ESP_OK;
  }

  if (s_ws.send_lock != NULL) {
    (void)xSemaphoreTake(s_ws.send_lock, pdMS_TO_TICKS(500));
  }
  esp_err_t stop_ret = esp_websocket_client_stop(client);
  esp_err_t destroy_ret = esp_websocket_client_destroy(client);
  if (s_ws.send_lock != NULL) {
    xSemaphoreGive(s_ws.send_lock);
  }
  return stop_ret != ESP_OK ? stop_ret : destroy_ret;
}

esp_err_t WSHandle_Deinit(void) {
  esp_err_t ret = WSHandle_Stop();
  if (ws_take_lock(pdMS_TO_TICKS(1000))) {
    s_ws.initialized = false;
    s_ws.event_cb = NULL;
    s_ws.rx_cb = NULL;
    s_ws.user_ctx = NULL;
    ws_give_lock();
  }
  return ret;
}

bool WSHandle_IsStarted(void) {
  bool started = false;
  if (ws_take_lock(pdMS_TO_TICKS(100))) {
    started = (s_ws.client != NULL);
    ws_give_lock();
  }
  return started;
}

bool WSHandle_IsConnected(void) {
  bool connected = false;
  if (ws_take_lock(pdMS_TO_TICKS(100))) {
    connected = (s_ws.client != NULL && s_ws.connected &&
                 esp_websocket_client_is_connected(s_ws.client));
    ws_give_lock();
  }
  return connected;
}

bool WSHandle_TakeRestartRequest(void) {
  bool req = false;
  if (ws_take_lock(pdMS_TO_TICKS(100))) {
    req = s_ws.restart_requested;
    s_ws.restart_requested = false;
    ws_give_lock();
  }
  return req;
}

esp_websocket_client_handle_t WSHandle_GetClient(void) {
  esp_websocket_client_handle_t client = NULL;
  if (ws_take_lock(pdMS_TO_TICKS(100))) {
    client = s_ws.client;
    ws_give_lock();
  }
  return client;
}

esp_err_t WSHandle_SelectTarget(ws_handle_target_t target) {
  if (target != WS_HANDLE_TARGET_LOCAL && target != WS_HANDLE_TARGET_SERVER &&
      target != WS_HANDLE_TARGET_CUSTOM) {
    return ESP_ERR_INVALID_ARG;
  }
  if (ws_lock_init() != ESP_OK) {
    return ESP_ERR_NO_MEM;
  }
  if (!ws_take_lock(pdMS_TO_TICKS(1000))) {
    return ESP_ERR_TIMEOUT;
  }
  ws_load_nvs_once_locked();
  s_ws.target = target;
  s_ws.restart_requested = true;
  ws_give_lock();

  nvs_handle_t h;
  esp_err_t err = nvs_open(WS_HANDLE_DEFAULT_NVS_NAMESPACE, NVS_READWRITE, &h);
  if (err == ESP_OK) {
    err = nvs_set_u8(h, WS_HANDLE_TARGET_NVS_KEY, (uint8_t)target);
    if (err == ESP_OK) {
      err = nvs_commit(h);
    }
    nvs_close(h);
  }
  ESP_LOGI(TAG_WS, "Selected WS target=%d (%s)", (int)target, get_ws_url());
  return err;
}

ws_handle_target_t WSHandle_GetTarget(void) {
  if (ws_lock_init() == ESP_OK && ws_take_lock(pdMS_TO_TICKS(200))) {
    ws_load_nvs_once_locked();
    ws_handle_target_t t = s_ws.target;
    ws_give_lock();
    return t;
  }
  return s_ws.target;
}

esp_err_t WSHandle_SetUrl(const char *url) {
  if (url == NULL || url[0] == '\0' || strlen(url) >= WS_HANDLE_URL_MAX_LEN) {
    return ESP_ERR_INVALID_ARG;
  }
  if (ws_lock_init() != ESP_OK) {
    return ESP_ERR_NO_MEM;
  }
  if (!ws_take_lock(pdMS_TO_TICKS(1000))) {
    return ESP_ERR_TIMEOUT;
  }
  ws_load_nvs_once_locked();
  ws_copy_string(s_ws.url, sizeof(s_ws.url), url);
  if (strstr(url, "systemmsems.local") != NULL) {
    s_ws.target = WS_HANDLE_TARGET_LOCAL;
  } else if (strstr(url, "msems.click") != NULL ||
             strncmp(url, "wss://", 6) == 0) {
    s_ws.target = WS_HANDLE_TARGET_SERVER;
  } else {
    s_ws.target = WS_HANDLE_TARGET_CUSTOM;
  }
  s_ws.restart_requested = true;
  ws_give_lock();
  return ESP_OK;
}

const char *WSHandle_GetUrl(void) {
  if (ws_lock_init() == ESP_OK && ws_take_lock(pdMS_TO_TICKS(200))) {
    const char *u = ws_effective_url_locked();
    ws_give_lock();
    return u;
  }
  return CONFIG_WS_LOCAL_URL;
}

esp_err_t WSHandle_SaveUrl(const char *url) {
  esp_err_t ret = WSHandle_SetUrl(url);
  if (ret != ESP_OK) {
    return ret;
  }

  ws_handle_target_t target = WSHandle_GetTarget();
  nvs_handle_t nvs_handle;
  ret = nvs_open(WS_HANDLE_DEFAULT_NVS_NAMESPACE, NVS_READWRITE, &nvs_handle);
  if (ret != ESP_OK) {
    return ret;
  }

  ret = nvs_set_str(nvs_handle, WS_HANDLE_DEFAULT_NVS_KEY, url);
  if (ret == ESP_OK) {
    ret = nvs_set_u8(nvs_handle, WS_HANDLE_TARGET_NVS_KEY, (uint8_t)target);
  }
  if (ret == ESP_OK) {
    ret = nvs_commit(nvs_handle);
  }
  nvs_close(nvs_handle);
  ESP_LOGI(TAG_WS, "Saved WS URL to NVS: %s (target=%d)", url, (int)target);
  return ret;
}

esp_err_t WSHandle_LoadUrl(char *url, size_t len) {
  if (url == NULL || len == 0) {
    return ESP_ERR_INVALID_ARG;
  }
  const char *effective = WSHandle_GetUrl();
  ws_copy_string(url, len, effective);
  return ESP_OK;
}

esp_err_t WSHandle_SendText(const char *text, TickType_t timeout_ticks) {
  if (text == NULL) {
    return ESP_ERR_INVALID_ARG;
  }
  if (s_ws.send_lock == NULL ||
      xSemaphoreTake(s_ws.send_lock, pdMS_TO_TICKS(1000)) != pdTRUE) {
    return ESP_ERR_TIMEOUT;
  }

  esp_websocket_client_handle_t client = s_ws.client;
  if (client == NULL || !s_ws.connected ||
      !esp_websocket_client_is_connected(client)) {
    xSemaphoreGive(s_ws.send_lock);
    return ESP_ERR_INVALID_STATE;
  }

  size_t len = strlen(text);
  int sent = esp_websocket_client_send_text(client, text, (int)len,
                                            timeout_ticks);
  xSemaphoreGive(s_ws.send_lock);
  return (sent >= 0) ? ESP_OK : ESP_FAIL;
}

esp_err_t WSHandle_SendBinary(const void *data, size_t len,
                              TickType_t timeout_ticks) {
  if (data == NULL || len == 0) {
    return ESP_ERR_INVALID_ARG;
  }
  if (s_ws.send_lock == NULL ||
      xSemaphoreTake(s_ws.send_lock, pdMS_TO_TICKS(1000)) != pdTRUE) {
    return ESP_ERR_TIMEOUT;
  }

  esp_websocket_client_handle_t client = s_ws.client;
  if (client == NULL || !s_ws.connected ||
      !esp_websocket_client_is_connected(client)) {
    xSemaphoreGive(s_ws.send_lock);
    return ESP_ERR_INVALID_STATE;
  }

  int sent = esp_websocket_client_send_bin(client, (const char *)data,
                                           (int)len, timeout_ticks);
  xSemaphoreGive(s_ws.send_lock);
  return (sent >= 0) ? ESP_OK : ESP_FAIL;
}

esp_err_t save_ws_url(const char *url) { return WSHandle_SaveUrl(url); }

esp_err_t load_ws_url(char *url, size_t len) {
  return WSHandle_LoadUrl(url, len);
}

const char *get_ws_url(void) { return WSHandle_GetUrl(); }

void WebSocket_Handler(void *pvParameter) {
  (void)pvParameter;
  (void)WSHandle_Start();
  vTaskDelete(NULL);
}
