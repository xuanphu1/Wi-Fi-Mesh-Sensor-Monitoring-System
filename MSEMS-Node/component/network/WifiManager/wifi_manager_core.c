#include "wifi_manager_internal.h"
#include "esp_mac.h"
#include "mdns.h"

typedef struct {
  const char *ssid;
  const char *password;
} wifi_boot_credential_t;

/*
 * Danh sách Wi-Fi thử khi khởi động (fallback nếu chưa lưu trong NVS).
 */
static const wifi_boot_credential_t s_boot_wifi_list[] = {
    {.ssid = CONFIG_WIFI_SSID, .password = CONFIG_WIFI_PASS},
    {.ssid = "MrKoi", .password = "12345789"},
    {.ssid = "Vinh Than", .password = "0987110001"},
    {.ssid = "Smile", .password = "hoiphongbencanh"},
};

static wifi_manager_ctx_t s_ctx = {
    .ap_mode_active = false,
    .direct_ap_only = false,
    .sta_configured = false,
    .user_sta_configured = false,
    .sta_connecting = false,
    .stop_requested = false,
    .connect_pending = false,
    .last_reconnect_attempt_tick = 0,
    .initialized = false,
    .event_handlers_registered = false,
    .mdns_started = false,
    .sta_netif = NULL,
    .ap_netif = NULL,
    .mutex = NULL,
    .retry_num = 0,
    .server = NULL,
    .connect_task_handle = NULL,
    .manager_task_handle = NULL,
    .dns_server_task_handle = NULL,
    .dns_sock = -1,
    .dns_stop = false,
    .wifi_state = NULL,
    .ap_ssid = "",
    .ap_ip = "192.168.4.1",
    .ap_netmask = "255.255.255.0",
    .ap_gateway = "192.168.4.1",
};

wifi_manager_ctx_t *wifi_manager_ctx(void) { return &s_ctx; }

static void wifi_manager_ensure_ap_ssid(wifi_manager_ctx_t *ctx) {
  if (ctx->ap_ssid[0] != '\0') {
    return;
  }
  uint8_t mac[6] = {0};
  if (esp_read_mac(mac, ESP_MAC_WIFI_STA) == ESP_OK) {
    snprintf(ctx->ap_ssid, sizeof(ctx->ap_ssid), "MSEMS-NODE-%02X%02X",
             mac[4], mac[5]);
  } else {
    snprintf(ctx->ap_ssid, sizeof(ctx->ap_ssid), "MSEMS-NODE");
  }
}

static void wifi_manager_start_mdns(void) {
  wifi_manager_ctx_t *ctx = wifi_manager_ctx();
  if (ctx->mdns_started) {
    return;
  }
  esp_err_t err = mdns_init();
  if (err != ESP_OK && err != ESP_ERR_INVALID_STATE) {
    ESP_LOGW(WIFI_TAG, "mdns_init failed: %s", esp_err_to_name(err));
    return;
  }

  uint8_t mac[6] = {0};
  (void)esp_read_mac(mac, ESP_MAC_WIFI_STA);
  char host[32];
  snprintf(host, sizeof(host), "msems-node-%02x%02x", mac[4], mac[5]);
  (void)mdns_hostname_set(host);
  (void)mdns_instance_name_set("MSEMS Standalone Node");
  ctx->mdns_started = true;
  ESP_LOGI(WIFI_TAG, "mDNS started (hostname: %s.local)", host);
}

esp_err_t save_sta_credentials_nvs(const char *ssid, const char *password) {
  if (ssid == NULL || ssid[0] == '\0') {
    return ESP_ERR_INVALID_ARG;
  }
  nvs_handle_t h;
  esp_err_t err = nvs_open("wifi_sta", NVS_READWRITE, &h);
  if (err != ESP_OK) {
    return err;
  }
  err = nvs_set_str(h, "ssid", ssid);
  if (err == ESP_OK) {
    err = nvs_set_str(h, "pass", password ? password : "");
  }
  if (err == ESP_OK) {
    err = nvs_commit(h);
  }
  nvs_close(h);
  if (err == ESP_OK) {
    ESP_LOGI(WIFI_TAG, "Saved STA WiFi credentials to NVS (SSID=%s)", ssid);
  }
  return err;
}

esp_err_t load_sta_credentials_nvs(char *ssid, size_t ssid_sz,
                                   char *password, size_t pass_sz) {
  if (ssid == NULL || ssid_sz == 0 || password == NULL || pass_sz == 0) {
    return ESP_ERR_INVALID_ARG;
  }
  ssid[0] = '\0';
  password[0] = '\0';
  nvs_handle_t h;
  esp_err_t err = nvs_open("wifi_sta", NVS_READONLY, &h);
  if (err != ESP_OK) {
    return err;
  }
  size_t s_len = ssid_sz;
  err = nvs_get_str(h, "ssid", ssid, &s_len);
  if (err == ESP_OK && ssid[0] != '\0') {
    size_t p_len = pass_sz;
    if (nvs_get_str(h, "pass", password, &p_len) != ESP_OK) {
      password[0] = '\0';
    }
  } else {
    err = ESP_ERR_NOT_FOUND;
  }
  nvs_close(h);
  return err;
}

static bool wifi_try_sta_once(wifi_manager_ctx_t *ctx, const char *ssid,
                              const char *password, uint32_t timeout_ms,
                              bool mark_user_configured) {
  if (ssid == NULL || ssid[0] == '\0' || strcmp(ssid, "Unknown") == 0) {
    return false;
  }

  wifi_config_t wifi_config = {0};
  wifi_config.sta.pmf_cfg.capable = true;
  wifi_config.sta.pmf_cfg.required = false;
  strncpy((char *)wifi_config.sta.ssid, ssid, sizeof(wifi_config.sta.ssid) - 1);
  if (password != NULL && password[0] != '\0') {
    wifi_config.sta.threshold.authmode = WIFI_AUTH_WPA2_PSK;
    strncpy((char *)wifi_config.sta.password, password,
            sizeof(wifi_config.sta.password) - 1);
  } else {
    wifi_config.sta.threshold.authmode = WIFI_AUTH_OPEN;
  }

  if (xSemaphoreTake(ctx->mutex, pdMS_TO_TICKS(1000)) != pdTRUE) {
    ESP_LOGW(WIFI_TAG, "WiFi mutex busy, skip attempt for SSID=%s", ssid);
    return false;
  }

  xEventGroupClearBits(ctx->event_group, WIFI_CONNECTED_BIT | WIFI_FAIL_BIT |
                                             WIFI_STA_LINKED_BIT);
  esp_wifi_stop();
  esp_wifi_set_mode(WIFI_MODE_STA);
  esp_wifi_set_config(WIFI_IF_STA, &wifi_config);
  esp_wifi_set_ps(WIFI_PS_MIN_MODEM);
  esp_wifi_start();
  xSemaphoreGive(ctx->mutex);

  ESP_LOGI(WIFI_TAG, "Attempting WiFi STA: SSID=%s", ssid);
  EventBits_t bits = xEventGroupWaitBits(
      ctx->event_group, WIFI_CONNECTED_BIT | WIFI_FAIL_BIT, pdFALSE, pdFALSE,
      pdMS_TO_TICKS(timeout_ms));
  if (bits & WIFI_CONNECTED_BIT) {
    strncpy(ctx->configured_ssid, ssid, sizeof(ctx->configured_ssid) - 1);
    ctx->configured_ssid[sizeof(ctx->configured_ssid) - 1] = '\0';
    strncpy(ctx->configured_password, password ? password : "",
            sizeof(ctx->configured_password) - 1);
    ctx->configured_password[sizeof(ctx->configured_password) - 1] = '\0';
    ctx->sta_configured = true;
    ctx->user_sta_configured = mark_user_configured;
    return true;
  }
  return false;
}

static void wifi_event_handler(void *arg, esp_event_base_t event_base,
                               int32_t event_id, void *event_data) {
  (void)arg;
  wifi_manager_ctx_t *ctx = wifi_manager_ctx();
  if (event_base == WIFI_EVENT && event_id == WIFI_EVENT_STA_START) {
    if (!ctx->direct_ap_only) {
      ctx->sta_connecting = true;
      esp_wifi_connect();
    }
  } else if (event_base == WIFI_EVENT && event_id == WIFI_EVENT_STA_CONNECTED) {
    xEventGroupSetBits(ctx->event_group, WIFI_STA_LINKED_BIT);
    xEventGroupClearBits(ctx->event_group, WIFI_FAIL_BIT);
    ctx->sta_connecting = false;
    ESP_LOGI(WIFI_TAG, "WiFi STA link established");
  } else if (event_base == WIFI_EVENT &&
             event_id == WIFI_EVENT_STA_DISCONNECTED) {
    xEventGroupClearBits(ctx->event_group,
                         WIFI_CONNECTED_BIT | WIFI_STA_LINKED_BIT);
    xEventGroupSetBits(ctx->event_group, WIFI_FAIL_BIT);
    ctx->sta_connecting = false;
    ctx->last_reconnect_attempt_tick = xTaskGetTickCount();
    if (ctx->wifi_state) {
      ctx->wifi_state->sta_connected = false;
      ctx->wifi_state->status = STATUS_WARNING;
    }
    if (!ctx->direct_ap_only) {
      ESP_LOGW(WIFI_TAG, "WiFi disconnected, waiting for reconnect scheduler");
    }
  } else if (event_base == IP_EVENT && event_id == IP_EVENT_STA_GOT_IP) {
    ip_event_got_ip_t *event = (ip_event_got_ip_t *)event_data;
    ESP_LOGI(WIFI_TAG, "Got IP: " IPSTR, IP2STR(&event->ip_info.ip));
    ctx->retry_num = 0;
    ctx->sta_connecting = false;
    xEventGroupClearBits(ctx->event_group, WIFI_FAIL_BIT);
    xEventGroupSetBits(ctx->event_group, WIFI_CONNECTED_BIT);
    if (ctx->wifi_state) {
      ctx->wifi_state->sta_connected = true;
      ctx->wifi_state->status = STATUS_OK;
    }
    wifi_manager_start_mdns();
  }
}

void wifi_manager_attach_state(dm_wifi_t *wifi_state) {
  wifi_manager_ctx()->wifi_state = wifi_state;
}

esp_err_t wifi_init_common(void) {
  wifi_manager_ctx_t *ctx = wifi_manager_ctx();
  wifi_manager_ensure_ap_ssid(ctx);
  if (ctx->initialized) {
    ESP_LOGI(WIFI_TAG, "WiFi already initialized");
    return ESP_OK;
  }

  ESP_ERROR_CHECK(esp_netif_init());
  esp_err_t err = esp_event_loop_create_default();
  if (err != ESP_OK && err != ESP_ERR_INVALID_STATE) {
    ESP_ERROR_CHECK(err);
  }

  if (ctx->sta_netif == NULL) {
    ctx->sta_netif = esp_netif_get_handle_from_ifkey("WIFI_STA_DEF");
    if (ctx->sta_netif == NULL) {
      ctx->sta_netif = esp_netif_create_default_wifi_sta();
    }
    if (ctx->sta_netif == NULL) {
      ESP_LOGE(WIFI_TAG, "Failed to create STA netif");
      return ESP_FAIL;
    }
  }

  if (ctx->ap_netif == NULL) {
    ctx->ap_netif = esp_netif_get_handle_from_ifkey("WIFI_AP_DEF");
    if (ctx->ap_netif == NULL) {
      ctx->ap_netif = esp_netif_create_default_wifi_ap();
    }
    if (ctx->ap_netif == NULL) {
      ESP_LOGE(WIFI_TAG, "Failed to create AP netif");
      return ESP_FAIL;
    }
  }

  wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
  err = esp_wifi_init(&cfg);
  if (err != ESP_OK && err != ESP_ERR_WIFI_INIT_STATE) {
    ESP_ERROR_CHECK(err);
  }
  ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));

  if (!ctx->event_handlers_registered) {
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID,
                                               &wifi_event_handler, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP,
                                               &wifi_event_handler, NULL));
    ctx->event_handlers_registered = true;
  }

  ctx->initialized = true;
  return ESP_OK;
}

void wifi_init_sta(void) {
  wifi_manager_ctx_t *ctx = wifi_manager_ctx();
  ctx->stop_requested = false;
  ctx->direct_ap_only = false;
  if (ctx->event_group == NULL) {
    ctx->event_group = xEventGroupCreate();
  }
  if (ctx->mutex == NULL) {
    ctx->mutex = xSemaphoreCreateMutex();
  }

  wifi_init_common();
  wifi_http_load_config_from_nvs();

  bool connected = false;

  /* 1. Try NVS-saved user STA credentials first (2 attempts) */
  char nvs_ssid[33] = {0};
  char nvs_pass[65] = {0};
  if (load_sta_credentials_nvs(nvs_ssid, sizeof(nvs_ssid), nvs_pass,
                               sizeof(nvs_pass)) == ESP_OK &&
      nvs_ssid[0] != '\0') {
    strncpy(ctx->configured_ssid, nvs_ssid, sizeof(ctx->configured_ssid) - 1);
    strncpy(ctx->configured_password, nvs_pass,
            sizeof(ctx->configured_password) - 1);
    ctx->sta_configured = true;
    ctx->user_sta_configured = true;

    for (int attempt = 1; attempt <= 2 && !ctx->stop_requested; attempt++) {
      ESP_LOGI(WIFI_TAG, "NVS WiFi try %d/2 for SSID=%s", attempt, nvs_ssid);
      if (wifi_try_sta_once(ctx, nvs_ssid, nvs_pass, 7000, true)) {
        ESP_LOGI(WIFI_TAG, "Connected NVS WiFi: SSID=%s", nvs_ssid);
        connected = true;
        break;
      }
    }
  }

  /* 2. Fallback to built-in startup list (1 fast attempt per valid entry) */
  if (!connected) {
    for (size_t i = 0;
         i < sizeof(s_boot_wifi_list) / sizeof(s_boot_wifi_list[0]) &&
         !ctx->stop_requested;
         i++) {
      if (wifi_try_sta_once(ctx, s_boot_wifi_list[i].ssid,
                            s_boot_wifi_list[i].password, 6000, false)) {
        ESP_LOGI(WIFI_TAG, "Connected startup WiFi: SSID=%s",
                 s_boot_wifi_list[i].ssid);
        connected = true;
        break;
      }
    }
  }

  if (!connected && !ctx->stop_requested) {
    ESP_LOGI(WIFI_TAG,
             "No STA WiFi connected, starting Captive Setup AP (%s)",
             wifi_manager_get_ap_ssid());
    if (xSemaphoreTake(ctx->mutex, pdMS_TO_TICKS(1000)) == pdTRUE) {
      esp_wifi_stop();
      vTaskDelay(pdMS_TO_TICKS(200));
      wifi_init_ap_ex(true, false);
      xSemaphoreGive(ctx->mutex);
    }
  }

  if (ctx->connect_task_handle == NULL) {
    xTaskCreatePinnedToCore(wifi_connect_task, "wifi_connect", 4096, NULL, 5,
                            &ctx->connect_task_handle, 0);
  }
  if (ctx->manager_task_handle == NULL) {
    xTaskCreatePinnedToCore(wifi_manager_task, "wifi_mgr", 4096, NULL, 5,
                            &ctx->manager_task_handle, 0);
  }
}

void wifi_init_direct_ap(void) {
  wifi_manager_ctx_t *ctx = wifi_manager_ctx();
  ctx->stop_requested = false;
  ctx->direct_ap_only = true;
  ctx->connect_pending = false;
  ctx->sta_connecting = false;
  if (ctx->event_group == NULL) {
    ctx->event_group = xEventGroupCreate();
  }
  if (ctx->mutex == NULL) {
    ctx->mutex = xSemaphoreCreateMutex();
  }

  wifi_init_common();
  wifi_http_load_config_from_nvs();

  if (xSemaphoreTake(ctx->mutex, pdMS_TO_TICKS(1000)) == pdTRUE) {
    xEventGroupClearBits(ctx->event_group,
                         WIFI_CONNECTED_BIT | WIFI_STA_LINKED_BIT);
    esp_wifi_stop();
    vTaskDelay(pdMS_TO_TICKS(150));
    /* Pure SoftAP (no STA retry spam, no captive DNS hijacking) + /ws server */
    wifi_init_ap_ex(false, true);
    xSemaphoreGive(ctx->mutex);
  }
}

void wifi_init_setup_portal(void) {
  wifi_manager_ctx_t *ctx = wifi_manager_ctx();
  ctx->stop_requested = false;
  ctx->direct_ap_only = false;
  ctx->connect_pending = false;
  ctx->sta_connecting = false;
  if (ctx->event_group == NULL) {
    ctx->event_group = xEventGroupCreate();
  }
  if (ctx->mutex == NULL) {
    ctx->mutex = xSemaphoreCreateMutex();
  }

  wifi_init_common();
  wifi_http_load_config_from_nvs();

  if (xSemaphoreTake(ctx->mutex, pdMS_TO_TICKS(1000)) == pdTRUE) {
    xEventGroupClearBits(ctx->event_group,
                         WIFI_CONNECTED_BIT | WIFI_STA_LINKED_BIT);
    esp_wifi_stop();
    vTaskDelay(pdMS_TO_TICKS(150));
    wifi_init_ap_ex(true, false);
    xSemaphoreGive(ctx->mutex);
  }

  if (ctx->connect_task_handle == NULL) {
    xTaskCreatePinnedToCore(wifi_connect_task, "wifi_connect", 4096, NULL, 5,
                            &ctx->connect_task_handle, 0);
  }
  if (ctx->manager_task_handle == NULL) {
    xTaskCreatePinnedToCore(wifi_manager_task, "wifi_mgr", 4096, NULL, 5,
                            &ctx->manager_task_handle, 0);
  }
}

bool wifi_manager_connect_sta(const char *ssid, const char *password,
                              uint32_t timeout_ms) {
  if (ssid == NULL || ssid[0] == '\0') {
    return false;
  }

  wifi_manager_ctx_t *ctx = wifi_manager_ctx();
  ctx->stop_requested = false;
  ctx->direct_ap_only = false;
  if (ctx->event_group == NULL) {
    ctx->event_group = xEventGroupCreate();
  }
  if (ctx->mutex == NULL) {
    ctx->mutex = xSemaphoreCreateMutex();
  }

  wifi_init_common();
  uint32_t wait_ms = (timeout_ms > 0) ? timeout_ms : 15000U;
  return wifi_try_sta_once(ctx, ssid, password, wait_ms, true);
}

bool wifi_manager_stop_tasks(void) {
  wifi_manager_ctx_t *ctx = wifi_manager_ctx();
  ctx->stop_requested = true;
  ctx->direct_ap_only = false;
  ctx->connect_pending = false;
  ctx->sta_connecting = false;
  ctx->sta_configured = false;
  ctx->user_sta_configured = false;
  ctx->last_reconnect_attempt_tick = xTaskGetTickCount();

  (void)stop_webserver();
  wifi_local_ws_reset_state();
  ctx->dns_stop = true;
  if (ctx->dns_sock >= 0) {
    shutdown(ctx->dns_sock, SHUT_RDWR);
    close(ctx->dns_sock);
    ctx->dns_sock = -1;
  }

  if (ctx->event_group != NULL) {
    xEventGroupClearBits(ctx->event_group,
                         WIFI_CONNECTED_BIT | WIFI_STA_LINKED_BIT);
    xEventGroupSetBits(ctx->event_group, WIFI_FAIL_BIT | WIFI_AP_MODE_BIT);
  }

  bool tasks_stopped = false;
  for (int i = 0; i < 40; i++) {
    if (ctx->connect_task_handle == NULL && ctx->manager_task_handle == NULL) {
      tasks_stopped = true;
      break;
    }
    vTaskDelay(pdMS_TO_TICKS(100));
  }

  if (!tasks_stopped) {
    ESP_LOGE(WIFI_TAG,
             "wifi_manager_stop_tasks: timeout waiting for worker tasks to exit");
    return false;
  }

  ctx->initialized = false;
  ctx->ap_mode_active = false;
  ctx->sta_netif = NULL;
  ctx->ap_netif = NULL;
  return true;
}

bool is_wifi_connected(void) {
  wifi_manager_ctx_t *ctx = wifi_manager_ctx();
  if (ctx->event_group == NULL || ctx->direct_ap_only) {
    return false;
  }
  EventBits_t bits = xEventGroupGetBits(ctx->event_group);
  return (bits & WIFI_CONNECTED_BIT) == WIFI_CONNECTED_BIT;
}

bool is_wifi_connecting(void) {
  wifi_manager_ctx_t *ctx = wifi_manager_ctx();
  if (ctx->event_group == NULL || ctx->direct_ap_only) {
    return false;
  }
  EventBits_t bits = xEventGroupGetBits(ctx->event_group);
  return !(bits & WIFI_STA_LINKED_BIT) && !(bits & WIFI_AP_MODE_BIT) &&
         !(bits & WIFI_FAIL_BIT) && ctx->connect_pending;
}

bool wifi_manager_is_ap_active(void) {
  return wifi_manager_ctx()->ap_mode_active;
}

bool wifi_manager_is_direct_ap_mode(void) {
  wifi_manager_ctx_t *ctx = wifi_manager_ctx();
  return ctx->ap_mode_active && ctx->direct_ap_only;
}

void wifi_manager_get_mac(uint8_t mac[6]) {
  if (mac == NULL) {
    return;
  }
  if (esp_read_mac(mac, ESP_MAC_WIFI_STA) != ESP_OK) {
    memset(mac, 0, 6);
  }
}

int8_t wifi_manager_get_rssi(void) {
  wifi_ap_record_t ap_info;
  if (is_wifi_connected() && esp_wifi_sta_get_ap_info(&ap_info) == ESP_OK) {
    return ap_info.rssi;
  }
  return 0;
}

const char *wifi_manager_get_ap_ssid(void) {
  wifi_manager_ctx_t *ctx = wifi_manager_ctx();
  wifi_manager_ensure_ap_ssid(ctx);
  return ctx->ap_ssid;
}

const char *wifi_manager_get_ap_ip(void) {
  return wifi_manager_ctx()->ap_ip;
}

const char *wifi_manager_get_connected_ssid(void) {
  wifi_manager_ctx_t *ctx = wifi_manager_ctx();
  if (!is_wifi_connected()) {
    return "";
  }
  return ctx->configured_ssid;
}
