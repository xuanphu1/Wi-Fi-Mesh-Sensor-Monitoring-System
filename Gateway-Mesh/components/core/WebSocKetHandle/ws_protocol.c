/*
 * SPDX-License-Identifier: Apache-2.0
 */

#include "ws_protocol.h"
#include "ws_transport.h"
#include "ws_time_sync.h"
#include "ws_ota.h"
#include "SdStorage.h"
#include "WifiManager.h"
#include "esp_app_desc.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_wifi.h"
#include <ctype.h>
#include <string.h>
#include <stdio.h>
#include <stdlib.h>

static void ws_derive_gw_id_from_mac(const char *mac_str, char *out,
                                     size_t out_len) {
  if (out == NULL || out_len == 0) {
    return;
  }
  char hex[13] = {0};
  size_t hex_len = 0;
  if (mac_str != NULL) {
    for (size_t i = 0; mac_str[i] != '\0' && hex_len < 12; i++) {
      if (isxdigit((unsigned char)mac_str[i])) {
        hex[hex_len++] = (char)toupper((unsigned char)mac_str[i]);
      }
    }
  }
  if (hex_len >= 6) {
    snprintf(out, out_len, "GW-%s", hex + (hex_len - 6));
  } else {
    snprintf(out, out_len, "gw-default");
  }
}

const char *gateway_power_source_str(uint32_t pack_mv,
                                     bool have_voltage) {
  if (!have_voltage || pack_mv < 2000U) {
    return "unknown";
  }
  /* Heuristic: nguồn ngoài/USB thường đẩy điện áp gói cao hơn khi đang nạp —
   * tinh chỉnh theo mạch thực tế. */
  if (pack_mv >= 4180U) {
    return "AC_or_USB";
  }
  return "battery";
}

void ws_send_gateway_status(ws_handler_ctx_t *ctx) {
  if (!ws_client_can_send() || ctx == NULL || ctx->metrics == NULL) {
    return;
  }

  ui_metrics_t m = {0};
  if (ctx->metrics->mutex == NULL ||
      xSemaphoreTake(ctx->metrics->mutex, pdMS_TO_TICKS(20)) != pdTRUE) {
    return;
  }
  m = ctx->metrics->value;
  xSemaphoreGive(ctx->metrics->mutex);

  /*
   * --- Payload WebSocket: gateway_status (JSON text, gửi định kỳ ~5s khi
   * WS+STA OK) --- Đồng bộ schema phía server/UI: number = JSON number, string
   * = string, null = không có dữ liệu.
   *
   * {
   *   "type":               string, luôn "gateway_status".
   *   "clientType":         string, luôn "esp32".
   *
   *   "cpu_load_percent":   number, tải CPU 0..100 (%), suy ra từ
   * cpu_load_permille / 10 (SystemMonitor). "ram_used_kb":        number, RAM
   * đã dùng (kB, heap internal). "ram_used_percent":   number, % RAM đã dùng
   * 0..100 (= 100 - ram_free_percent từ metrics).
   *
   *   "battery_voltage_v":  number, điện áp gói pin ước lượng (V), từ ADC chia
   * áp (0 nếu chưa đo). "battery_percent":    number, % pin 0..100.
   *   "power_source":       string, "unknown" | "AC_or_USB" | "battery"
   * (heuristic, gateway_power_source_str).
   *
   *   "chip_temp_c":        number | null, °C nếu chip_temp_valid; else null.
   *   "chip_temp_internal_supported": bool, true chỉ khi SoC có driver TSENS
   * trong IDF (CONFIG_SOC_TEMP_SENSOR_SUPPORTED). ESP32 classic = false nên
   * chip_temp_c luôn null dù firmware đúng.
   *
   *   "uptime_s":           number, giây từ boot/reset (SystemMonitor /
   * esp_timer).
   *
   *   "wifi_ssid":          string, SSID AP đang bám; rỗng nếu không đọc được.
   *   "wifi_rssi":          number, RSSI dBm (âm), từ esp_wifi_sta_get_ap_info; 0 nếu không có AP.
   *   "sta_ip":             string, IPv4 STA "x.x.x.x"; rỗng nếu chưa có.
   *   "sta_gateway":        string, gateway IPv4 STA; rỗng nếu không đọc được.
   *   "mac":                string, địa chỉ MAC chuẩn STA "XX:XX:XX:XX:XX:XX".
   *   "sta_mac":            string, alias MAC STA (đồng bộ với backend/simulator).
   * }
   */
  cJSON *root = cJSON_CreateObject();
  if (root == NULL) {
    return;
  }

  cJSON_AddStringToObject(root, "type", "gateway_status");
  cJSON_AddStringToObject(root, "clientType", "esp32");
  cJSON_AddNumberToObject(root, "cpu_load_percent",
                          (double)m.cpu_load_permille / 10.0);

  cJSON_AddNumberToObject(root, "ram_used_kb", (double)m.ram_used_kb);
  {
    uint32_t ram_used_pct = 0U;
    if (m.ram_free_percent <= 100U) {
      ram_used_pct = 100U - m.ram_free_percent;
    }
    cJSON_AddNumberToObject(root, "ram_used_percent", (double)ram_used_pct);
  }

  const bool have_v = (m.battery_pack_mv > 0U);
  const double bat_v = have_v ? (double)m.battery_pack_mv / 1000.0 : 0.0;
  cJSON_AddNumberToObject(root, "battery_voltage_v", bat_v);
  cJSON_AddNumberToObject(root, "battery_percent", (double)m.battery_pct);
  cJSON_AddStringToObject(root, "power_source",
                          gateway_power_source_str(m.battery_pack_mv, have_v));

  cJSON_AddBoolToObject(root, "chip_temp_internal_supported",
                        m.chip_temp_internal_supported ? 1 : 0);
  if (m.chip_temp_valid) {
    cJSON_AddNumberToObject(root, "chip_temp_c", (double)m.chip_temp_c);
  } else {
    cJSON_AddNullToObject(root, "chip_temp_c");
  }

  cJSON_AddNumberToObject(root, "uptime_s", (double)m.uptime_s);

  wifi_ap_record_t ap = {0};
  const bool ap_ok = (is_wifi_connected() && esp_wifi_sta_get_ap_info(&ap) == ESP_OK);
  if (ap_ok) {
    cJSON_AddStringToObject(root, "wifi_ssid", (const char *)ap.ssid);
    cJSON_AddNumberToObject(root, "wifi_rssi", (double)ap.rssi);
  } else {
    cJSON_AddStringToObject(root, "wifi_ssid", "");
    cJSON_AddNumberToObject(root, "wifi_rssi", 0.0);
  }

  char ip_buf[20] = "";
  char gw_buf[20] = "";
  esp_netif_t *sta_netif = esp_netif_get_handle_from_ifkey("WIFI_STA_DEF");
  if (sta_netif != NULL) {
    esp_netif_ip_info_t ipi;
    if (esp_netif_get_ip_info(sta_netif, &ipi) == ESP_OK) {
      snprintf(ip_buf, sizeof(ip_buf), IPSTR, IP2STR(&ipi.ip));
      snprintf(gw_buf, sizeof(gw_buf), IPSTR, IP2STR(&ipi.gw));
    }
  }
  cJSON_AddStringToObject(root, "sta_ip", ip_buf);
  cJSON_AddStringToObject(root, "sta_gateway", gw_buf);

  char mac_buf[20] = "";
  wifi_manager_get_mac_info(mac_buf, sizeof(mac_buf));
  char gw_id_buf[20] = "";
  ws_derive_gw_id_from_mac(mac_buf, gw_id_buf, sizeof(gw_id_buf));
  const esp_app_desc_t *app_desc = esp_app_get_description();
  cJSON_AddStringToObject(root, "gw_id", gw_id_buf);
  cJSON_AddStringToObject(root, "mesh_id", "mesh-default");
  cJSON_AddStringToObject(root, "mac", mac_buf);
  cJSON_AddStringToObject(root, "sta_mac", mac_buf);
  if (app_desc != NULL) {
    cJSON_AddStringToObject(root, "firmware_ver", app_desc->version);
  }

  /* Connection health, sync status & SD Store-and-Forward telemetry */
  cJSON_AddBoolToObject(root, "ws_connected", 1);
  cJSON_AddStringToObject(
      root, "connection_mode",
      (!ws_cloud_is_connected() && wifi_manager_local_ws_is_connected())
          ? "local_ap"
          : "sta");
  cJSON_AddNumberToObject(root, "ws_reconnect_count",
                          (double)websocket_get_reconnect_count());
  cJSON_AddBoolToObject(root, "time_synced", websocket_is_time_synced() ? 1 : 0);

  gw_sd_status_t sd_st = {0};
  sd_storage_get_status(&sd_st);
  cJSON_AddBoolToObject(root, "sd_ready", sd_st.mounted ? 1 : 0);
  cJSON_AddStringToObject(root, "sd_state", sd_storage_state_to_str(sd_st.state));
  cJSON_AddNumberToObject(root, "sd_total_mb", (double)sd_st.total_kb / 1024.0);
  cJSON_AddNumberToObject(root, "sd_free_mb", (double)sd_st.free_kb / 1024.0);
  cJSON_AddNumberToObject(root, "sd_used_pct", (double)sd_st.used_pct);
  cJSON_AddBoolToObject(root, "sd_replaying", sd_st.replaying ? 1 : 0);
  cJSON_AddNumberToObject(root, "sd_replayed_frames", (double)sd_st.replayed_frames);
  cJSON_AddNumberToObject(root, "sd_boot_cnt", (double)sd_st.boot_cnt);
  cJSON_AddStringToObject(root, "sd_cur_dir", sd_st.cur_dir);
  cJSON_AddStringToObject(root, "sd_cur_file", sd_st.cur_file);
  cJSON_AddNumberToObject(root, "outage_count", (double)sd_st.outage_count);

  if (s_ws_telemetry != NULL) {
    cJSON_AddNumberToObject(root, "rx_packet_count",
                            (double)s_ws_telemetry->rx_packet_count);
    cJSON_AddNumberToObject(root, "tx_packet_count",
                            (double)s_ws_telemetry->tx_packet_count);
  }

  char *json_str = cJSON_PrintUnformatted(root);
  cJSON_Delete(root);
  if (json_str != NULL) {
    ws_send_text_locked(json_str, strlen(json_str), pdMS_TO_TICKS(5000));
    free(json_str);
  }
}

void ws_send_gateway_outage_event(const char *start_iso, const char *end_iso,
                                  uint32_t duration_s, const char *reason,
                                  uint32_t buffered_frames) {
  if (!ws_client_can_send()) {
    return;
  }

  char mac_buf[20] = "";
  wifi_manager_get_mac_info(mac_buf, sizeof(mac_buf));
  char gw_id_buf[20] = "";
  ws_derive_gw_id_from_mac(mac_buf, gw_id_buf, sizeof(gw_id_buf));

  cJSON *root = cJSON_CreateObject();
  if (root == NULL) {
    return;
  }
  cJSON_AddStringToObject(root, "type", "gateway_outage");
  cJSON_AddStringToObject(root, "clientType", "esp32");
  cJSON_AddStringToObject(root, "gw_id", gw_id_buf);
  cJSON_AddStringToObject(root, "mesh_id", "mesh-default");
  cJSON_AddStringToObject(root, "mac", mac_buf);
  cJSON_AddStringToObject(root, "start_time", start_iso ? start_iso : "");
  cJSON_AddStringToObject(root, "end_time", end_iso ? end_iso : "");
  cJSON_AddNumberToObject(root, "duration_s", (double)duration_s);
  cJSON_AddStringToObject(root, "reason", reason ? reason : "SERVER_DISCONNECTED");
  cJSON_AddNumberToObject(root, "buffered_frames", (double)buffered_frames);
  cJSON_AddNumberToObject(root, "ws_reconnect_count",
                          (double)websocket_get_reconnect_count());

  char *json_str = cJSON_PrintUnformatted(root);
  cJSON_Delete(root);
  if (json_str != NULL) {
    ws_send_text_locked(json_str, strlen(json_str), pdMS_TO_TICKS(3000));
    free(json_str);
  }
}

void ws_handle_sd_command(cJSON *root, const char *raw_json) {
  if (root == NULL) {
    return;
  }
  const cJSON *j_scope = cJSON_GetObjectItem(root, "scope");
  const char *scope = (cJSON_IsString(j_scope) && j_scope->valuestring)
                          ? j_scope->valuestring
                          : "gateway";
  if (strcmp(scope, "node") == 0) {
    if (raw_json != NULL && raw_json[0] != '\0') {
      uart_to_node_send_raw_json(raw_json);
    }
    return;
  }

  char mac_buf[20] = "";
  wifi_manager_get_mac_info(mac_buf, sizeof(mac_buf));
  char gw_id_buf[20] = "";
  ws_derive_gw_id_from_mac(mac_buf, gw_id_buf, sizeof(gw_id_buf));

  const cJSON *j_gw = cJSON_GetObjectItem(root, "gw_id");
  if (cJSON_IsString(j_gw) && j_gw->valuestring && j_gw->valuestring[0] != '\0' &&
      strcasecmp(j_gw->valuestring, "all") != 0 &&
      strcasecmp(j_gw->valuestring, gw_id_buf) != 0 &&
      strcasecmp(j_gw->valuestring, mac_buf) != 0) {
    return;
  }

  const cJSON *j_act = cJSON_GetObjectItem(root, "action");
  const cJSON *j_req = cJSON_GetObjectItem(root, "req_id");
  const char *action = (cJSON_IsString(j_act) && j_act->valuestring)
                           ? j_act->valuestring
                           : "status";
  const char *req_id = (cJSON_IsString(j_req) && j_req->valuestring)
                           ? j_req->valuestring
                           : "";

  if (strcmp(action, "download") == 0) {
    const cJSON *j_path = cJSON_GetObjectItem(root, "path");
    const cJSON *j_off = cJSON_GetObjectItem(root, "offset");
    const cJSON *j_sz = cJSON_GetObjectItem(root, "chunk_size");
    const char *rel_path = (cJSON_IsString(j_path) && j_path->valuestring)
                               ? j_path->valuestring
                               : "";
    uint32_t offset = (cJSON_IsNumber(j_off) && j_off->valuedouble >= 0)
                          ? (uint32_t)j_off->valuedouble
                          : 0U;
    uint16_t chunk_sz = (cJSON_IsNumber(j_sz) && j_sz->valueint > 0)
                            ? (uint16_t)j_sz->valueint
                            : 1800U;
    if (chunk_sz > 1800U) chunk_sz = 1800U;

    char *gw_b64 = (char *)malloc(2500);
    char *gw_chunk_resp = (char *)malloc(3100);
    if (gw_b64 == NULL || gw_chunk_resp == NULL) {
      free(gw_b64);
      free(gw_chunk_resp);
      ESP_LOGE(TAG_WEBSOCKET, "OOM allocating SD chunk response buffers");
      return;
    }
    uint32_t fsize = 0;
    uint16_t raw_rd = 0;
    bool eof = true;
    esp_err_t rd_err = sd_storage_read_chunk_b64(
        rel_path, offset, chunk_sz, gw_b64, 2500, &fsize, &raw_rd, &eof);
    int n = snprintf(
        gw_chunk_resp, 3100,
        "{\"type\":\"sd_chunk\",\"scope\":\"gateway\",\"gw_id\":\"%s\",\"mac\":\"%s\","
        "\"req_id\":\"%s\",\"ok\":%s,\"path\":\"%s\",\"offset\":%lu,\"size\":%lu,"
        "\"len\":%u,\"eof\":%s,\"b64\":\"%s\"}",
        gw_id_buf, mac_buf, req_id, (rd_err == ESP_OK) ? "true" : "false",
        rel_path, (unsigned long)offset, (unsigned long)fsize,
        (unsigned)raw_rd, eof ? "true" : "false",
        (rd_err == ESP_OK) ? gw_b64 : "");
    if (n > 0 && (size_t)n < 3100) {
      ws_send_text_locked(gw_chunk_resp, (size_t)n, pdMS_TO_TICKS(5000));
    }
    free(gw_b64);
    free(gw_chunk_resp);
    return;
  }

  if (strcmp(action, "list") == 0) {
    const cJSON *j_page = cJSON_GetObjectItem(root, "page");
    int page = cJSON_IsNumber(j_page) ? j_page->valueint : 0;
    char *gw_files = (char *)malloc(2400);
    char *gw_list_resp = (char *)malloc(3000);
    if (gw_files == NULL || gw_list_resp == NULL) {
      free(gw_files);
      free(gw_list_resp);
      ESP_LOGE(TAG_WEBSOCKET, "OOM allocating SD list response buffers");
      return;
    }
    bool has_more = false;
    int total = 0;
    esp_err_t lerr = sd_storage_list_files_json(
        gw_files, 2400, page, 20, &has_more, &total);
    gw_sd_status_t st = {0};
    sd_storage_get_status(&st);
    int n = snprintf(
        gw_list_resp, 3000,
        "{\"type\":\"sd_resp\",\"scope\":\"gateway\",\"gw_id\":\"%s\",\"mac\":\"%s\","
        "\"req_id\":\"%s\",\"action\":\"list\",\"ok\":%s,\"state\":\"%s\",\"mounted\":%s,"
        "\"total_kb\":%lu,\"free_kb\":%lu,\"used_pct\":%u,\"boot_cnt\":%lu,"
        "\"cur_dir\":\"%s\",\"cur_file\":\"%s\",\"page\":%d,\"has_more\":%s,"
        "\"total\":%d,\"files\":%s}",
        gw_id_buf, mac_buf, req_id, (lerr == ESP_OK) ? "true" : "false",
        sd_storage_state_to_str(st.state), st.mounted ? "true" : "false",
        (unsigned long)st.total_kb, (unsigned long)st.free_kb, (unsigned)st.used_pct,
        (unsigned long)st.boot_cnt, st.cur_dir, st.cur_file,
        page, has_more ? "true" : "false", total,
        (lerr == ESP_OK) ? gw_files : "[]");
    if (n > 0 && (size_t)n < 3000) {
      ws_send_text_locked(gw_list_resp, (size_t)n, pdMS_TO_TICKS(5000));
    }
    free(gw_files);
    free(gw_list_resp);
    return;
  }

  esp_err_t op_err = ESP_OK;
  uint32_t deleted = 0;
  if (strcmp(action, "eject") == 0) {
    op_err = sd_storage_safe_eject();
  } else if (strcmp(action, "mount") == 0) {
    op_err = sd_storage_remount();
  } else if (strcmp(action, "reset") == 0) {
    op_err = sd_storage_reset_card(&deleted);
  }

  gw_sd_status_t st = {0};
  sd_storage_get_status(&st);
  static char s_gw_resp[640];
  int n = snprintf(
      s_gw_resp, sizeof(s_gw_resp),
      "{\"type\":\"sd_resp\",\"scope\":\"gateway\",\"gw_id\":\"%s\",\"mac\":\"%s\","
      "\"req_id\":\"%s\",\"action\":\"%s\",\"ok\":%s,\"state\":\"%s\",\"mounted\":%s,"
      "\"total_kb\":%lu,\"free_kb\":%lu,\"used_pct\":%u,\"boot_cnt\":%lu,"
      "\"outage_count\":%lu,\"replayed_frames\":%lu,\"ram_drops\":%lu,"
      "\"cur_dir\":\"%s\",\"cur_file\":\"%s\",\"deleted\":%lu}",
      gw_id_buf, mac_buf, req_id, action, (op_err == ESP_OK) ? "true" : "false",
      sd_storage_state_to_str(st.state), st.mounted ? "true" : "false",
      (unsigned long)st.total_kb, (unsigned long)st.free_kb, (unsigned)st.used_pct,
      (unsigned long)st.boot_cnt, (unsigned long)st.outage_count,
      (unsigned long)st.replayed_frames, (unsigned long)st.ram_overflow_drops,
      st.cur_dir, st.cur_file, (unsigned long)deleted);
  if (n > 0 && (size_t)n < sizeof(s_gw_resp)) {
    ws_send_text_locked(s_gw_resp, (size_t)n, pdMS_TO_TICKS(5000));
  }
}

void SendSignalRegister(void) {
  if (!ws_client_can_send()) {
    return;
  }
  char mac_buf[20] = "";
  wifi_manager_get_mac_info(mac_buf, sizeof(mac_buf));
  char gw_id_buf[20] = "";
  ws_derive_gw_id_from_mac(mac_buf, gw_id_buf, sizeof(gw_id_buf));
  const esp_app_desc_t *app_desc = esp_app_get_description();

  cJSON *data = cJSON_CreateObject();
  cJSON_AddStringToObject(data, "type", "register");
  cJSON_AddStringToObject(data, "clientType", "esp32");
  cJSON_AddStringToObject(data, "gw_id", gw_id_buf);
  cJSON_AddStringToObject(data, "mesh_id", "mesh-default");
  cJSON_AddStringToObject(data, "mac", mac_buf);
  cJSON_AddStringToObject(data, "sta_mac", mac_buf);
  if (app_desc != NULL) {
    cJSON_AddStringToObject(data, "firmware_ver", app_desc->version);
  }

  char *json_str = cJSON_PrintUnformatted(data);
  if (json_str) {
    ws_send_text_locked(json_str, strlen(json_str), pdMS_TO_TICKS(2000));
    free(json_str);
  }
  cJSON_Delete(data);

  // Yêu cầu đồng bộ thời gian ngay sau khi đăng ký kết nối
  ws_send_time_sync_request();
}

/** Gửi một dòng UART đã ghép hoàn chỉnh lên WS. */
void ws_send_uart_rx_payload(const char *payload, size_t payload_len) {
  if (!ws_client_can_send() || !payload || payload_len == 0) {
    return;
  }

  // Trim khoảng trắng ở đầu và cuối nếu có
  while (payload_len > 0 && isspace((unsigned char)payload[0])) {
    payload++;
    payload_len--;
  }
  while (payload_len > 0 && isspace((unsigned char)payload[payload_len - 1])) {
    payload_len--;
  }
  if (payload_len == 0) {
    return;
  }

  // Nếu payload UART là chuỗi JSON (bản tin cảm biến, ota_progress từ node...), gửi trực tiếp
  if (payload[0] == '{' && payload[payload_len - 1] == '}') {
    // Nếu là bản tin ota_progress từ Node/Root, cập nhật trạng thái timeout và giao diện PanelOTA
    if (strstr(payload, "ota_progress") != NULL) {
      ws_ota_handle_node_progress_from_uart(payload);
    }

    ws_send_text_locked(payload, payload_len, pdMS_TO_TICKS(5000));
    return;
  }

  cJSON *root = cJSON_CreateObject();
  cJSON_AddStringToObject(root, "type", "uart_rx");
  cJSON_AddNumberToObject(root, "len", (double)payload_len);
  cJSON_AddStringToObject(root, "payload", payload);

  char *json_str = cJSON_PrintUnformatted(root);
  cJSON_Delete(root);
  if (json_str) {
    ws_send_text_locked(json_str, strlen(json_str), pdMS_TO_TICKS(5000));
    free(json_str);
  }
}

/** Nhận chunk UART từ queue: gửi trực tiếp WS Binary cho MSBIN v1, hoặc ghép '\n' cho JSON text. */
void ws_send_uart_rx_item(const uart_node_rx_item_t *item) {
  enum { WS_UART_LINE_BUF_SZ = 2048 };
  static char s_ws_uart_line[WS_UART_LINE_BUF_SZ];
  static size_t s_ws_uart_line_len = 0;

  if (!item || item->len == 0) {
    return;
  }

  /* Fast-path Tier 2: MSBIN binary frame -> WebSocket Binary frame trực tiếp */
  if (item->is_binary) {
    (void)ws_send_bin_locked(item->data, item->len, pdMS_TO_TICKS(WS_SEND_TIMEOUT_MS));
    return;
  }

  for (size_t i = 0; i < item->len; i++) {
    unsigned char c = item->data[i];

    if (c == '\r') {
      continue;
    }

    if (c == '\n') {
      if (s_ws_uart_line_len > 0) {
        s_ws_uart_line[s_ws_uart_line_len] = '\0';
        ws_send_uart_rx_payload(s_ws_uart_line, s_ws_uart_line_len);
        s_ws_uart_line_len = 0;
      }
      continue;
    }

    if (!isprint(c) && c != '\t') {
      c = '.';
    }

    if (s_ws_uart_line_len >= (WS_UART_LINE_BUF_SZ - 1U)) {
      s_ws_uart_line[s_ws_uart_line_len] = '\0';
      ESP_LOGW(TAG_WEBSOCKET, "WS UART line too long, send truncated payload");
      ws_send_uart_rx_payload(s_ws_uart_line, s_ws_uart_line_len);
      s_ws_uart_line_len = 0;
    }

    s_ws_uart_line[s_ws_uart_line_len++] = (char)c;
  }
}
