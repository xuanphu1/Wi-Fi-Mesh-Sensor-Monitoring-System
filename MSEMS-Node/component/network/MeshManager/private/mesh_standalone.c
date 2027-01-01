#include "mesh_standalone.h"

#include "ActuatorManager.h"
#include "ErrorCodes.h"
#include "PowerManager.h"
#include "SensorManager.h"
#include "SensorRegistry.h"
#include "StorageManager.h"
#include "TimeManager.h"
#include "cJSON.h"
#include "esp_app_desc.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/task.h"
#include "mesh_highrate.h"
#include "mesh_telemetry.h"
#include <ctype.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/time.h>
#include <time.h>

static const char *TAG = "StandaloneNet";

#define STANDALONE_WAKE_BIT BIT0
#define STANDALONE_STOP_BIT BIT1
#define STANDALONE_LINK_UP_BIT BIT2

#define STANDALONE_POLL_MS 50U
#define STANDALONE_NODE_STATUS_MS 2000U
#define STANDALONE_GW_STATUS_MS 5000U
#define STANDALONE_TIME_SYNC_RETRY_MS 15000U
#define STANDALONE_BIN_BUNDLE_MAX 3500U

typedef struct {
  DataManager_t *data;
  mesh_standalone_io_t io;
  EventGroupHandle_t events;
  TaskHandle_t task;
  volatile bool running;
  volatile bool stop_req;
  volatile bool time_synced;
  bool last_link_online;
  bool has_status_sig;
  bool has_sd_state;
  uint8_t last_sd_state;
  uint32_t last_status_sig;
  uint32_t node_status_seq;
  uint32_t port_seq[NUM_PORTS];
  TickType_t next_port_send_tick[NUM_PORTS];
  TickType_t next_node_status_tick;
  TickType_t next_gw_status_tick;
  TickType_t last_time_sync_req_tick;
  int64_t last_sd_sync_us;
  uint32_t tx_packets;
  uint32_t rx_packets;
  uint32_t ws_reconnects;
  bool connected_once;
  char self_mac[18];
  char gw_id[20];
} standalone_ctx_t;

static standalone_ctx_t s_st = {0};

static void standalone_wake_cb(void *context) {
  standalone_ctx_t *st = (standalone_ctx_t *)context;
  if (st != NULL && st->events != NULL) {
    xEventGroupSetBits(st->events, STANDALONE_WAKE_BIT);
  }
}

static void standalone_wake_isr_cb(void *context,
                                   BaseType_t *high_task_awoken) {
  standalone_ctx_t *st = (standalone_ctx_t *)context;
  if (st != NULL && st->events != NULL) {
    (void)xEventGroupSetBitsFromISR(st->events, STANDALONE_WAKE_BIT,
                                    high_task_awoken);
  }
}

static void standalone_init_identity(standalone_ctx_t *st) {
  uint8_t mac[6] = {0};
  if (esp_read_mac(mac, ESP_MAC_WIFI_STA) == ESP_OK) {
    snprintf(st->self_mac, sizeof(st->self_mac),
             "%02X:%02X:%02X:%02X:%02X:%02X", mac[0], mac[1], mac[2], mac[3],
             mac[4], mac[5]);
    snprintf(st->gw_id, sizeof(st->gw_id), "NODE-%02X%02X%02X", mac[3], mac[4],
             mac[5]);
  } else {
    snprintf(st->self_mac, sizeof(st->self_mac), "00:00:00:00:00:00");
    snprintf(st->gw_id, sizeof(st->gw_id), "NODE-000000");
  }
}

static int actuator_ch_to_gpio(int ch) {
  switch (ch) {
  case 1:
    return PIN_ACTUATOR_IO1_P1;
  case 2:
    return PIN_ACTUATOR_IO3_P2;
  case 3:
    return PIN_ACTUATOR_IO1_P3;
  default:
    return -1;
  }
}

static bool standalone_target_matches(const char *target) {
  if (target == NULL || target[0] == '\0' || strcasecmp(target, "all") == 0) {
    return true;
  }
  if (strcasecmp(target, s_st.self_mac) == 0 ||
      strcasecmp(target, s_st.gw_id) == 0) {
    return true;
  }
  return false;
}

static bool standalone_send_text(const char *json, size_t len) {
  if (!s_st.running || json == NULL || len == 0 || s_st.io.tx_text == NULL) {
    return false;
  }
  if (s_st.io.is_online != NULL && !s_st.io.is_online(s_st.io.user_ctx)) {
    return false;
  }
  bool ok = s_st.io.tx_text(json, len, s_st.io.user_ctx);
  if (ok) {
    s_st.tx_packets++;
  }
  return ok;
}

static bool standalone_send_bin(const uint8_t *buf, size_t len) {
  if (!s_st.running || buf == NULL || len == 0 || s_st.io.tx_bin == NULL) {
    return false;
  }
  if (s_st.io.is_online != NULL && !s_st.io.is_online(s_st.io.user_ctx)) {
    return false;
  }
  bool ok = s_st.io.tx_bin(buf, len, s_st.io.user_ctx);
  if (ok) {
    s_st.tx_packets++;
  }
  return ok;
}

static void standalone_send_register(void) {
  const esp_app_desc_t *app_desc = esp_app_get_description();
  const char *ver = (app_desc != NULL) ? app_desc->version : "0.0.5";
  const char *conn_mode = s_st.io.is_direct_ap ? "local_ap" : "sta";

  char buf[320];
  int n = snprintf(
      buf, sizeof(buf),
      "{\"type\":\"register\",\"clientType\":\"esp32\",\"gw_id\":\"%s\","
      "\"mesh_id\":\"standalone\",\"mac\":\"%s\",\"sta_mac\":\"%s\","
      "\"standalone\":true,\"connection_mode\":\"%s\",\"firmware_ver\":\"%s\"}",
      s_st.gw_id, s_st.self_mac, s_st.self_mac, conn_mode, ver);
  if (n > 0 && (size_t)n < sizeof(buf)) {
    (void)standalone_send_text(buf, (size_t)n);
    ESP_LOGI(TAG, "Sent register (%s, mode=%s)", s_st.gw_id, conn_mode);
  }
}

static void standalone_send_time_sync_req(void) {
  static const char k_req[] =
      "{\"type\":\"sync_time\",\"clientType\":\"esp32\",\"action\":\"get_time\"}";
  (void)standalone_send_text(k_req, sizeof(k_req) - 1U);
}

static void standalone_send_gateway_status(void) {
  cJSON *root = cJSON_CreateObject();
  if (root == NULL) {
    return;
  }

  uint32_t free_heap = (uint32_t)esp_get_free_heap_size();
  uint32_t total_heap = (uint32_t)heap_caps_get_total_size(MALLOC_CAP_INTERNAL);
  if (total_heap < free_heap || total_heap == 0) {
    total_heap = free_heap + 65536U;
  }
  uint32_t used_heap = total_heap - free_heap;
  uint32_t ram_used_pct = (uint32_t)((used_heap * 100ULL) / total_heap);

  uint8_t bat_pct = (s_st.data != NULL)
                        ? s_st.data->objectInfo.batteryInfo.levelPercent
                        : 0;
  bool charging = (s_st.data != NULL)
                      ? s_st.data->objectInfo.batteryInfo.is_charging
                      : false;
  uint32_t uptime_s = (uint32_t)(esp_timer_get_time() / 1000000LL);

  cJSON_AddStringToObject(root, "type", "gateway_status");
  cJSON_AddStringToObject(root, "clientType", "esp32");
  cJSON_AddBoolToObject(root, "standalone", 1);
  cJSON_AddStringToObject(root, "gw_id", s_st.gw_id);
  cJSON_AddStringToObject(root, "mesh_id", "standalone");
  cJSON_AddStringToObject(root, "mac", s_st.self_mac);
  cJSON_AddStringToObject(root, "sta_mac", s_st.self_mac);

  const esp_app_desc_t *app_desc = esp_app_get_description();
  if (app_desc != NULL) {
    cJSON_AddStringToObject(root, "firmware_ver", app_desc->version);
  }

  cJSON_AddNumberToObject(root, "cpu_load_percent", 0.0);
  cJSON_AddNumberToObject(root, "ram_used_kb", (double)(used_heap / 1024U));
  cJSON_AddNumberToObject(root, "ram_used_percent", (double)ram_used_pct);
  cJSON_AddNumberToObject(root, "battery_percent", (double)bat_pct);
  cJSON_AddStringToObject(root, "power_source",
                          charging ? "AC_or_USB" : "battery");
  cJSON_AddBoolToObject(root, "chip_temp_internal_supported", 0);
  cJSON_AddNullToObject(root, "chip_temp_c");
  cJSON_AddNumberToObject(root, "uptime_s", (double)uptime_s);

  char ip_buf[20] = "";
  char gw_buf[20] = "";
  if (s_st.io.is_direct_ap) {
    snprintf(ip_buf, sizeof(ip_buf), "192.168.4.1");
    snprintf(gw_buf, sizeof(gw_buf), "192.168.4.1");
    cJSON_AddStringToObject(root, "wifi_ssid",
                            s_st.io.ap_ssid ? s_st.io.ap_ssid : "MSEMS-NODE");
    cJSON_AddNumberToObject(root, "wifi_rssi", 0.0);
    cJSON_AddStringToObject(root, "connection_mode", "local_ap");
  } else {
    wifi_ap_record_t ap = {0};
    if (esp_wifi_sta_get_ap_info(&ap) == ESP_OK) {
      cJSON_AddStringToObject(root, "wifi_ssid", (const char *)ap.ssid);
      cJSON_AddNumberToObject(root, "wifi_rssi", (double)ap.rssi);
    } else {
      cJSON_AddStringToObject(root, "wifi_ssid", "");
      cJSON_AddNumberToObject(root, "wifi_rssi", 0.0);
    }
    esp_netif_t *sta_netif = esp_netif_get_handle_from_ifkey("WIFI_STA_DEF");
    if (sta_netif != NULL) {
      esp_netif_ip_info_t ipi;
      if (esp_netif_get_ip_info(sta_netif, &ipi) == ESP_OK) {
        snprintf(ip_buf, sizeof(ip_buf), IPSTR, IP2STR(&ipi.ip));
        snprintf(gw_buf, sizeof(gw_buf), IPSTR, IP2STR(&ipi.gw));
      }
    }
    cJSON_AddStringToObject(root, "connection_mode", "sta");
  }
  cJSON_AddStringToObject(root, "sta_ip", ip_buf);
  cJSON_AddStringToObject(root, "sta_gateway", gw_buf);

  cJSON_AddBoolToObject(root, "ws_connected", 1);
  cJSON_AddNumberToObject(root, "ws_reconnect_count",
                          (double)s_st.ws_reconnects);
  cJSON_AddBoolToObject(root, "time_synced", s_st.time_synced ? 1 : 0);

  sd_storage_status_t sd_st = {0};
  StorageManager_GetStatus(&sd_st);
  cJSON_AddBoolToObject(root, "sd_ready", sd_st.mounted ? 1 : 0);
  cJSON_AddStringToObject(root, "sd_state",
                          StorageManager_StateToStr(sd_st.state));
  cJSON_AddNumberToObject(root, "sd_total_mb", (double)sd_st.total_kb / 1024.0);
  cJSON_AddNumberToObject(root, "sd_free_mb", (double)sd_st.free_kb / 1024.0);
  cJSON_AddNumberToObject(root, "sd_used_pct", (double)sd_st.used_pct);
  cJSON_AddBoolToObject(root, "sd_replaying", 0);
  cJSON_AddNumberToObject(root, "sd_replayed_frames",
                          (double)sd_st.replayed_frames);
  cJSON_AddNumberToObject(root, "sd_boot_cnt", (double)sd_st.boot_cnt);
  cJSON_AddStringToObject(root, "sd_cur_dir", sd_st.cur_dir);
  cJSON_AddStringToObject(root, "sd_cur_file", sd_st.cur_file);
  cJSON_AddNumberToObject(root, "outage_count", (double)sd_st.outage_count);
  cJSON_AddNumberToObject(root, "rx_packet_count", (double)s_st.rx_packets);
  cJSON_AddNumberToObject(root, "tx_packet_count", (double)s_st.tx_packets);

  char *json_str = cJSON_PrintUnformatted(root);
  cJSON_Delete(root);
  if (json_str != NULL) {
    (void)standalone_send_text(json_str, strlen(json_str));
    free(json_str);
  }
}

void mesh_standalone_notify_freq_status(void) {
  if (!s_st.running) {
    return;
  }
  mesh_stress_wave_t w = mesh_highrate_get_stress_wave();
  const char *wave_str =
      (w == MESH_STRESS_WAVE_SINE)
          ? "sine"
          : (w == MESH_STRESS_WAVE_TRIANGLE ? "triangle" : "off");
  char resp[320];
  int resp_len = snprintf(
      resp, sizeof(resp),
      "{\"type\":\"node_freq_status\",\"mac\":\"%s\","
      "\"freq_hz\":%u,\"port_freqs\":[%u,%u,%u],"
      "\"port_read_freqs\":[%.2f,%.2f,%.2f],"
      "\"stress_test\":%s,\"wave\":\"%s\",\"port\":%u,\"nvs_saved\":%s}",
      s_st.self_mac, (unsigned)mesh_highrate_get_freq_hz(),
      (unsigned)mesh_highrate_get_port_freq_hz(1),
      (unsigned)mesh_highrate_get_port_freq_hz(2),
      (unsigned)mesh_highrate_get_port_freq_hz(3),
      (double)SensorManager_GetPortReadFreqHz(PORT_1),
      (double)SensorManager_GetPortReadFreqHz(PORT_2),
      (double)SensorManager_GetPortReadFreqHz(PORT_3),
      mesh_highrate_is_stress_test() ? "true" : "false", wave_str,
      (unsigned)mesh_highrate_get_sensor_port(),
      mesh_highrate_has_saved_nvs_config() ? "true" : "false");
  if (resp_len > 0 && (size_t)resp_len < sizeof(resp)) {
    (void)standalone_send_text(resp, (size_t)resp_len);
  }
}

static void standalone_handle_sync_time(cJSON *root) {
  time_t sec = 0;
  bool have_time = false;
  struct tm tm_info = {0};

  cJSON *j_ts = cJSON_GetObjectItem(root, "timestamp");
  if (!j_ts) j_ts = cJSON_GetObjectItem(root, "timestamp_ms");
  if (!j_ts) j_ts = cJSON_GetObjectItem(root, "time");
  if (!j_ts) j_ts = cJSON_GetObjectItem(root, "epoch");
  if (!j_ts) j_ts = cJSON_GetObjectItem(root, "timer");
  if (!j_ts) j_ts = cJSON_GetObjectItem(root, "datetime");

  if (!j_ts) {
    cJSON *nested = cJSON_GetObjectItem(root, "data");
    if (!nested) nested = cJSON_GetObjectItem(root, "payload");
    if (nested && cJSON_IsObject(nested)) {
      j_ts = cJSON_GetObjectItem(nested, "timestamp");
      if (!j_ts) j_ts = cJSON_GetObjectItem(nested, "timestamp_ms");
      if (!j_ts) j_ts = cJSON_GetObjectItem(nested, "time");
      if (!j_ts) j_ts = cJSON_GetObjectItem(nested, "epoch");
      if (!j_ts) j_ts = cJSON_GetObjectItem(nested, "datetime");
    }
  }

  if (cJSON_IsNumber(j_ts)) {
    double val = j_ts->valuedouble;
    sec = (val > 1e11) ? (time_t)(val / 1000.0) : (time_t)val;
    if (sec > 1577836800) {
      have_time = true;
    }
  } else if (cJSON_IsString(j_ts) && j_ts->valuestring) {
    const char *str = j_ts->valuestring;
    int y = 0, mo = 0, d = 0, h = 0, mi = 0, s = 0;
    if (sscanf(str, "%d-%d-%d%*c%d:%d:%d", &y, &mo, &d, &h, &mi, &s) == 6 ||
        sscanf(str, "%d/%d/%d%*c%d:%d:%d", &d, &mo, &y, &h, &mi, &s) == 6) {
      if (y >= 2020 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        TimeManager_SetDateTime(y, mo, d, h, mi, s, 0);
        s_st.time_synced = true;
        ESP_LOGI(TAG, "Standalone RTC synced (str): %04d-%02d-%02d %02d:%02d:%02d",
                 y, mo, d, h, mi, s);
        return;
      }
    } else {
      double val = atof(str);
      sec = (val > 1e11) ? (time_t)(val / 1000.0) : (time_t)val;
      if (sec > 1577836800) {
        have_time = true;
      }
    }
  }

  cJSON *j_year = cJSON_GetObjectItem(root, "year");
  cJSON *j_month = cJSON_GetObjectItem(root, "month");
  cJSON *j_day = cJSON_GetObjectItem(root, "day");
  cJSON *j_hour = cJSON_GetObjectItem(root, "hour");
  cJSON *j_min = cJSON_GetObjectItem(root, "min");
  if (!j_min) j_min = cJSON_GetObjectItem(root, "minute");
  cJSON *j_sec = cJSON_GetObjectItem(root, "sec");
  if (!j_sec) j_sec = cJSON_GetObjectItem(root, "second");

  if (cJSON_IsNumber(j_year) && cJSON_IsNumber(j_month) &&
      cJSON_IsNumber(j_day) && j_year->valueint >= 2020) {
    int y = j_year->valueint;
    int mo = j_month->valueint;
    int d = j_day->valueint;
    int h = cJSON_IsNumber(j_hour) ? j_hour->valueint : 0;
    int mi = cJSON_IsNumber(j_min) ? j_min->valueint : 0;
    int s = cJSON_IsNumber(j_sec) ? j_sec->valueint : 0;
    TimeManager_SetDateTime(y, mo, d, h, mi, s,
                            have_time ? (uint32_t)sec : 0U);
    s_st.time_synced = true;
    ESP_LOGI(TAG, "Standalone RTC synced: %04d-%02d-%02d %02d:%02d:%02d",
             y, mo, d, h, mi, s);
    return;
  }

  if (have_time) {
    TimeManager_SetEpochTime((uint32_t)sec);
    localtime_r(&sec, &tm_info);
    s_st.time_synced = true;
    ESP_LOGI(TAG, "Standalone RTC synced (epoch %" PRIu32 "): %04d-%02d-%02d %02d:%02d:%02d",
             (uint32_t)sec, tm_info.tm_year + 1900, tm_info.tm_mon + 1,
             tm_info.tm_mday, tm_info.tm_hour, tm_info.tm_min, tm_info.tm_sec);
  }
}

static void standalone_handle_set_mode(cJSON *root) {
  cJSON *target_item = cJSON_GetObjectItem(root, "target");
  if (!target_item) target_item = cJSON_GetObjectItem(root, "targetMac");
  if (!target_item) target_item = cJSON_GetObjectItem(root, "mac");
  const char *target = (target_item && cJSON_IsString(target_item))
                           ? target_item->valuestring
                           : "all";
  if (!standalone_target_matches(target)) {
    return;
  }

  cJSON *action_item = cJSON_GetObjectItem(root, "action");
  bool is_get_only = (action_item && cJSON_IsString(action_item) &&
                      strcasecmp(action_item->valuestring, "get") == 0);
  if (!is_get_only) {
    uint16_t freq_hz = mesh_highrate_get_freq_hz();
    mesh_stress_wave_t wave = mesh_highrate_get_stress_wave();
    mesh_highrate_encoding_t enc = mesh_highrate_get_encoding();
    bool valid_freq = true;

    cJSON *freq_item = cJSON_GetObjectItem(root, "freq_hz");
    if (!freq_item) freq_item = cJSON_GetObjectItem(root, "rate_hz");
    if (freq_item && cJSON_IsNumber(freq_item)) {
      if (freq_item->valueint < 0 || freq_item->valueint > MESH_SEND_FREQ_MAX_HZ) {
        valid_freq = false;
      } else {
        freq_hz = (uint16_t)freq_item->valueint;
      }
    }

    cJSON *stress_item = cJSON_GetObjectItem(root, "stress_test");
    if (stress_item && cJSON_IsBool(stress_item)) {
      if (cJSON_IsTrue(stress_item)) {
        if (wave == MESH_STRESS_WAVE_OFF) wave = MESH_STRESS_WAVE_TRIANGLE;
      } else {
        wave = MESH_STRESS_WAVE_OFF;
      }
    }

    cJSON *wave_item = cJSON_GetObjectItem(root, "wave");
    if (wave_item && cJSON_IsString(wave_item)) {
      if (strcasecmp(wave_item->valuestring, "sine") == 0 ||
          strcasecmp(wave_item->valuestring, "sin") == 0) {
        wave = MESH_STRESS_WAVE_SINE;
      } else if (strcasecmp(wave_item->valuestring, "triangle") == 0 ||
                 strcasecmp(wave_item->valuestring, "tri") == 0) {
        wave = MESH_STRESS_WAVE_TRIANGLE;
      } else if (strcasecmp(wave_item->valuestring, "off") == 0 ||
                 strcasecmp(wave_item->valuestring, "none") == 0) {
        wave = MESH_STRESS_WAVE_OFF;
      }
    }

    cJSON *enc_item = cJSON_GetObjectItem(root, "encoding");
    if (enc_item && cJSON_IsString(enc_item)) {
      if (strcasecmp(enc_item->valuestring, "binary") == 0 ||
          strcasecmp(enc_item->valuestring, "bin") == 0) {
        enc = MESH_HIGHRATE_ENC_BINARY;
      } else if (strcasecmp(enc_item->valuestring, "json") == 0) {
        enc = MESH_HIGHRATE_ENC_JSON;
      } else if (strcasecmp(enc_item->valuestring, "base64") == 0 ||
                 strcasecmp(enc_item->valuestring, "b64") == 0) {
        enc = MESH_HIGHRATE_ENC_BASE64;
      }
    }

    cJSON *port_item = cJSON_GetObjectItem(root, "port");
    int req_port = (port_item && cJSON_IsNumber(port_item) &&
                    port_item->valueint >= 0 && port_item->valueint <= 3)
                       ? port_item->valueint
                       : -1;

    cJSON *read_freq_item = cJSON_GetObjectItem(root, "read_freq_hz");
    if (read_freq_item && cJSON_IsNumber(read_freq_item)) {
      float rf = (float)read_freq_item->valuedouble;
      if (req_port >= 1 && req_port <= 3) {
        SensorManager_SetPortReadFreqHz((PortId_t)(req_port - 1), rf);
      } else {
        for (int pi = 0; pi < NUM_PORTS; pi++) {
          SensorManager_SetPortReadFreqHz((PortId_t)pi, rf);
        }
      }
    }

    bool has_send_cfg = (freq_item != NULL) || (stress_item != NULL) ||
                        (wave_item != NULL) || (enc_item != NULL);

    cJSON *port_freqs_item = cJSON_GetObjectItem(root, "port_freqs");
    if (port_freqs_item && cJSON_IsArray(port_freqs_item) &&
        cJSON_GetArraySize(port_freqs_item) >= 3) {
      uint16_t pf[3] = {
          mesh_highrate_get_port_freq_hz(1),
          mesh_highrate_get_port_freq_hz(2),
          mesh_highrate_get_port_freq_hz(3),
      };
      bool all_ok = true;
      for (int pi = 0; pi < 3; pi++) {
        cJSON *el = cJSON_GetArrayItem(port_freqs_item, pi);
        if (el && cJSON_IsNumber(el)) {
          if (el->valueint < 0 || el->valueint > MESH_SEND_FREQ_MAX_HZ) {
            all_ok = false;
            break;
          }
          pf[pi] = (uint16_t)el->valueint;
        }
      }
      if (all_ok) {
        mesh_highrate_set_sensor_port(0);
        (void)mesh_highrate_set_all_port_freqs(pf);
        TickType_t t_now = xTaskGetTickCount();
        for (int pi = 0; pi < NUM_PORTS; pi++) {
          s_st.next_port_send_tick[pi] = t_now;
        }
      }
    } else if (req_port >= 1 && req_port <= 3 && freq_item &&
               cJSON_IsNumber(freq_item) && valid_freq &&
               wave == MESH_STRESS_WAVE_OFF) {
      mesh_highrate_set_sensor_port(0);
      (void)mesh_highrate_set_port_freq_hz((uint8_t)req_port, freq_hz);
      s_st.next_port_send_tick[req_port - 1] = xTaskGetTickCount();
    } else if (has_send_cfg) {
      if (req_port >= 0 && req_port <= 3) {
        mesh_highrate_set_sensor_port((uint8_t)req_port);
      }
      if (valid_freq) {
        (void)mesh_highrate_configure_wave(freq_hz, wave, enc);
        TickType_t t_now = xTaskGetTickCount();
        for (int pi = 0; pi < NUM_PORTS; pi++) {
          s_st.next_port_send_tick[pi] = t_now;
        }
      }
    }
  }

  mesh_standalone_notify_freq_status();
}

static void standalone_handle_power_cmd(cJSON *root) {
  cJSON *target_item = cJSON_GetObjectItem(root, "targetMac");
  if (!target_item) target_item = cJSON_GetObjectItem(root, "target");
  if (!target_item) target_item = cJSON_GetObjectItem(root, "mac");
  const char *target = (target_item && cJSON_IsString(target_item))
                           ? target_item->valuestring
                           : "all";
  if (!standalone_target_matches(target)) {
    return;
  }

  cJSON *cmd_item = cJSON_GetObjectItem(root, "command");
  const char *cmd = (cmd_item && cJSON_IsString(cmd_item)) ? cmd_item->valuestring : "";
  cJSON *data_obj = cJSON_GetObjectItem(root, "data");
  if (strcmp(cmd, "set_power_rails") == 0 && data_obj && cJSON_IsObject(data_obj)) {
    cJSON *r5 = cJSON_GetObjectItem(data_obj, "rail_5v");
    cJSON *r3 = cJSON_GetObjectItem(data_obj, "rail_3v3");
    if (r5 && (cJSON_IsBool(r5) || cJSON_IsNumber(r5))) {
      (void)PowerManager_SetState(POWER_CHANNEL_5V,
                                  cJSON_IsBool(r5) ? cJSON_IsTrue(r5) : (r5->valueint != 0));
    }
    if (r3 && (cJSON_IsBool(r3) || cJSON_IsNumber(r3))) {
      (void)PowerManager_SetState(POWER_CHANNEL_3V3,
                                  cJSON_IsBool(r3) ? cJSON_IsTrue(r3) : (r3->valueint != 0));
    }
  } else if (strcmp(cmd, "set_pps_mode") == 0 && data_obj && cJSON_IsObject(data_obj)) {
    cJSON *pps_item = cJSON_GetObjectItem(data_obj, "pps_enable");
    if (!pps_item) pps_item = cJSON_GetObjectItem(data_obj, "enabled");
    if (pps_item && (cJSON_IsBool(pps_item) || cJSON_IsNumber(pps_item))) {
      bool en = cJSON_IsBool(pps_item) ? cJSON_IsTrue(pps_item) : (pps_item->valueint != 0);
      (void)TimeManager_SetPpsEnabled(en);
    }
  }

  bool state_5v = PowerManager_GetState(POWER_CHANNEL_5V);
  bool state_3v3 = PowerManager_GetState(POWER_CHANNEL_3V3);
  uint8_t bat_pct = (s_st.data != NULL) ? s_st.data->objectInfo.batteryInfo.levelPercent : 0;
  bool charging = (s_st.data != NULL) ? s_st.data->objectInfo.batteryInfo.is_charging : false;
  time_calib_info_t pps_info;
  TimeManager_GetCalibInfo(&pps_info);

  char resp[384];
  int n = snprintf(
      resp, sizeof(resp),
      "{\"type\":\"node_power_status\",\"mac\":\"%s\","
      "\"rails\":{\"rail_5v\":%s,\"rail_3v3\":%s},"
      "\"battery\":{\"percent\":%u,\"is_charging\":%s},"
      "\"pps\":{\"enabled\":%s,\"active\":%s,\"state\":%d,"
      "\"gpio\":%d,\"drift_ppm\":%.2f,\"pulses\":%" PRIu32 "}}",
      s_st.self_mac, state_5v ? "true" : "false", state_3v3 ? "true" : "false",
      (unsigned)bat_pct, charging ? "true" : "false",
      TimeManager_IsPpsEnabled() ? "true" : "false",
      TimeManager_IsPpsActive() ? "true" : "false", (int)pps_info.state,
      pps_info.pps_gpio, pps_info.drift_ppm, pps_info.pulse_count);
  if (n > 0 && (size_t)n < sizeof(resp)) {
    (void)standalone_send_text(resp, (size_t)n);
  }
}

static void standalone_handle_actuator_cmd(cJSON *root) {
  cJSON *target_item = cJSON_GetObjectItem(root, "targetMac");
  if (!target_item) target_item = cJSON_GetObjectItem(root, "target");
  if (!target_item) target_item = cJSON_GetObjectItem(root, "mac");
  const char *target = (target_item && cJSON_IsString(target_item))
                           ? target_item->valuestring
                           : "all";
  if (!standalone_target_matches(target)) {
    return;
  }

  (void)ActuatorManager_Init();
  cJSON *action_item = cJSON_GetObjectItem(root, "action");
  const char *action = (action_item && cJSON_IsString(action_item))
                           ? action_item->valuestring
                           : "";
  if (strcasecmp(action, "EMERGENCY_ALL_OFF") == 0) {
    for (int ch = 1; ch <= 3; ch++) {
      int gpio = actuator_ch_to_gpio(ch);
      if (gpio >= 0) (void)ActuatorManager_SetLevel(gpio, false);
    }
  } else if (strcasecmp(action, "SET_STATE") == 0 ||
             strcasecmp(action, "PULSE") == 0) {
    cJSON *ch_item = cJSON_GetObjectItem(root, "channel");
    cJSON *st_item = cJSON_GetObjectItem(root, "state");
    int ch = (ch_item && cJSON_IsNumber(ch_item)) ? ch_item->valueint : 0;
    bool en = (st_item && (cJSON_IsBool(st_item) || cJSON_IsNumber(st_item)))
                  ? (cJSON_IsBool(st_item) ? cJSON_IsTrue(st_item) : (st_item->valueint != 0))
                  : false;
    int gpio = actuator_ch_to_gpio(ch);
    if (gpio >= 0) (void)ActuatorManager_SetLevel(gpio, en);
  }

  bool s1 = false, s2 = false, s3 = false;
  int g1 = actuator_ch_to_gpio(1);
  int g2 = actuator_ch_to_gpio(2);
  int g3 = actuator_ch_to_gpio(3);
  if (g1 >= 0) (void)ActuatorManager_GetLevel(g1, &s1);
  if (g2 >= 0) (void)ActuatorManager_GetLevel(g2, &s2);
  if (g3 >= 0) (void)ActuatorManager_GetLevel(g3, &s3);

  char resp[320];
  int n = snprintf(
      resp, sizeof(resp),
      "{\"type\":\"node_actuator_status\",\"mac\":\"%s\","
      "\"actuators\":["
      "{\"channel\":1,\"state\":%s,\"mode\":\"manual\"},"
      "{\"channel\":2,\"state\":%s,\"mode\":\"manual\"},"
      "{\"channel\":3,\"state\":%s,\"mode\":\"manual\"}]}",
      s_st.self_mac, s1 ? "true" : "false", s2 ? "true" : "false",
      s3 ? "true" : "false");
  if (n > 0 && (size_t)n < sizeof(resp)) {
    (void)standalone_send_text(resp, (size_t)n);
  }
}

static void standalone_handle_sd_cmd(cJSON *root) {
  static char s_sd_work[1024];
  static char s_sd_resp[1400];

  cJSON *scope_item = cJSON_GetObjectItem(root, "scope");
  const char *scope = (scope_item && cJSON_IsString(scope_item))
                          ? scope_item->valuestring
                          : "node";
  cJSON *target_item = cJSON_GetObjectItem(root, "targetMac");
  if (!target_item) target_item = cJSON_GetObjectItem(root, "mac");
  if (!target_item) target_item = cJSON_GetObjectItem(root, "gw_id");
  const char *target = (target_item && cJSON_IsString(target_item))
                           ? target_item->valuestring
                           : "all";
  if (!standalone_target_matches(target)) {
    return;
  }

  cJSON *act_item = cJSON_GetObjectItem(root, "action");
  cJSON *req_item = cJSON_GetObjectItem(root, "req_id");
  const char *action = (act_item && cJSON_IsString(act_item))
                           ? act_item->valuestring
                           : "status";
  const char *req_id = (req_item && cJSON_IsString(req_item))
                           ? req_item->valuestring
                           : "";

  if (strcmp(action, "download") == 0) {
    cJSON *path_item = cJSON_GetObjectItem(root, "path");
    cJSON *off_item = cJSON_GetObjectItem(root, "offset");
    cJSON *sz_item = cJSON_GetObjectItem(root, "chunk_size");
    const char *rel_path = (path_item && cJSON_IsString(path_item))
                               ? path_item->valuestring
                               : "";
    uint32_t offset = (off_item && cJSON_IsNumber(off_item) &&
                       off_item->valuedouble >= 0)
                          ? (uint32_t)off_item->valuedouble
                          : 0U;
    uint16_t chunk_sz = (sz_item && cJSON_IsNumber(sz_item) &&
                         sz_item->valueint > 0)
                            ? (uint16_t)sz_item->valueint
                            : 600U;
    if (chunk_sz > 600U) chunk_sz = 600U;

    uint32_t fsize = 0;
    uint16_t raw_rd = 0;
    bool eof = true;
    esp_err_t rd_err = StorageManager_ReadChunkB64(
        rel_path, offset, chunk_sz, s_sd_work, sizeof(s_sd_work), &fsize,
        &raw_rd, &eof);
    int n = snprintf(
        s_sd_resp, sizeof(s_sd_resp),
        "{\"type\":\"sd_chunk\",\"scope\":\"%s\",\"gw_id\":\"%s\",\"mac\":\"%s\","
        "\"req_id\":\"%s\",\"ok\":%s,\"path\":\"%s\",\"offset\":%" PRIu32
        ",\"size\":%" PRIu32 ",\"len\":%u,\"eof\":%s,\"b64\":\"%s\"}",
        scope, s_st.gw_id, s_st.self_mac, req_id,
        (rd_err == ESP_OK) ? "true" : "false", rel_path, offset, fsize,
        (unsigned)raw_rd, eof ? "true" : "false",
        (rd_err == ESP_OK) ? s_sd_work : "");
    if (n > 0 && (size_t)n < sizeof(s_sd_resp)) {
      (void)standalone_send_text(s_sd_resp, (size_t)n);
    }
  } else if (strcmp(action, "list") == 0) {
    cJSON *page_item = cJSON_GetObjectItem(root, "page");
    int page = (page_item && cJSON_IsNumber(page_item)) ? page_item->valueint : 0;
    bool has_more = false;
    int total = 0;
    esp_err_t lerr = StorageManager_ListFilesJson(
        s_sd_work, sizeof(s_sd_work), page, 8, &has_more, &total);
    sd_storage_status_t st;
    StorageManager_GetStatus(&st);
    int n = snprintf(
        s_sd_resp, sizeof(s_sd_resp),
        "{\"type\":\"sd_resp\",\"scope\":\"%s\",\"gw_id\":\"%s\",\"mac\":\"%s\","
        "\"req_id\":\"%s\",\"action\":\"list\",\"ok\":%s,\"state\":\"%s\","
        "\"mounted\":%s,\"total_kb\":%" PRIu32 ",\"free_kb\":%" PRIu32
        ",\"used_pct\":%u,\"page\":%d,\"has_more\":%s,\"total\":%d,\"files\":%s}",
        scope, s_st.gw_id, s_st.self_mac, req_id,
        (lerr == ESP_OK) ? "true" : "false", StorageManager_StateToStr(st.state),
        st.mounted ? "true" : "false", st.total_kb, st.free_kb,
        (unsigned)st.used_pct, page, has_more ? "true" : "false", total,
        (lerr == ESP_OK) ? s_sd_work : "[]");
    if (n > 0 && (size_t)n < sizeof(s_sd_resp)) {
      (void)standalone_send_text(s_sd_resp, (size_t)n);
    }
  } else {
    esp_err_t op_err = ESP_OK;
    uint32_t deleted = 0;
    if (strcmp(action, "eject") == 0) {
      op_err = StorageManager_SafeEject();
    } else if (strcmp(action, "mount") == 0) {
      op_err = StorageManager_Remount();
    } else if (strcmp(action, "reset") == 0) {
      op_err = StorageManager_ResetCard(&deleted);
    }
    sd_storage_status_t st;
    StorageManager_GetStatus(&st);
    int n = snprintf(
        s_sd_resp, sizeof(s_sd_resp),
        "{\"type\":\"sd_resp\",\"scope\":\"%s\",\"gw_id\":\"%s\",\"mac\":\"%s\","
        "\"req_id\":\"%s\",\"action\":\"%s\",\"ok\":%s,\"state\":\"%s\","
        "\"mounted\":%s,\"total_kb\":%" PRIu32 ",\"free_kb\":%" PRIu32
        ",\"used_pct\":%u,\"boot_cnt\":%" PRIu32 ",\"outage_count\":%" PRIu32
        ",\"replayed_frames\":%" PRIu32 ",\"ram_drops\":%" PRIu32
        ",\"cur_dir\":\"%s\",\"cur_file\":\"%s\",\"deleted\":%" PRIu32 "}",
        scope, s_st.gw_id, s_st.self_mac, req_id, action,
        (op_err == ESP_OK) ? "true" : "false",
        StorageManager_StateToStr(st.state), st.mounted ? "true" : "false",
        st.total_kb, st.free_kb, (unsigned)st.used_pct, st.boot_cnt,
        st.outage_count, st.replayed_frames, st.ram_overflow_drops, st.cur_dir,
        st.cur_file, deleted);
    if (n > 0 && (size_t)n < sizeof(s_sd_resp)) {
      (void)standalone_send_text(s_sd_resp, (size_t)n);
    }
  }
}

static void standalone_handle_schema_query(cJSON *root) {
  cJSON *st_item = cJSON_GetObjectItem(root, "sensor_type");
  int req_type = (st_item && cJSON_IsNumber(st_item)) ? st_item->valueint : -1;
  char resp[512];
  if (req_type >= 0) {
    int n = sensor_registry_build_schema_json((SensorType_t)req_type, resp,
                                              sizeof(resp));
    if (n > 0 && (size_t)n < sizeof(resp)) {
      (void)standalone_send_text(resp, (size_t)n);
    }
  } else {
    size_t count = sensor_registry_get_count();
    for (size_t i = 0; i < count; i++) {
      sensor_descriptor_t desc;
      if (!sensor_registry_get_descriptor_at(i, &desc)) continue;
      int n = sensor_registry_build_schema_json(desc.type, resp, sizeof(resp));
      if (n > 0 && (size_t)n < sizeof(resp)) {
        (void)standalone_send_text(resp, (size_t)n);
      }
    }
  }
}

void mesh_standalone_handle_rx(const char *json_str, size_t len) {
  if (!s_st.running || json_str == NULL || len == 0) {
    return;
  }
  s_st.rx_packets++;

  cJSON *root = cJSON_ParseWithLength(json_str, len);
  if (root == NULL) {
    return;
  }

  cJSON *type_item = cJSON_GetObjectItem(root, "type");
  if (type_item != NULL && cJSON_IsString(type_item) && type_item->valuestring) {
    const char *t = type_item->valuestring;
    if (strcmp(t, "sync_time") == 0 || strcmp(t, "time_sync") == 0 ||
        strcmp(t, "time") == 0 || strcmp(t, "timer") == 0 ||
        strcmp(t, "set_time") == 0 || strcmp(t, "time_response") == 0) {
      standalone_handle_sync_time(root);
    } else if (strcmp(t, "set_mode") == 0) {
      standalone_handle_set_mode(root);
    } else if (strcmp(t, "node_power_cmd") == 0) {
      standalone_handle_power_cmd(root);
    } else if (strcmp(t, "node_actuator_cmd") == 0) {
      standalone_handle_actuator_cmd(root);
    } else if (strcmp(t, "sd_cmd") == 0) {
      standalone_handle_sd_cmd(root);
    } else if (strcmp(t, "sensor_schema_query") == 0) {
      standalone_handle_schema_query(root);
    }
  }

  cJSON_Delete(root);
}

static void standalone_drain_highrate(void) {
  static mesh_highrate_batch_t s_batch;
  static uint8_t s_frame[MESH_TELEMETRY_FRAME_SIZE];
  static uint8_t s_bundle[STANDALONE_BIN_BUNDLE_MAX];

  if (MeshManager_IsTelemetryPaused() || !mesh_highrate_is_stream_active()) {
    return;
  }
  mesh_highrate_check_health();

  size_t bundle_len = 0;
  int coalesced = 0;
  int total_sent = 0;

  while (total_sent < 12 && mesh_highrate_pop_batch(&s_batch)) {
    bool is_binary = false;
    int flen = mesh_highrate_encode_batch(s_frame, sizeof(s_frame), &s_batch,
                                          &is_binary);
    if (flen <= 0) {
      continue;
    }

    if (is_binary) {
      if (bundle_len > 0 &&
          (bundle_len + (size_t)flen > sizeof(s_bundle) || coalesced >= 4)) {
        if (!standalone_send_bin(s_bundle, bundle_len)) {
          return;
        }
        bundle_len = 0;
        coalesced = 0;
      }
      if ((size_t)flen <= sizeof(s_bundle)) {
        memcpy(s_bundle + bundle_len, s_frame, (size_t)flen);
        bundle_len += (size_t)flen;
        coalesced++;
      }
    } else {
      if (bundle_len > 0) {
        (void)standalone_send_bin(s_bundle, bundle_len);
        bundle_len = 0;
        coalesced = 0;
      }
      (void)standalone_send_text((const char *)s_frame, (size_t)flen);
    }
    total_sent++;
  }

  if (bundle_len > 0) {
    (void)standalone_send_bin(s_bundle, bundle_len);
  }
}

static void standalone_send_node_status_if_due(TickType_t now) {
  if (MeshManager_IsTelemetryPaused() || mesh_highrate_is_stress_test() ||
      s_st.data == NULL) {
    return;
  }

  bool rail_5v = PowerManager_GetState(POWER_CHANNEL_5V);
  bool rail_3v3 = PowerManager_GetState(POWER_CHANNEL_3V3);
  bool act1 = false, act2 = false, act3 = false;
  int g1 = actuator_ch_to_gpio(1);
  int g2 = actuator_ch_to_gpio(2);
  int g3 = actuator_ch_to_gpio(3);
  if (g1 >= 0) (void)ActuatorManager_GetLevel(g1, &act1);
  if (g2 >= 0) (void)ActuatorManager_GetLevel(g2, &act2);
  if (g3 >= 0) (void)ActuatorManager_GetLevel(g3, &act3);

  mesh_telemetry_port_entry_t st_entries[NUM_PORTS];
  size_t st_count = 0;
  uint8_t io_mask = 0;
  if (MeshManager_GetTelemetryEntries(st_entries, NUM_PORTS, &st_count)) {
    for (size_t i = 0; i < st_count; i++) {
      if (st_entries[i].valid && st_entries[i].port < 3) {
        io_mask |= (uint8_t)(1U << st_entries[i].port);
      }
    }
  }
  if (act1) io_mask |= (1U << 3);
  if (act2) io_mask |= (1U << 4);
  if (act3) io_mask |= (1U << 5);

  uint32_t err_hash = 0;
  for (size_t i = 0; i < DATA_MANAGER_ERROR_CAPACITY; i++) {
    if (s_st.data->error_code[i] != MRS_OK) {
      err_hash = (err_hash * 33U) ^ (uint32_t)s_st.data->error_code[i];
    }
  }
  uint32_t sig =
      (((uint32_t)s_st.data->objectInfo.batteryInfo.levelPercent) |
       ((uint32_t)(s_st.data->objectInfo.batteryInfo.is_charging ? 1U : 0U) << 8) |
       ((uint32_t)(rail_5v ? 1U : 0U) << 9) |
       ((uint32_t)(rail_3v3 ? 1U : 0U) << 10) |
       ((uint32_t)io_mask << 19)) ^
      (err_hash << 1);

  bool event_changed = s_st.has_status_sig && (sig != s_st.last_status_sig);
  bool status_due = !s_st.has_status_sig ||
                    ((int32_t)(now - s_st.next_node_status_tick) >= 0);

  if (event_changed || status_due) {
    int8_t rssi = 0;
    if (!s_st.io.is_direct_ap) {
      wifi_ap_record_t ap = {0};
      if (esp_wifi_sta_get_ap_info(&ap) == ESP_OK) {
        rssi = ap.rssi;
      }
    }
    uint32_t uptime_s = (uint32_t)(esp_timer_get_time() / 1000000LL);
    uint32_t free_heap_kb = (uint32_t)(esp_get_free_heap_size() / 1024U);
    uint8_t frame[96];
    uint32_t seq = s_st.node_status_seq + 1U;
    int flen = mesh_telemetry_build_node_status_v5(
        frame, sizeof(frame), s_st.data, rail_5v, rail_3v3, event_changed,
        rssi, io_mask, seq, uptime_s, free_heap_kb);
    if (flen > 0 && standalone_send_bin(frame, (size_t)flen)) {
      s_st.node_status_seq = seq;
      s_st.last_status_sig = sig;
      s_st.has_status_sig = true;
      s_st.next_node_status_tick = now + pdMS_TO_TICKS(STANDALONE_NODE_STATUS_MS);
    }
  }

  /* Proactive SD state sync upstream */
  sd_storage_status_t sd_st;
  StorageManager_GetStatus(&sd_st);
  int64_t now_us = esp_timer_get_time();
  bool sd_due = (!s_st.has_sd_state) ||
                ((uint8_t)sd_st.state != s_st.last_sd_state) ||
                (sd_st.mounted &&
                 (now_us - s_st.last_sd_sync_us) >= (300LL * 1000000LL));
  if (sd_due) {
    char sd_sync[512];
    int sn = snprintf(
        sd_sync, sizeof(sd_sync),
        "{\"type\":\"sd_resp\",\"scope\":\"node\",\"gw_id\":\"%s\",\"mac\":\"%s\","
        "\"req_id\":\"\",\"action\":\"sync\",\"ok\":true,\"state\":\"%s\","
        "\"mounted\":%s,\"total_kb\":%" PRIu32 ",\"free_kb\":%" PRIu32
        ",\"used_pct\":%u,\"boot_cnt\":%" PRIu32 ",\"outage_count\":%" PRIu32
        ",\"replayed_frames\":%" PRIu32 ",\"ram_drops\":%" PRIu32
        ",\"cur_dir\":\"%s\",\"cur_file\":\"%s\"}",
        s_st.gw_id, s_st.self_mac, StorageManager_StateToStr(sd_st.state),
        sd_st.mounted ? "true" : "false", sd_st.total_kb, sd_st.free_kb,
        (unsigned)sd_st.used_pct, sd_st.boot_cnt, sd_st.outage_count,
        sd_st.replayed_frames, sd_st.ram_overflow_drops, sd_st.cur_dir,
        sd_st.cur_file);
    if (sn > 0 && (size_t)sn < sizeof(sd_sync) &&
        standalone_send_text(sd_sync, (size_t)sn)) {
      s_st.last_sd_sync_us = now_us;
      s_st.last_sd_state = (uint8_t)sd_st.state;
      s_st.has_sd_state = true;
    }
  }
}

static void standalone_send_direct_sensors_if_due(TickType_t now) {
  if (MeshManager_IsTelemetryPaused() || mesh_highrate_is_stress_test()) {
    return;
  }

  mesh_telemetry_port_entry_t entries[NUM_PORTS];
  size_t entry_count = 0;
  uint8_t frame[128];
  bool cached_updated = false;

  if (MeshManager_GetTelemetryEntries(entries, NUM_PORTS, &entry_count)) {
    for (size_t i = 0; i < entry_count; i++) {
      if (!entries[i].valid || entries[i].field_count == 0U) {
        continue;
      }
      uint8_t port_wire = (uint8_t)(entries[i].port + 1U);
      uint8_t port_idx = (entries[i].port < NUM_PORTS) ? (uint8_t)entries[i].port : 0U;
      mesh_highrate_update_cached_sensor_type(port_wire, (uint8_t)entries[i].type);
      mesh_highrate_update_cached_sensor(port_wire, entries[i].values[0], true);
      cached_updated = true;

      uint16_t p_freq = mesh_highrate_get_port_freq_hz(port_wire);
      if (p_freq < 1U || p_freq > MESH_BATCH_THRESHOLD_HZ) {
        continue;
      }
      if ((int32_t)(now - s_st.next_port_send_tick[port_idx]) < 0) {
        continue;
      }

      uint32_t p_seq = s_st.port_seq[port_idx] + 1U;
      int flen = mesh_telemetry_build_sensor_v4_float(
          frame, sizeof(frame), port_wire, (uint8_t)entries[i].type,
          entries[i].field_count, entries[i].values, p_freq, p_seq);
      if (flen > 0 && standalone_send_bin(frame, (size_t)flen)) {
        s_st.port_seq[port_idx] = p_seq;
        uint32_t interval_ms = 1000U / (uint32_t)p_freq;
        s_st.next_port_send_tick[port_idx] = now + pdMS_TO_TICKS(interval_ms);
      }
    }
  }
  if (!cached_updated) {
    mesh_highrate_update_cached_sensor(0, 0.0f, false);
  }
}

static void standalone_task(void *arg) {
  (void)arg;
  ESP_LOGI(TAG, "Standalone telemetry task started (gw_id=%s, mode=%s)",
           s_st.gw_id, s_st.io.is_direct_ap ? "Direct AP" : "Wi-Fi STA");

  while (!s_st.stop_req) {
    bool online = (s_st.io.is_online != NULL) &&
                  s_st.io.is_online(s_st.io.user_ctx);
    TickType_t now = xTaskGetTickCount();

    if (online && !s_st.last_link_online) {
      if (s_st.connected_once) {
        s_st.ws_reconnects++;
      }
      s_st.connected_once = true;
      s_st.has_status_sig = false;
      s_st.has_sd_state = false;
      standalone_send_register();
      standalone_send_time_sync_req();
      s_st.last_time_sync_req_tick = now;
      standalone_send_gateway_status();
      s_st.next_gw_status_tick = now + pdMS_TO_TICKS(STANDALONE_GW_STATUS_MS);
      mesh_standalone_notify_freq_status();
      for (int p = 0; p < NUM_PORTS; p++) {
        s_st.next_port_send_tick[p] = now;
      }
      s_st.next_node_status_tick = now;
    } else if (!online && s_st.last_link_online) {
      mesh_highrate_clear_queue();
    }
    s_st.last_link_online = online;

    if (online) {
      standalone_drain_highrate();
      standalone_send_node_status_if_due(now);
      standalone_send_direct_sensors_if_due(now);

      if ((int32_t)(now - s_st.next_gw_status_tick) >= 0) {
        standalone_send_gateway_status();
        s_st.next_gw_status_tick = now + pdMS_TO_TICKS(STANDALONE_GW_STATUS_MS);
      }
      if (!s_st.time_synced &&
          (now - s_st.last_time_sync_req_tick) >=
              pdMS_TO_TICKS(STANDALONE_TIME_SYNC_RETRY_MS)) {
        standalone_send_time_sync_req();
        s_st.last_time_sync_req_tick = now;
      }
    } else {
      mesh_highrate_clear_queue();
    }

    (void)xEventGroupWaitBits(
        s_st.events,
        STANDALONE_WAKE_BIT | STANDALONE_STOP_BIT | STANDALONE_LINK_UP_BIT,
        pdTRUE, pdFALSE,
        pdMS_TO_TICKS(online ? STANDALONE_POLL_MS : 200U));
  }

  mesh_highrate_deinit();
  s_st.running = false;
  s_st.task = NULL;
  ESP_LOGI(TAG, "Standalone telemetry task stopped");
  vTaskDelete(NULL);
}

esp_err_t mesh_standalone_start(DataManager_t *data,
                                const mesh_standalone_io_t *io) {
  if (data == NULL || io == NULL || io->tx_bin == NULL || io->tx_text == NULL ||
      io->is_online == NULL) {
    return ESP_ERR_INVALID_ARG;
  }
  if (s_st.running) {
    (void)mesh_standalone_stop();
  }

  memset(&s_st, 0, sizeof(s_st));
  s_st.data = data;
  s_st.io = *io;
  standalone_init_identity(&s_st);

  s_st.events = xEventGroupCreate();
  if (s_st.events == NULL) {
    return ESP_ERR_NO_MEM;
  }

  if (mesh_highrate_init(standalone_wake_cb, standalone_wake_isr_cb, &s_st) ==
      ESP_OK) {
    mesh_highrate_encoding_t def_enc = MESH_HIGHRATE_ENC_BINARY;
#if defined(CONFIG_MESH_BATCH_ENCODING_JSON)
    def_enc = MESH_HIGHRATE_ENC_JSON;
#elif defined(CONFIG_MESH_BATCH_ENCODING_BASE64)
    def_enc = MESH_HIGHRATE_ENC_BASE64;
#endif
    (void)mesh_highrate_apply_saved_or_default(def_enc, false);
  }

  s_st.stop_req = false;
  s_st.running = true;

  if (xTaskCreatePinnedToCore(standalone_task, "standalone_tx", 5120, NULL, 5,
                              &s_st.task, 0) != pdPASS) {
    s_st.running = false;
    mesh_highrate_deinit();
    vEventGroupDelete(s_st.events);
    s_st.events = NULL;
    return ESP_ERR_NO_MEM;
  }
  return ESP_OK;
}

esp_err_t mesh_standalone_stop(void) {
  if (!s_st.running && s_st.task == NULL) {
    return ESP_OK;
  }
  s_st.stop_req = true;
  if (s_st.events != NULL) {
    xEventGroupSetBits(s_st.events, STANDALONE_STOP_BIT);
  }
  for (int i = 0; i < 40 && s_st.task != NULL; i++) {
    vTaskDelay(pdMS_TO_TICKS(50));
  }
  if (s_st.task != NULL) {
    ESP_LOGE(TAG, "Timeout stopping standalone telemetry task");
    return ESP_ERR_TIMEOUT;
  }
  if (s_st.events != NULL) {
    vEventGroupDelete(s_st.events);
    s_st.events = NULL;
  }
  s_st.running = false;
  s_st.last_link_online = false;
  return ESP_OK;
}

bool mesh_standalone_is_running(void) { return s_st.running; }

bool mesh_standalone_is_link_online(void) {
  return s_st.running && s_st.io.is_online != NULL &&
         s_st.io.is_online(s_st.io.user_ctx);
}

void mesh_standalone_notify_link_state(bool online) {
  if (!s_st.running || s_st.events == NULL) {
    return;
  }
  xEventGroupSetBits(s_st.events,
                     online ? STANDALONE_LINK_UP_BIT : STANDALONE_WAKE_BIT);
}

void mesh_standalone_get_gw_id(char *out, size_t out_sz) {
  if (out == NULL || out_sz == 0) {
    return;
  }
  if (s_st.gw_id[0] == '\0') {
    standalone_init_identity(&s_st);
  }
  strncpy(out, s_st.gw_id, out_sz - 1);
  out[out_sz - 1] = '\0';
}
