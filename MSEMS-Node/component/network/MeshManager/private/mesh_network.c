#include "mesh_network.h"
#include "mesh_pairing.h"

#include "esp_bridge.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_mesh_lite.h"
#include "esp_netif.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/timers.h"
#include "sdkconfig.h"
#include <arpa/inet.h>
#include <inttypes.h>
#include <stdio.h>
#include <string.h>

#ifndef CONFIG_MESH_CHANNEL
#define CONFIG_MESH_CHANNEL 11
#endif

static const char *TAG = "MeshNetwork";
static bool s_initialized;
static bool s_started_once;
static TimerHandle_t s_info_timer;

static void configure_wifi(void) {
  wifi_config_t station = {0};
  station.sta.pmf_cfg.capable = false;
  station.sta.pmf_cfg.required = false;
  esp_err_t result = esp_bridge_wifi_set_config(WIFI_IF_STA, &station);
  if (result != ESP_OK) {
    ESP_LOGW(TAG, "Configure mesh STA failed: %s", esp_err_to_name(result));
  }

  wifi_config_t access_point = {
      .ap = {.ssid = CONFIG_BRIDGE_SOFTAP_SSID,
             .password = CONFIG_BRIDGE_SOFTAP_PASSWORD,
             .channel = CONFIG_MESH_CHANNEL},
  };
  access_point.ap.pmf_cfg.capable = false;
  access_point.ap.pmf_cfg.required = false;
  result = esp_bridge_wifi_set_config(WIFI_IF_AP, &access_point);
  if (result != ESP_OK) {
    ESP_LOGW(TAG, "Configure mesh AP failed: %s", esp_err_to_name(result));
  }
}

static void apply_pairing_net_cfg(mesh_role_t role) {
  mesh_pair_net_cfg_t pcfg;
  mesh_pairing_get_active_net_cfg(role, &pcfg);

  wifi_config_t access_point = {0};
  strlcpy((char *)access_point.ap.ssid, pcfg.ssid, sizeof(access_point.ap.ssid));
  strlcpy((char *)access_point.ap.password, pcfg.password,
          sizeof(access_point.ap.password));
  access_point.ap.channel = pcfg.channel;
  access_point.ap.pmf_cfg.capable = false;
  access_point.ap.pmf_cfg.required = false;
  (void)esp_bridge_wifi_set_config(WIFI_IF_AP, &access_point);

  esp_mesh_lite_set_mesh_id(pcfg.mesh_id, true);
  (void)esp_mesh_lite_set_softap_info(pcfg.ssid, pcfg.password);
  /* Isolation is enforced by unique per-Root mesh_id + unique SSID + random 16-char WPA2-PSK
   * password (delivered only via AES-128+HMAC BIND_OFFER). Keep allow_others_to_join(true)
   * because libesp_mesh_lite_core v2.x argot-check timer deauths valid stations every 8s. */
  (void)esp_mesh_lite_allow_others_to_join(true);

  ESP_LOGI(TAG, "Applied Mesh isolation (%s): SSID=%s, mesh_id=%u, ch=%u, bound=%d",
           role == MESH_ROLE_ROOT ? "ROOT" : "NODE", pcfg.ssid,
           (unsigned)pcfg.mesh_id, (unsigned)pcfg.channel, (int)pcfg.is_bound);
}

static esp_err_t start_wifi(void) {
  wifi_mode_t mode = WIFI_MODE_NULL;
  esp_err_t result = esp_wifi_get_mode(&mode);
  if (result != ESP_OK) {
    return result;
  }
  if (mode == WIFI_MODE_NULL) {
    result = esp_wifi_set_mode(WIFI_MODE_APSTA);
    if (result != ESP_OK) {
      return result;
    }
  }
  result = esp_wifi_start();
  if (result == ESP_OK || result == ESP_ERR_WIFI_STATE) {
    esp_err_t ps_err = esp_wifi_set_ps(WIFI_PS_NONE);
    if (ps_err != ESP_OK) {
      ESP_LOGW(TAG, "Disable Wi-Fi power save failed: %s",
               esp_err_to_name(ps_err));
    }
    return ESP_OK;
  }
  return result;
}

static void disable_pmf(void) {
  wifi_config_t config;
  if (esp_wifi_get_config(WIFI_IF_AP, &config) == ESP_OK) {
    config.ap.pmf_cfg.capable = false;
    config.ap.pmf_cfg.required = false;
    esp_wifi_set_config(WIFI_IF_AP, &config);
  }
  if (esp_wifi_get_config(WIFI_IF_STA, &config) == ESP_OK) {
    config.sta.pmf_cfg.capable = false;
    config.sta.pmf_cfg.required = false;
    esp_wifi_set_config(WIFI_IF_STA, &config);
  }
}

static void log_system_info(TimerHandle_t timer) {
  (void)timer;
  uint8_t channel = 0;
  wifi_second_chan_t secondary = WIFI_SECOND_CHAN_NONE;
  uint8_t station_mac[6] = {0};
  wifi_ap_record_t parent = {0};
  wifi_sta_list_t children = {0};

  wifi_mode_t cur_mode = WIFI_MODE_NULL;
  (void)esp_wifi_get_mode(&cur_mode);
  esp_wifi_get_channel(&channel, &secondary);
  esp_wifi_get_mac(WIFI_IF_STA, station_mac);
  if (esp_mesh_lite_get_level() > 1) {
    esp_wifi_sta_get_ap_info(&parent);
  }
  if (cur_mode == WIFI_MODE_AP || cur_mode == WIFI_MODE_APSTA) {
    esp_wifi_ap_get_sta_list(&children);
  }

  ESP_LOGI(TAG,
           "ch=%u level=%d bound=%d self=" MACSTR " parent=" MACSTR
           " rssi=%d children=%u heap=%" PRIu32,
           (unsigned)channel, esp_mesh_lite_get_level(),
           (int)mesh_pairing_is_node_bound(), MAC2STR(station_mac),
           MAC2STR(parent.bssid), parent.rssi, (unsigned)children.num,
           esp_get_free_heap_size());
}

esp_err_t mesh_network_set_role(mesh_role_t role) {
  esp_err_t result = start_wifi();
  if (result != ESP_OK) {
    return result;
  }

  if (role == MESH_ROLE_ROOT) {
    (void)esp_wifi_set_mode(WIFI_MODE_APSTA);
    apply_pairing_net_cfg(MESH_ROLE_ROOT);
    result = esp_mesh_lite_set_allowed_level(1);
    esp_mesh_lite_set_wifi_reconnect_interval(4000000, 0, 4000000);
    esp_err_t disconnect_result = esp_wifi_disconnect();
    if (disconnect_result != ESP_OK &&
        disconnect_result != ESP_ERR_WIFI_NOT_CONNECT &&
        disconnect_result != ESP_ERR_WIFI_NOT_STARTED) {
      ESP_LOGW(TAG, "Detach old parent failed: %s",
               esp_err_to_name(disconnect_result));
    }
    if (!s_started_once) {
      esp_mesh_lite_start();
      s_started_once = true;
    }
  } else {
    if (!mesh_pairing_is_node_bound()) {
      /* UNBOUND Node: stay in quiet STA-only ESP-NOW discovery mode!
       * Do NOT start Mesh-Lite reconnect/scan loop so Wi-Fi never spams
       * "Haven't to connect to a suitable AP now!" and channel switching works cleanly. */
      esp_mesh_lite_set_wifi_reconnect_interval(4000000, 0, 4000000);
      (void)esp_wifi_scan_stop();
      (void)esp_wifi_disconnect();
      (void)esp_wifi_set_mode(WIFI_MODE_STA);
      (void)esp_wifi_set_channel(CONFIG_MESH_CHANNEL, WIFI_SECOND_CHAN_NONE);
      ESP_LOGI(TAG, "Node UNBOUND: silent STA discovery mode (ch=%u, ESP-NOW ready)",
               (unsigned)CONFIG_MESH_CHANNEL);
      result = ESP_OK;
    } else {
      (void)esp_wifi_set_mode(WIFI_MODE_APSTA);
      apply_pairing_net_cfg(MESH_ROLE_NODE);
      esp_mesh_lite_set_allowed_level(0);
      result = esp_mesh_lite_set_disallowed_level(1);
      esp_mesh_lite_set_wifi_reconnect_interval(3, 2, 5);
      esp_wifi_disconnect();
      if (result == ESP_OK && s_started_once) {
        esp_mesh_lite_connect();
      }
    }
  }
  mesh_pairing_set_role(role);
  return result;
}

esp_err_t mesh_network_start(mesh_role_t role) {
  esp_err_t result = esp_netif_init();
  if (result != ESP_OK && result != ESP_ERR_INVALID_STATE) {
    return result;
  }
  result = esp_event_loop_create_default();
  if (result != ESP_OK && result != ESP_ERR_INVALID_STATE) {
    return result;
  }

  esp_bridge_create_all_netif();
  configure_wifi();

  if (!s_initialized) {
    mesh_pair_net_cfg_t pcfg;
    mesh_pairing_get_active_net_cfg(role, &pcfg);

    esp_mesh_lite_config_t config = ESP_MESH_LITE_DEFAULT_INIT();
    config.mesh_id = pcfg.mesh_id;
    config.softap_ssid = pcfg.ssid;
    config.softap_password = pcfg.password;
    config.join_mesh_ignore_router_status = true;
    config.join_mesh_without_configured_wifi = true;
    esp_mesh_lite_init(&config);
    s_initialized = true;
  }

  result = mesh_network_set_role(role);
  if (result != ESP_OK) {
    return result;
  }

  if (!s_started_once && (role == MESH_ROLE_ROOT || mesh_pairing_is_node_bound())) {
    esp_mesh_lite_start();
    s_started_once = true;
  }
  (void)mesh_pairing_start_runtime(role);
  disable_pmf();
  (void)esp_wifi_set_ps(WIFI_PS_NONE);

  if (s_info_timer == NULL) {
    s_info_timer = xTimerCreate("mesh_info", pdMS_TO_TICKS(10000), pdTRUE,
                                NULL, log_system_info);
    if (s_info_timer != NULL) {
      xTimerStart(s_info_timer, 0);
    }
  }
  return ESP_OK;
}

void mesh_network_stop_runtime(void) {
  mesh_pairing_stop_runtime();
  if (s_info_timer != NULL) {
    xTimerStop(s_info_timer, 0);
    xTimerDelete(s_info_timer, 0);
    s_info_timer = NULL;
  }
}
