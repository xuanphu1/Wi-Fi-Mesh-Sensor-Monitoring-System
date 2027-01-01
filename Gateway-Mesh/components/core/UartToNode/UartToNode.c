/*
 * SPDX-License-Identifier: Apache-2.0
 */

/*
 * SPDX-License-Identifier: Apache-2.0
 */

#include "UartToNode.h"
#include "stress_monitor.h"

#include "app_state.h"
#include "telemetry_types.h"
#include "uart_protocol.h"
#include "FOTAManager.h"
#include "LinkListData.h"
#include "SdStorage.h"
#include "WifiManager.h"

#include <ctype.h>
#include <inttypes.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/time.h>
#include <time.h>

#include "cJSON.h"

#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

#include "esp_check.h"
#include "esp_log.h"
#include "esp_timer.h"

#include "driver/gpio.h"
#include "driver/uart.h"

static const char *TAG = "uart_to_node";

static const char k_handshake[] = UART_TO_NODE_HS_WIRE;

static QueueHandle_t s_uart_queue;
static QueueHandle_t s_uplink_queue = NULL;
static dm_ws_t *s_ws_state = NULL;
static dm_telemetry_t *s_telemetry = NULL;
static SemaphoreHandle_t s_uart_init_done_sem = NULL;
static esp_err_t s_uart_init_err = ESP_FAIL;

#define UART_TIME_SYNC_INTERVAL_US (24LL * 3600LL * 1000000LL)
#define UART_TIME_SYNC_RETRY_US    (15LL * 1000000LL)
static int64_t s_next_time_sync_us = 0;

static uart_port_t cfg_uart_num(void) {
#if defined(CONFIG_UART_TO_NODE_UART_NUM)
  return (uart_port_t)CONFIG_UART_TO_NODE_UART_NUM;
#else
  return UART_NUM_1;
#endif
}

static int cfg_baudrate(void) {
#if defined(CONFIG_UART_TO_NODE_BAUDRATE)
  return CONFIG_UART_TO_NODE_BAUDRATE;
#else
  return 115200;
#endif
}

static int cfg_tx_pin(void) {
#if defined(CONFIG_UART_TO_NODE_TX_PIN)
  return CONFIG_UART_TO_NODE_TX_PIN;
#else
  return GPIO_NUM_17;
#endif
}

static int cfg_rx_pin(void) {
#if defined(CONFIG_UART_TO_NODE_RX_PIN)
  return CONFIG_UART_TO_NODE_RX_PIN;
#else
  return GPIO_NUM_16;
#endif
}

static int cfg_rts_pin(void) {
#if defined(CONFIG_UART_TO_NODE_RTS_PIN)
  return CONFIG_UART_TO_NODE_RTS_PIN;
#else
  return UART_PIN_NO_CHANGE;
#endif
}

static int cfg_cts_pin(void) {
#if defined(CONFIG_UART_TO_NODE_CTS_PIN)
  return CONFIG_UART_TO_NODE_CTS_PIN;
#else
  return UART_PIN_NO_CHANGE;
#endif
}

static TickType_t cfg_send_period_ticks(void) {
  uint32_t ms = 500;
#if defined(CONFIG_UART_TO_NODE_SEND_PERIOD_MS)
  ms = (uint32_t)CONFIG_UART_TO_NODE_SEND_PERIOD_MS;
#endif
  return pdMS_TO_TICKS(ms);
}

void uart_to_node_attach_uplink_queue(QueueHandle_t uplink_queue) {
  s_uplink_queue = uplink_queue;
}

void uart_to_node_attach_ws_state(dm_ws_t *ws_state) { s_ws_state = ws_state; }

void uart_to_node_attach_telemetry(dm_telemetry_t *telemetry) {
  s_telemetry = telemetry;
}

size_t uart_to_node_get_buffered_len(void) {
  size_t buffered = 0;
  uart_get_buffered_data_len(cfg_uart_num(), &buffered);
  return buffered;
}

void uart_to_node_get_queue_status(uint32_t *used, uint32_t *total) {
  if (used)
    *used = 0;
  if (total)
    *total = 0;
  if (s_uplink_queue) {
    if (used)
      *used = (uint32_t)uxQueueMessagesWaiting(s_uplink_queue);
    if (total)
      *total = (uint32_t)(uxQueueMessagesWaiting(s_uplink_queue) +
                          uxQueueSpacesAvailable(s_uplink_queue));
  }
}

/** Độ dài phần chữ trong `UART_NODE_MSG_TYPE_NO_NODE` (bỏ \\n ở cuối macro nếu
 * có). */
static size_t uart_no_node_type_body_len(void) {
  size_t n = sizeof(UART_NODE_MSG_TYPE_NO_NODE) - 1U;
  if (n > 0 && UART_NODE_MSG_TYPE_NO_NODE[n - 1U] == '\n') {
    n--;
  }
  return n;
}

/** So khớp giá trị “No Node” (JSON `type` hoặc dòng UART sau trim, không chứa
 * \\n). */
static bool uart_str_match_no_node_type(const char *s) {
  if (!s) {
    return false;
  }
  size_t bl = uart_no_node_type_body_len();
  return strlen(s) == bl && strncasecmp(s, UART_NODE_MSG_TYPE_NO_NODE, bl) == 0;
}

/** Dòng ASCII thuần “No node” / “No Node” từ mesh (không JSON) — chỉ life,
 * không uplink. */
static bool uart_rx_plaintext_no_node(const uint8_t *data, size_t len) {
  char line[UART_NODE_RX_DATA_MAX + 1];

  if (len == 0 || len >= sizeof(line)) {
    return false;
  }
  memcpy(line, data, len);
  line[len] = '\0';
  return uart_str_match_no_node_type(line);
}

/** Bản tin chỉ để “check life” — không đẩy uplink (vẫn xử lý RX/handshake bình
 * thường). */
static bool uart_rx_is_no_node_only_life(const uint8_t *data, size_t len) {
  if (!data || len == 0 || len > UART_NODE_RX_DATA_MAX) {
    return false;
  }
  /* Trim khoảng trắng / xuống dòng ở đầu cuối (UART JSON line). */
  while (len > 0 && isspace((unsigned char)data[0])) {
    data++;
    len--;
  }
  while (len > 0 && isspace((unsigned char)data[len - 1])) {
    len--;
  }
  if (len == 0) {
    return false;
  }
  /* Dòng chữ “No node” (log hex: 4e 6f 20 6e 6f 64 65 0a) — không phải JSON. */
  if (data[0] != '{') {
    return uart_rx_plaintext_no_node(data, len);
  }

  /*
   * JSON telemetry kiểu {"v":1,...} không có khóa "type" — tránh
   * malloc+cJSON_Parse mỗi chunk (dễ cạn heap và làm HTTP captive/SPIFFS fail).
   */
  char tmp[UART_NODE_RX_DATA_MAX + 1];
  memcpy(tmp, data, len);
  tmp[len] = '\0';
  if (strstr(tmp, "\"type\"") == NULL) {
    return false;
  }

  char *buf = (char *)malloc(len + 1);
  if (!buf) {
    return false;
  }
  memcpy(buf, data, len);
  buf[len] = '\0';

  cJSON *root = cJSON_Parse(buf);
  free(buf);
  if (!root) {
    return false;
  }

  const cJSON *t = cJSON_GetObjectItem(root, "type");
  bool skip = false;
  if (cJSON_IsString(t) && t->valuestring) {
    if (uart_str_match_no_node_type(t->valuestring)) {
      skip = true;
    }
  }
  cJSON_Delete(root);
  return skip;
}

/** Đẩy 1 frame hoàn chỉnh (text '\n' hoặc MSBIN binary) vào queue WS.
 * Dành riêng 6 slot cuối cho gói ưu tiên (JSON điều khiển/SD/freq + MSBIN v5 34B CPU/RAM + MSBIN v3 48B)
 * để không bao giờ mất trạng thái hoặc lệnh điều khiển khi mạng Internet nghẽn tạm thời. */
static void uart_node_enqueue_frame(const uint8_t *data, size_t len,
                                    bool is_binary) {
  if (!s_uplink_queue || !data || len == 0 || len > UART_NODE_RX_DATA_MAX) {
    return;
  }
  if (s_ws_state == NULL || !s_ws_state->connected) {
    return;
  }

  static uint32_t s_drop_total = 0;
  static uint32_t s_drop_window = 0;
  static int64_t s_last_drop_log_us = 0;

  const bool is_highrate_bulk = (is_binary && len > 128U);
  if (is_highrate_bulk && uxQueueSpacesAvailable(s_uplink_queue) <= 6U) {
    s_drop_total++;
    s_drop_window++;
    int64_t now_us = esp_timer_get_time();
    if (s_last_drop_log_us == 0 || (now_us - s_last_drop_log_us) >= 2000000LL) {
      ESP_LOGW(TAG,
               "uart uplink congested (preserving 6 priority slots): dropped %" PRIu32
               " bulk frame(s) in 2s (total=%" PRIu32 ")",
               s_drop_window, s_drop_total);
      s_drop_window = 0;
      s_last_drop_log_us = now_us;
    }
    return;
  }

  /* Static scratch item: chỉ gọi từ duy nhất uart_to_node_task -> tiết kiệm 908B stack */
  static uart_node_rx_item_t s_item;
  s_item.len = len;
  s_item.is_binary = is_binary;
  memcpy(s_item.data, data, len);

  if (xQueueSend(s_uplink_queue, &s_item, 0) != pdTRUE) {
    s_drop_total++;
    s_drop_window++;
    int64_t now_us = esp_timer_get_time();
    if (s_last_drop_log_us == 0 || (now_us - s_last_drop_log_us) >= 2000000LL) {
      ESP_LOGW(TAG,
               "uart uplink queue full: dropped %" PRIu32
               " frame(s) in 2s (last=%uB %s, total=%" PRIu32 ")",
               s_drop_window, (unsigned)len, is_binary ? "bin" : "txt",
               s_drop_total);
      s_drop_window = 0;
      s_last_drop_log_us = now_us;
    }
  }
}

static TickType_t cfg_idle_reset_ticks(void) {
  uint32_t ms = 2000;
#if defined(CONFIG_UART_TO_NODE_RX_IDLE_RESET_MS)
  ms = (uint32_t)CONFIG_UART_TO_NODE_RX_IDLE_RESET_MS;
#endif
  return pdMS_TO_TICKS(ms);
}

static void uart_to_node_send_line(const char *s) {
  if (!s) {
    return;
  }
  size_t len = strlen(s);
  char buf[512];
  if (len + 3 <= sizeof(buf)) {
    memcpy(buf, s, len);
    buf[len] = '\r';
    buf[len + 1] = '\n';
    buf[len + 2] = '\0';
    uart_write_bytes(cfg_uart_num(), buf, len + 2);
  } else {
    uart_write_bytes(cfg_uart_num(), s, len);
    uart_write_bytes(cfg_uart_num(), "\r\n", 2);
  }
}

esp_err_t uart_to_node_send_sync_time(void) {
  time_t now_sec = time(NULL);
  if (now_sec <= 1000000000) {
    // Gateway chưa có thời gian hợp lệ
    return ESP_ERR_INVALID_STATE;
  }

  struct tm tm_info = {0};
  localtime_r(&now_sec, &tm_info);

  cJSON *root = cJSON_CreateObject();
  if (!root) {
    return ESP_ERR_NO_MEM;
  }

  cJSON_AddStringToObject(root, "type", "sync_time");
  cJSON_AddNumberToObject(root, "timestamp", (double)now_sec);
  cJSON_AddNumberToObject(root, "year", tm_info.tm_year + 1900);
  cJSON_AddNumberToObject(root, "month", tm_info.tm_mon + 1);
  cJSON_AddNumberToObject(root, "day", tm_info.tm_mday);
  cJSON_AddNumberToObject(root, "hour", tm_info.tm_hour);
  cJSON_AddNumberToObject(root, "min", tm_info.tm_min);
  cJSON_AddNumberToObject(root, "sec", tm_info.tm_sec);

  char time_str[32];
  strftime(time_str, sizeof(time_str), "%Y-%m-%d %H:%M:%S", &tm_info);
  cJSON_AddStringToObject(root, "time", time_str);

  char *json_str = cJSON_PrintUnformatted(root);
  cJSON_Delete(root);

  if (!json_str) {
    return ESP_ERR_NO_MEM;
  }

  uart_to_node_send_line(json_str);
  s_next_time_sync_us = esp_timer_get_time() + UART_TIME_SYNC_INTERVAL_US;
  ESP_LOGI(TAG, "Sent sync_time to Root Node: %s", json_str);
  free(json_str);
  return ESP_OK;
}

esp_err_t uart_to_node_send_ota_start(const char *target, const char *target_detail,
                                     const char *job_id, const char *url,
                                     const char *version, uint32_t size,
                                     const char *md5) {
  char ssid[33] = {0};
  char password[65] = {0};
  wifi_manager_get_sta_credentials(ssid, sizeof(ssid), password, sizeof(password));

  cJSON *root = cJSON_CreateObject();
  if (!root) {
    return ESP_ERR_NO_MEM;
  }

  cJSON_AddStringToObject(root, "type", "ota_start");
  cJSON_AddStringToObject(root, "target", (target && target[0]) ? target : "node");
  cJSON_AddStringToObject(root, "targetDetail", (target_detail && target_detail[0]) ? target_detail : "all");
  if (job_id && job_id[0]) {
    cJSON_AddStringToObject(root, "jobId", job_id);
  }
  if (url && url[0]) {
    cJSON_AddStringToObject(root, "ssid", ssid);
    cJSON_AddStringToObject(root, "password", password);
    cJSON_AddStringToObject(root, "url", url);
  }
  if (version && version[0]) {
    cJSON_AddStringToObject(root, "ver", version);
  }
  if (size > 0) {
    cJSON_AddNumberToObject(root, "size", size);
  }
  if (md5 && md5[0]) {
    cJSON_AddStringToObject(root, "md5", md5);
  }

  char *json_str = cJSON_PrintUnformatted(root);
  cJSON_Delete(root);

  if (!json_str) {
    return ESP_ERR_NO_MEM;
  }

  uart_to_node_send_line(json_str);
  ESP_LOGI(TAG, "Sent OTA start command to Root Node via UART: target=%s, targetDetail=%s, SSID=%s, URL=%s",
           target ? target : "node", target_detail ? target_detail : "all",
           (url && url[0]) ? ssid : "none",
           (url && url[0]) ? url : "none (Mesh internal)");
  free(json_str);
  return ESP_OK;
}

esp_err_t uart_to_node_send_raw_json(const char *json_str) {
  if (json_str == NULL || json_str[0] == '\0') {
    return ESP_ERR_INVALID_ARG;
  }
  uart_to_node_send_line(json_str);
  ESP_LOGI(TAG, "Sent raw JSON cmd to Root Node via UART: %s", json_str);
  return ESP_OK;
}

static void uart_to_node_reset_handshake(uart_to_node_ctx_t *ctx) {
  ctx->state = UART_TO_NODE_STATE_START_ROOT;
  ctx->hs_fill = 0;
}

static void uart_to_node_handshake_ok(uart_to_node_ctx_t *ctx) {
  ctx->state = UART_TO_NODE_STATE_CONNECTED;
  ctx->hs_fill = 0;
  ESP_LOGI(TAG,
           "Handshake OK (exact wire): Switching to root mode... -> connected");
  // Gửi sync time xuống ngay khi kết nối thành công với Root Node
  uart_to_node_send_sync_time();
}

/** Đẩy từng byte RX; chỉ khi đang chờ handshake mới quét khớp `k_handshake`. */
static void uart_to_node_hs_push_byte(uart_to_node_ctx_t *ctx, uint8_t b) {
  if (ctx->state != UART_TO_NODE_STATE_START_ROOT) {
    return;
  }

  if (ctx->hs_fill < UART_TO_NODE_HS_LEN) {
    ctx->hs_roll[ctx->hs_fill++] = b;
  } else {
    memmove(ctx->hs_roll, ctx->hs_roll + 1, UART_TO_NODE_HS_LEN - 1);
    ctx->hs_roll[UART_TO_NODE_HS_LEN - 1] = b;
  }

  if (ctx->hs_fill < UART_TO_NODE_HS_LEN) {
    return;
  }
  if (memcmp(ctx->hs_roll, k_handshake, UART_TO_NODE_HS_LEN) == 0) {
    uart_to_node_handshake_ok(ctx);
  }
}

static uint8_t s_rx_frame_buf[UART_NODE_RX_DATA_MAX];
static size_t s_rx_frame_len = 0;
static bool s_rx_frame_discarding = false;
static bool s_rx_in_binary = false;
static size_t s_rx_binary_expected = 0;

static void uart_to_node_reset_rx_line(bool discard_until_sync) {
  s_rx_frame_len = 0;
  s_rx_frame_discarding = discard_until_sync;
  s_rx_in_binary = false;
  s_rx_binary_expected = 0;
}

/** Xử lý trọn vẹn 1 frame MSBIN binary (v1 burst, v2 telemetry, v3 root_status). */
static void uart_to_node_handle_binary_frame(const uint8_t *frame,
                                             size_t frame_len) {
  if (frame == NULL || frame_len < 30U || frame_len > UART_NODE_RX_DATA_MAX) {
    return;
  }
  uint16_t payload_len = (uint16_t)frame[2] | ((uint16_t)frame[3] << 8);
  if ((size_t)payload_len + 6U != frame_len || payload_len < 24U) {
    ESP_LOGW(TAG, "Dropped malformed MSBIN frame (len=%u)", (unsigned)frame_len);
    return;
  }
  uint16_t rx_crc = (uint16_t)frame[4U + payload_len] |
                    ((uint16_t)frame[5U + payload_len] << 8);
  uint16_t calc_crc = stress_monitor_crc16(frame, (size_t)payload_len + 4U);
  if (rx_crc != calc_crc) {
    ESP_LOGW(TAG, "Dropped MSBIN CRC mismatch (len=%u)", (unsigned)frame_len);
    return;
  }

  uint8_t ver = frame[4];
  if (ver == 1U) {
    if (!stress_monitor_ingest_binary_frame(frame, frame_len)) {
      ESP_LOGW(TAG, "Dropped corrupt MSBIN v1 frame (len=%u)", (unsigned)frame_len);
      return;
    }
  } else if (ver == 2U) {
    link_list_data_ingest_msbin_v2(frame, frame_len);
  } else if (ver == 3U) {
    if (payload_len < 38U) {
      ESP_LOGW(TAG, "Dropped short MSBIN v3 frame (len=%u)", (unsigned)frame_len);
      return;
    }
  } else if (ver == 4U) {
    if (!stress_monitor_ingest_binary_frame(frame, frame_len)) {
      ESP_LOGW(TAG, "Dropped corrupt MSBIN v4 frame (len=%u)", (unsigned)frame_len);
      return;
    }
    link_list_data_ingest_msbin_v4(frame, frame_len);
  } else if (ver == 5U) {
    if (payload_len < 28U) {
      ESP_LOGW(TAG, "Dropped short MSBIN v5 frame (len=%u)", (unsigned)frame_len);
      return;
    }
  } else {
    ESP_LOGW(TAG, "Dropped unknown MSBIN version=%u (len=%u)",
             (unsigned)ver, (unsigned)frame_len);
    return;
  }

  if (s_telemetry) {
    s_telemetry->rx_packet_count++;
    s_telemetry->rx_byte_count += frame_len;
  }
  if (ver == 4U || ver == 5U) {
    bool ws_online = (s_ws_state != NULL && s_ws_state->connected);
    (void)sd_storage_enqueue_frame(frame, frame_len, ws_online);
  }
  uart_node_enqueue_frame(frame, frame_len, true);
}

/** Xử lý trọn vẹn 1 dòng UART (đã tách theo '\n') trước khi đẩy vào queue WS. */
static void uart_to_node_handle_complete_line(uint8_t *line_buf,
                                              size_t line_len) {
  if (line_buf == NULL || line_len == 0 ||
      line_len >= UART_NODE_RX_DATA_MAX) {
    return;
  }

  line_buf[line_len] = '\0';
  ESP_LOGD(TAG, "RX line: %s", (const char *)line_buf);

  bool is_highrate_burst =
      strstr((const char *)line_buf, "\"type\":\"burst\"") != NULL;

  /* Fast-path cho burst tốc độ cao: bỏ qua cJSON_Parse/malloc để giảm trễ CPU */
  if (is_highrate_burst || !uart_rx_is_no_node_only_life(line_buf, line_len)) {
    if (is_highrate_burst) {
      stress_monitor_ingest_burst_line((const char *)line_buf, line_len);
    }
    line_buf[line_len] = '\n';
    size_t frame_with_lf = line_len + 1U;
    if (!is_highrate_burst) {
      link_list_data_ingest_uart_chunk(line_buf, frame_with_lf);
    }
    if (s_telemetry) {
      s_telemetry->rx_packet_count++;
      s_telemetry->rx_byte_count += frame_with_lf;
    }
    uart_node_enqueue_frame(line_buf, frame_with_lf, false);
  }
}

static void uart_to_node_feed_rx(uart_to_node_ctx_t *ctx, const uint8_t *data,
                                 size_t len) {
  if (data == NULL || len == 0) {
    return;
  }

  for (size_t i = 0; i < len; i++) {
    uint8_t b = data[i];
    uart_to_node_hs_push_byte(ctx, b);

    /* Dual-mode MSBIN v1 binary frame accumulation */
    if (s_rx_in_binary) {
      if (s_rx_frame_len == 1U) {
        if (b != 0x55U) {
          s_rx_in_binary = false;
          s_rx_frame_len = 0;
          s_rx_binary_expected = 0;
          if (b == 0xAAU) {
            s_rx_in_binary = true;
            s_rx_frame_buf[s_rx_frame_len++] = b;
          }
          continue;
        }
        s_rx_frame_buf[s_rx_frame_len++] = b;
        continue;
      }

      if (s_rx_frame_len < UART_NODE_RX_DATA_MAX) {
        s_rx_frame_buf[s_rx_frame_len++] = b;
      } else {
        s_rx_in_binary = false;
        s_rx_frame_len = 0;
        s_rx_binary_expected = 0;
        continue;
      }

      if (s_rx_frame_len == 4U) {
        uint16_t payload_len =
            (uint16_t)s_rx_frame_buf[2] | ((uint16_t)s_rx_frame_buf[3] << 8);
        size_t total_len = (size_t)payload_len + 6U;
        if (payload_len < 24U || total_len > UART_NODE_RX_DATA_MAX) {
          s_rx_in_binary = false;
          s_rx_frame_len = 0;
          s_rx_binary_expected = 0;
          continue;
        }
        s_rx_binary_expected = total_len;
      }

      if (s_rx_binary_expected > 0 && s_rx_frame_len >= s_rx_binary_expected) {
        size_t flen = s_rx_frame_len;
        s_rx_in_binary = false;
        s_rx_frame_len = 0;
        s_rx_binary_expected = 0;
        uart_to_node_handle_binary_frame(s_rx_frame_buf, flen);
      }
      continue;
    }

    if (s_rx_frame_discarding) {
      if (b == '\n') {
        s_rx_frame_discarding = false;
        s_rx_frame_len = 0;
      } else if (b == 0xAAU) {
        /* Resync immediately onto next MSBIN v1 binary frame */
        s_rx_frame_discarding = false;
        s_rx_in_binary = true;
        s_rx_binary_expected = 0;
        s_rx_frame_len = 0;
        s_rx_frame_buf[s_rx_frame_len++] = b;
      }
      continue;
    }

    if (s_rx_frame_len == 0 && b == 0xAAU) {
      s_rx_in_binary = true;
      s_rx_binary_expected = 0;
      s_rx_frame_buf[s_rx_frame_len++] = b;
      continue;
    }

    if (b == '\r') {
      continue;
    }

    if (b == '\n') {
      if (s_rx_frame_len > 0) {
        uart_to_node_handle_complete_line(s_rx_frame_buf, s_rx_frame_len);
        s_rx_frame_len = 0;
      }
      continue;
    }

    if (s_rx_frame_len >= (UART_NODE_RX_DATA_MAX - 1U)) {
      ESP_LOGW(TAG, "UART RX line > %u bytes, discarding until sync",
               (unsigned)(UART_NODE_RX_DATA_MAX - 1U));
      s_rx_frame_len = 0;
      s_rx_frame_discarding = true;
      continue;
    }

    s_rx_frame_buf[s_rx_frame_len++] = b;
  }
}

static void uart_to_node_drain_rx_hw_fifo(uart_to_node_ctx_t *ctx,
                                          uart_port_t u) {
  uint8_t tmp[256];
  size_t buffered = 0;

  for (;;) {
    if (uart_get_buffered_data_len(u, &buffered) != ESP_OK || buffered == 0) {
      break;
    }
    size_t chunk = buffered > sizeof(tmp) ? sizeof(tmp) : buffered;
    int rd = uart_read_bytes(u, tmp, chunk, 0);
    if (rd <= 0) {
      break;
    }
    uart_to_node_feed_rx(ctx, tmp, (size_t)rd);
  }
}

static esp_err_t uart_to_node_uart_init(void) {
  uart_config_t uart_config = {
      .baud_rate = cfg_baudrate(),
      .data_bits = UART_DATA_8_BITS,
      .parity = UART_PARITY_DISABLE,
      .stop_bits = UART_STOP_BITS_1,
      .flow_ctrl = UART_HW_FLOWCTRL_DISABLE,
      .source_clk = UART_SCLK_DEFAULT,
  };

  uart_port_t u = cfg_uart_num();

  /*
   * Cài đặt trên Core 1 (tách hẳn khỏi Wi-Fi/LwIP ISR trên Core 0),
   * ưu tiên ngắt LEVEL2 + IRAM, RX ringbuffer 8192B và ngưỡng FIFO 32/128
   * (dư 96 byte = ~2.08 ms ở 460800 bps) để chống tràn FIFO phần cứng khi
   * không có RTS/CTS.
   */
  esp_err_t drv_err = uart_driver_install(
      u, 8192, 1024, 64, &s_uart_queue,
      ESP_INTR_FLAG_IRAM | ESP_INTR_FLAG_LEVEL2);
  if (drv_err != ESP_OK) {
    ESP_LOGW(TAG, "UART LEVEL2 intr unavailable (%s), fallback to IRAM default",
             esp_err_to_name(drv_err));
    ESP_RETURN_ON_ERROR(
        uart_driver_install(u, 8192, 1024, 64, &s_uart_queue,
                            ESP_INTR_FLAG_IRAM),
        TAG, "uart_driver_install");
  }
  ESP_RETURN_ON_ERROR(uart_param_config(u, &uart_config), TAG,
                      "uart_param_config");
  ESP_RETURN_ON_ERROR(
      uart_set_pin(u, cfg_tx_pin(), cfg_rx_pin(), cfg_rts_pin(), cfg_cts_pin()),
      TAG, "uart_set_pin");

  uart_set_rx_full_threshold(u, 16);
  uart_set_rx_timeout(u, 4);

  uart_flush_input(u);
  ESP_LOGI(TAG,
           "UART%d initialized on core %d @ %d bps (rx_thr=16, rx_buf=8192)",
           (int)u, (int)xPortGetCoreID(), cfg_baudrate());
  return ESP_OK;
}

static void uart_to_node_task(void *arg) {
  (void)arg;

  /* Cài đặt UART driver ngay trong task Core 1 để ISR gắn vào Core 1 */
  s_uart_init_err = uart_to_node_uart_init();
  if (s_uart_init_done_sem != NULL) {
    xSemaphoreGive(s_uart_init_done_sem);
  }
  if (s_uart_init_err != ESP_OK) {
    ESP_LOGE(TAG, "UART init failed on core %d: %s", (int)xPortGetCoreID(),
             esp_err_to_name(s_uart_init_err));
    vTaskDelete(NULL);
    return;
  }

  uart_to_node_ctx_t ctx = {0};
  uart_to_node_reset_handshake(&ctx);
  ctx.last_rx_tick = xTaskGetTickCount();
  ctx.next_tx_tick = xTaskGetTickCount();
  s_next_time_sync_us = 0;

  const TickType_t send_period = cfg_send_period_ticks();
  const TickType_t idle_reset = cfg_idle_reset_ticks();

  uart_port_t u = cfg_uart_num();

  while (1) {
    if (fota_is_running()) {
      uart_flush_input(u);
      uart_to_node_reset_rx_line(false);
      TickType_t fota_now = xTaskGetTickCount();
      if (ctx.state == UART_TO_NODE_STATE_CONNECTED &&
          (int32_t)(fota_now - ctx.next_tx_tick) >= 0) {
        uart_to_node_send_line("Connected");
        ctx.next_tx_tick = fota_now + pdMS_TO_TICKS(1500);
      }
      vTaskDelay(pdMS_TO_TICKS(500));
      continue;
    }

    uart_event_t event;
    const TickType_t queue_wait = pdMS_TO_TICKS(40);

    if (xQueueReceive(s_uart_queue, &event, queue_wait) == pdTRUE) {
      switch (event.type) {
      case UART_DATA: {
        ctx.last_rx_tick = xTaskGetTickCount();
        size_t remaining = (size_t)event.size;
        uint8_t tmp[256];
        if (remaining == 0) {
          break;
        }
        while (remaining > 0) {
          size_t chunk = remaining > sizeof(tmp) ? sizeof(tmp) : remaining;
          int rd = uart_read_bytes(u, tmp, chunk, pdMS_TO_TICKS(50));
          if (rd <= 0) {
            break;
          }
          uart_to_node_feed_rx(&ctx, tmp, (size_t)rd);
          remaining -= (size_t)rd;
        }
        break;
      }
      case UART_FIFO_OVF:
        uart_flush_input(u);
        xQueueReset(s_uart_queue);
        uart_to_node_reset_rx_line(true);
        stress_monitor_record_uart_overflow();
        ESP_LOGW(TAG, "UART RX FIFO overflow (mất dữ liệu) -> flush RX");
        break;
      case UART_BUFFER_FULL:
        uart_flush_input(u);
        xQueueReset(s_uart_queue);
        uart_to_node_reset_rx_line(true);
        ESP_LOGW(TAG, "UART driver ringbuffer full -> flush RX");
        break;
      case UART_BREAK:
      case UART_PARITY_ERR:
      case UART_FRAME_ERR:
        ESP_LOGW(TAG, "UART error event=%d", (int)event.type);
        break;
      default:
        break;
      }
    }

    /* Idle timeout: chỉ sau khi đã connected */
    if (ctx.state == UART_TO_NODE_STATE_CONNECTED) {
      TickType_t now = xTaskGetTickCount();
      if ((now - ctx.last_rx_tick) > idle_reset) {
        ESP_LOGW(TAG, "RX idle > %lu ms, reset handshake",
                 (unsigned long)(idle_reset * portTICK_PERIOD_MS));
        uart_to_node_reset_handshake(&ctx);
        ctx.last_rx_tick = now;
        ctx.next_tx_tick = now;
      }
    }

    /* TX định kỳ */
    TickType_t now = xTaskGetTickCount();
    if ((int32_t)(now - ctx.next_tx_tick) >= 0) {
      size_t buf_len = uart_to_node_get_buffered_len();
      if (ctx.state == UART_TO_NODE_STATE_START_ROOT) {
        uart_to_node_send_line("Start Root");
        // ESP_LOGI(TAG, "Send: Start Root | UART Buffer: %zu bytes", buf_len);
      } else {
        uart_to_node_send_line("Connected");
        if (!fota_is_running()) {
          static TickType_t s_last_conn_log = 0;
          if ((now - s_last_conn_log) >= pdMS_TO_TICKS(5000)) {
            s_last_conn_log = now;
            ESP_LOGI(TAG, "Send: Connected | UART Buffer: %zu bytes", buf_len);
          }
        }
      }
      TickType_t period = fota_is_running() ? pdMS_TO_TICKS(2000) : send_period;
      ctx.next_tx_tick = now + period;
    }

    /* Định kỳ gửi sync time xuống Root Node khi đang connected (24h/lần, tạm ngưng khi OTA) */
    if (ctx.state == UART_TO_NODE_STATE_CONNECTED && !fota_is_running()) {
      int64_t now_us = esp_timer_get_time();
      if (now_us >= s_next_time_sync_us) {
        if (uart_to_node_send_sync_time() != ESP_OK) {
          s_next_time_sync_us =
              now_us + UART_TIME_SYNC_RETRY_US; // 15s thử lại nếu gateway chưa có time
        }
      }
    }
  }
}

esp_err_t uart_to_node_start(void) {
#if defined(CONFIG_UART_TO_NODE_ENABLE) && !CONFIG_UART_TO_NODE_ENABLE
  return ESP_ERR_NOT_SUPPORTED;
#else
  static bool started = false;
  if (started) {
    return ESP_OK;
  }
  started = true;
  stress_monitor_init();

  s_uart_init_done_sem = xSemaphoreCreateBinary();
  if (s_uart_init_done_sem == NULL) {
    started = false;
    return ESP_ERR_NO_MEM;
  }
  s_uart_init_err = ESP_ERR_TIMEOUT;

  uint32_t stack_words = 4096;
  UBaseType_t prio = 7;
#if defined(CONFIG_UART_TO_NODE_TASK_STACK)
  stack_words = (uint32_t)CONFIG_UART_TO_NODE_TASK_STACK;
#endif
#if defined(CONFIG_UART_TO_NODE_TASK_PRIO)
  prio = (UBaseType_t)CONFIG_UART_TO_NODE_TASK_PRIO;
#endif

  /* Pin sang Core 1 để tách UART2 RX ISR khỏi Wi-Fi/LwIP trên Core 0 */
  BaseType_t ok = xTaskCreatePinnedToCore(
      uart_to_node_task, "uart_to_node", (uint32_t)stack_words, NULL, prio,
      NULL, 1);
  if (ok != pdPASS) {
    vSemaphoreDelete(s_uart_init_done_sem);
    s_uart_init_done_sem = NULL;
    started = false;
    return ESP_ERR_NO_MEM;
  }

  if (xSemaphoreTake(s_uart_init_done_sem, pdMS_TO_TICKS(2000)) != pdTRUE) {
    ESP_LOGE(TAG, "Timed out waiting for UART init on Core 1");
    return ESP_ERR_TIMEOUT;
  }
  vSemaphoreDelete(s_uart_init_done_sem);
  s_uart_init_done_sem = NULL;
  if (s_uart_init_err != ESP_OK) {
    started = false;
  }
  return s_uart_init_err;
#endif
}
