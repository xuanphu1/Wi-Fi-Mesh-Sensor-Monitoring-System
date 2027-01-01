/**
 * @file mesh_telemetry.c
 * @brief Định dạng và đóng gói bản tin Telemetry (Mesh Telemetry Frame) gửi từ Node lên Root qua TCP.
 *
 * =========================================================================================
 * BẢN TIN TELEMETRY ĐỊNH KỲ (JSON FRAME):
 * Mỗi Node con định kỳ (CONFIG_MESH_TCP_SEND_INTERVAL_MS) sẽ đọc dữ liệu từ các cổng cảm biến,
 * dung lượng pin, trạng thái sạc nguồn và đóng gói thành chuỗi JSON kết thúc bằng '\n'.
 *
 * CÁC TRƯỜNG DỮ LIỆU RÚT GỌN (Tối ưu băng thông mạng Mesh):
 *   - "v"   : (int)     Phiên bản JSON schema (MESH_TELEMETRY_JSON_SCHEMA, mặc định = 1)
 *   - "seq" : (uint32)  Sequence number tăng dần của bản tin
 *   - "n"   : (int)     Cấp độ node trong Mesh (esp_mesh_lite_get_level(): 1=Root, 2=Level 2, ...)
 *   - "M"   : (string)  Địa chỉ MAC Wi-Fi STA của node gửi ("XX:XX:XX:XX:XX:XX")
 *   - "t"   : (string)  Thời gian lấy mẫu ISO-8601 ("YYYY-MM-DDTHH:MM:SS")
 *   - "ver" : (string)  Phiên bản firmware hiện hành của node ("X.Y.Z")
 *   - "b"   : (uint8)   Phần trăm pin còn lại (Battery Percent: 0 - 100%)
 *   - "c"   : (int)     Trạng thái sạc (Charging Status: 1 = Đang cắm sạc/nguồn ngoài, 0 = Dùng pin)
 *   - "err" : (array)   Mảng mã lỗi hex nếu có (ví dụ: ["0x0000"] hoặc rỗng [])
 *   - "p"   : (array)   Mảng dữ liệu các cổng cảm biến:
 *                       [ [port_id, sensor_type, val_1, val_2, ...], ... ]
 *                       + port_id: 1..4 (tương ứng PORT_1..PORT_4)
 *                       + sensor_type: ID của cảm biến (SensorType_t)
 *                       + val_1..val_n: Các giá trị float đo được (3 chữ số thập phân)
 *
 * VÍ DỤ BẢN TIN THỰC TẾ GỬI QUA TCP:
 * {
 *   "v": 1,
 *   "seq": 142,
 *   "n": 2,
 *   "M": "30:76:F5:A7:07:38",
 *   "t": "2026-09-23T23:22:29",
 *   "ver": "0.0.1",
 *   "b": 95,
 *   "c": 1,
 *   "err": ["0x0000"],
 *   "p": [
 *     [1, 2, 28.500, 65.200],
 *     [2, 1, 1013.250]
 *   ]
 * }
 * =========================================================================================
 */

#include "mesh_telemetry.h"

#include "ErrorCodes.h"
#include "MeshManager.h"
#include "SystemPerfomance.h"
#include "TimeManager.h"
#include "esp_mac.h"
#include "esp_mesh_lite.h"
#include "mesh_highrate.h"
#include <inttypes.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/time.h>
#include <time.h>

static bool append_format(char *buffer, size_t capacity, size_t *offset,
                          const char *format, ...) {
  if (buffer == NULL || offset == NULL || *offset >= capacity) {
    return false;
  }

  va_list args;
  va_start(args, format);
  int written = vsnprintf(buffer + *offset, capacity - *offset, format, args);
  va_end(args);
  if (written < 0 || (size_t)written >= capacity - *offset) {
    return false;
  }
  *offset += (size_t)written;
  return true;
}

static void get_timestamp(char value[20]) {
  snprintf(value, 20, "%s", "1970-01-01T00:00:00");
  if (TimeManager_GetTimestampStr(value, 20) == ESP_OK) {
    return;
  }

  time_t now = time(NULL);
  struct tm local_time;
  if (localtime_r(&now, &local_time) != NULL &&
      strftime(value, 20, "%Y-%m-%dT%H:%M:%S", &local_time) > 0) {
    return;
  }
  snprintf(value, 20, "%s", "1970-01-01T00:00:00");
}

static inline int effective_telemetry_mesh_level(void) {
  if (MeshManager_IsStandaloneRunning()) {
    return 255;
  }
  int mesh_level = esp_mesh_lite_get_level();
  if (mesh_level <= 0 && MeshManager_IsRoot()) {
    mesh_level = 1;
  }
  if (mesh_level < 0) {
    return 0;
  }
  return mesh_level > 255 ? 255 : mesh_level;
}

int mesh_telemetry_build(char *buffer, size_t capacity, DataManager_t *data,
                         uint32_t sequence) {
  if (buffer == NULL || data == NULL || capacity < 64) {
    return -1;
  }

  char mac_string[18] = "00:00:00:00:00:00";
  char timestamp[20];
  uint8_t mac[6];
  if (esp_read_mac(mac, ESP_MAC_WIFI_STA) == ESP_OK) {
    snprintf(mac_string, sizeof(mac_string),
             "%02X:%02X:%02X:%02X:%02X:%02X", mac[0], mac[1], mac[2],
             mac[3], mac[4], mac[5]);
  }
  get_timestamp(timestamp);

  uint8_t bat_percent = data->objectInfo.batteryInfo.levelPercent;
  if (bat_percent > 100) {
    bat_percent = 100;
  }
  int is_charging = data->objectInfo.batteryInfo.is_charging ? 1 : 0;

  int mesh_level = effective_telemetry_mesh_level();

  size_t offset = 0;
  if (!append_format(buffer, capacity, &offset,
                     "{\"v\":%d,\"seq\":%" PRIu32
                     ",\"n\":%d,\"M\":\"%s\",\"t\":\"%s\","
                     "\"ver\":\"%u.%u.%u\","
                     "\"b\":%u,\"c\":%d,\"err\":[",
                     MESH_TELEMETRY_JSON_SCHEMA, sequence,
                     mesh_level, mac_string, timestamp,
                     (unsigned)data->version[0], (unsigned)data->version[1],
                     (unsigned)data->version[2],
                     (unsigned)bat_percent, is_charging)) {
    return -1;
  }

  bool first_error = true;
  for (size_t i = 0; i < DATA_MANAGER_ERROR_CAPACITY; i++) {
    uint16_t code = data->error_code[i];
    if (code == MRS_OK) {
      continue;
    }
    if (!append_format(buffer, capacity, &offset, "%s\"0x%04X\"",
                       first_error ? "" : ",", (unsigned)code)) {
      return -1;
    }
    first_error = false;
  }

  if (!append_format(buffer, capacity, &offset, "],\"p\":[")) {
    return -1;
  }

  mesh_telemetry_port_entry_t entries[NUM_PORTS];
  size_t entry_count = 0;
  bool first_port = true;
  bool cached_updated = false;
  if (MeshManager_GetTelemetryEntries(entries, NUM_PORTS, &entry_count)) {
    for (size_t i = 0; i < entry_count; i++) {
      if (!entries[i].valid) {
        continue;
      }
      if (entries[i].field_count > 0) {
        mesh_highrate_update_cached_sensor((uint8_t)(entries[i].port + 1),
                                           entries[i].values[0], true);
        cached_updated = true;
      }
      if (!append_format(buffer, capacity, &offset, "%s[%d,%d",
                         first_port ? "" : ",", (int)entries[i].port + 1, (int)entries[i].type)) {
        return -1;
      }
      first_port = false;

      uint8_t field_count = entries[i].field_count > 5 ? 5 : entries[i].field_count;
      for (uint8_t field = 0; field < field_count; field++) {
        if (!append_format(buffer, capacity, &offset, ",%.3f",
                           entries[i].values[field])) {
          return -1;
        }
      }
      if (!append_format(buffer, capacity, &offset, "]")) {
        return -1;
      }
    }
  }
  if (!cached_updated) {
    mesh_highrate_update_cached_sensor(0, 0.0f, false);
  }

  if (!append_format(buffer, capacity, &offset, "]}")) {
    return -1;
  }
  return (int)offset;
}

static inline void tel_write_u16_le(uint8_t *dst, uint16_t v) {
  dst[0] = (uint8_t)(v & 0xFFU);
  dst[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static inline void tel_write_u32_le(uint8_t *dst, uint32_t v) {
  dst[0] = (uint8_t)(v & 0xFFU);
  dst[1] = (uint8_t)((v >> 8) & 0xFFU);
  dst[2] = (uint8_t)((v >> 16) & 0xFFU);
  dst[3] = (uint8_t)((v >> 24) & 0xFFU);
}

static inline void tel_write_u64_le(uint8_t *dst, uint64_t v) {
  for (int i = 0; i < 8; i++) {
    dst[i] = (uint8_t)((v >> (i * 8)) & 0xFFU);
  }
}

static inline void tel_write_f32_le(uint8_t *dst, float f) {
  uint32_t bits = 0;
  memcpy(&bits, &f, sizeof(bits));
  tel_write_u32_le(dst, bits);
}

int mesh_telemetry_build_binary(uint8_t *buffer, size_t capacity,
                                DataManager_t *data, uint32_t sequence) {
  if (buffer == NULL || data == NULL || capacity < (MESH_BIN_V2_HDR_LEN + 6U)) {
    return -1;
  }

  uint8_t mac[6] = {0};
  (void)esp_read_mac(mac, ESP_MAC_WIFI_STA);

  uint8_t bat_percent = data->objectInfo.batteryInfo.levelPercent;
  if (bat_percent > 100U) {
    bat_percent = 100U;
  }
  uint32_t epoch_s = TimeManager_GetEpochTime();
  if (epoch_s == 0) {
    time_t now = time(NULL);
    if (now >= 1577836800) {
      epoch_s = (uint32_t)now;
    }
  }
  uint8_t flags = 0;
  if (data->objectInfo.batteryInfo.is_charging) {
    flags |= 0x01U;
  }
  if (epoch_s >= 1577836800U) {
    flags |= 0x02U;
  }

  int mesh_level = effective_telemetry_mesh_level();
  if (mesh_level < 0) {
    mesh_level = 0;
  } else if (mesh_level > 255) {
    mesh_level = 255;
  }

  uint16_t errors[8];
  uint8_t err_count = 0;
  for (size_t i = 0; i < DATA_MANAGER_ERROR_CAPACITY && err_count < 8U; i++) {
    if (data->error_code[i] != MRS_OK) {
      errors[err_count++] = data->error_code[i];
    }
  }

  mesh_telemetry_port_entry_t entries[NUM_PORTS];
  size_t entry_count = 0;
  uint8_t valid_ports = 0;
  bool cached_updated = false;
  if (MeshManager_GetTelemetryEntries(entries, NUM_PORTS, &entry_count)) {
    for (size_t i = 0; i < entry_count; i++) {
      if (!entries[i].valid) {
        continue;
      }
      if (entries[i].field_count > 0) {
        mesh_highrate_update_cached_sensor((uint8_t)(entries[i].port + 1),
                                           entries[i].values[0], true);
        cached_updated = true;
      }
      valid_ports++;
    }
  }
  if (!cached_updated) {
    mesh_highrate_update_cached_sensor(0, 0.0f, false);
  }

  size_t payload_len = MESH_BIN_V2_HDR_LEN + (size_t)err_count * 2U;
  for (size_t i = 0; i < entry_count; i++) {
    if (!entries[i].valid) {
      continue;
    }
    uint8_t fc = entries[i].field_count > 5U ? 5U : entries[i].field_count;
    payload_len += 3U + (size_t)fc * 4U;
  }

  size_t total_len = 4U + payload_len + 2U;
  if (total_len > capacity || payload_len > 0xFFFFU) {
    return -1;
  }

  buffer[0] = MESH_BIN_SYNC0;
  buffer[1] = MESH_BIN_SYNC1;
  tel_write_u16_le(buffer + 2, (uint16_t)payload_len);

  uint8_t *p = buffer + 4;
  p[0] = MESH_BIN_VER_TELEMETRY;
  p[1] = flags;
  p[2] = (uint8_t)mesh_level;
  p[3] = bat_percent;
  memcpy(p + 4, mac, 6);
  p[10] = data->version[0];
  p[11] = data->version[1];
  p[12] = data->version[2];
  p[13] = err_count;
  tel_write_u32_le(p + 14, sequence);
  tel_write_u32_le(p + 18, epoch_s);
  p[22] = valid_ports;
  p[23] = 0;

  size_t off = MESH_BIN_V2_HDR_LEN;
  for (uint8_t i = 0; i < err_count; i++) {
    tel_write_u16_le(p + off, errors[i]);
    off += 2U;
  }

  for (size_t i = 0; i < entry_count; i++) {
    if (!entries[i].valid) {
      continue;
    }
    uint8_t fc = entries[i].field_count > 5U ? 5U : entries[i].field_count;
    p[off++] = (uint8_t)(entries[i].port + 1);
    p[off++] = (uint8_t)entries[i].type;
    p[off++] = fc;
    for (uint8_t f = 0; f < fc; f++) {
      tel_write_f32_le(p + off, entries[i].values[f]);
      off += 4U;
    }
  }

  uint16_t crc = mesh_highrate_crc16(buffer, 4U + payload_len);
  tel_write_u16_le(buffer + 4U + payload_len, crc);
  return (int)total_len;
}

int mesh_telemetry_build_root_status_binary(
    uint8_t *buffer, size_t capacity, DataManager_t *data, uint8_t wifi_channel,
    uint8_t connected_nodes, uint8_t uart_queue_used, uint8_t uart_queue_total,
    uint32_t uptime_s, uint32_t rx_frames, uint32_t queued_frames,
    uint32_t dropped_frames, uint32_t free_heap_kb) {
  if (buffer == NULL || data == NULL || capacity < (MESH_BIN_V3_HDR_LEN + 6U)) {
    return -1;
  }

  uint8_t mac[6] = {0};
  (void)esp_read_mac(mac, ESP_MAC_WIFI_STA);

  uint8_t bat_percent = data->objectInfo.batteryInfo.levelPercent;
  if (bat_percent > 100U) {
    bat_percent = 100U;
  }
  uint8_t flags = data->objectInfo.batteryInfo.is_charging ? 0x01U : 0x00U;

  uint16_t errors[8];
  uint8_t err_count = 0;
  for (size_t i = 0; i < DATA_MANAGER_ERROR_CAPACITY && err_count < 8U; i++) {
    if (data->error_code[i] != MRS_OK) {
      errors[err_count++] = data->error_code[i];
    }
  }

  size_t payload_len = MESH_BIN_V3_HDR_LEN + (size_t)err_count * 2U;
  size_t total_len = 4U + payload_len + 2U;
  if (total_len > capacity) {
    return -1;
  }

  buffer[0] = MESH_BIN_SYNC0;
  buffer[1] = MESH_BIN_SYNC1;
  tel_write_u16_le(buffer + 2, (uint16_t)payload_len);

  uint8_t *p = buffer + 4;
  p[0] = MESH_BIN_VER_ROOT_STATUS;
  p[1] = flags;
  p[2] = wifi_channel;
  p[3] = bat_percent;
  memcpy(p + 4, mac, 6);
  p[10] = data->version[0];
  p[11] = data->version[1];
  p[12] = data->version[2];
  p[13] = err_count;
  p[14] = connected_nodes;
  p[15] = uart_queue_used;
  p[16] = uart_queue_total;
  p[17] = 0;
  tel_write_u32_le(p + 18, uptime_s);
  tel_write_u32_le(p + 22, rx_frames);
  tel_write_u32_le(p + 26, queued_frames);
  tel_write_u32_le(p + 30, dropped_frames);
  tel_write_u32_le(p + 34, free_heap_kb);

  size_t off = MESH_BIN_V3_HDR_LEN;
  for (uint8_t i = 0; i < err_count; i++) {
    tel_write_u16_le(p + off, errors[i]);
    off += 2U;
  }

  uint16_t crc = mesh_highrate_crc16(buffer, 4U + payload_len);
  tel_write_u16_le(buffer + 4U + payload_len, crc);
  return (int)total_len;
}

int mesh_telemetry_build_sensor_v4_float(
    uint8_t *buffer, size_t capacity, uint8_t port, uint8_t sensor_type,
    uint8_t field_count, const float *values, uint16_t rate_hz,
    uint32_t sequence) {
  if (buffer == NULL || values == NULL || field_count == 0U ||
      field_count > 5U) {
    return -1;
  }

  size_t payload_len = MESH_BIN_V4_HDR_LEN + (size_t)field_count * 4U;
  size_t total_len = 4U + payload_len + 2U;
  if (total_len > capacity) {
    return -1;
  }

  uint8_t mac[6] = {0};
  (void)esp_read_mac(mac, ESP_MAC_WIFI_STA);

  int mesh_level = effective_telemetry_mesh_level();
  if (mesh_level < 0) {
    mesh_level = 0;
  } else if (mesh_level > 255) {
    mesh_level = 255;
  }

  uint64_t t0_ms = TimeManager_GetEpochTimeMs();
  if (t0_ms < 1577836800000ULL) {
    struct timeval tv;
    if (gettimeofday(&tv, NULL) == 0 && tv.tv_sec >= 1577836800) {
      t0_ms = (uint64_t)tv.tv_sec * 1000ULL + (uint64_t)(tv.tv_usec / 1000ULL);
    }
  }

  uint8_t flags = MESH_V4_FLAG_FMT_FLOAT32;
  if (t0_ms >= 1577836800000ULL) {
    flags |= MESH_V4_FLAG_RTC_VALID;
  }

  buffer[0] = MESH_BIN_SYNC0;
  buffer[1] = MESH_BIN_SYNC1;
  tel_write_u16_le(buffer + 2, (uint16_t)payload_len);

  uint8_t *p = buffer + 4;
  p[0] = MESH_BIN_VER_SENSOR;
  p[1] = flags;
  p[2] = (uint8_t)mesh_level;
  p[3] = port;
  memcpy(p + 4, mac, 6);
  p[10] = sensor_type;
  p[11] = field_count;
  tel_write_u16_le(p + 12, rate_hz > 0U ? rate_hz : 1U);
  tel_write_u16_le(p + 14, 1U); /* scale=1 for float32 */
  tel_write_u16_le(p + 16, 1U); /* sample_count=1 */
  tel_write_u32_le(p + 18, sequence);
  tel_write_u64_le(p + 22, t0_ms);
  tel_write_u16_le(p + 30, 0U); /* peak=0 */

  size_t off = MESH_BIN_V4_HDR_LEN;
  for (uint8_t f = 0; f < field_count; f++) {
    tel_write_f32_le(p + off, values[f]);
    off += 4U;
  }

  uint16_t crc = mesh_highrate_crc16(buffer, 4U + payload_len);
  tel_write_u16_le(buffer + 4U + payload_len, crc);
  return (int)total_len;
}

int mesh_telemetry_build_node_status_v5(
    uint8_t *buffer, size_t capacity, DataManager_t *data, bool rail_5v,
    bool rail_3v3, bool event_triggered, int8_t parent_rssi, uint8_t io_mask,
    uint32_t sequence, uint32_t uptime_s, uint32_t free_heap_kb) {
  if (buffer == NULL || data == NULL || capacity < (MESH_BIN_V5_HDR_LEN + 6U)) {
    return -1;
  }

  uint8_t mac[6] = {0};
  (void)esp_read_mac(mac, ESP_MAC_WIFI_STA);

  uint8_t bat_percent = data->objectInfo.batteryInfo.levelPercent;
  if (bat_percent > 100U) {
    bat_percent = 100U;
  }

  uint32_t epoch_s = TimeManager_GetEpochTime();
  if (epoch_s == 0) {
    time_t now = time(NULL);
    if (now >= 1577836800) {
      epoch_s = (uint32_t)now;
    }
  }

  uint8_t flags = 0;
  if (data->objectInfo.batteryInfo.is_charging) {
    flags |= MESH_V5_FLAG_CHARGING;
  }
  if (epoch_s >= 1577836800U) {
    flags |= MESH_V5_FLAG_RTC_VALID;
  }
  if (rail_5v) {
    flags |= MESH_V5_FLAG_RAIL_5V;
  }
  if (rail_3v3) {
    flags |= MESH_V5_FLAG_RAIL_3V3;
  }
  if (event_triggered) {
    flags |= MESH_V5_FLAG_EVENT;
  }
  if (TimeManager_IsPpsEnabled()) {
    flags |= MESH_V5_FLAG_PPS_ENABLED;
  }
  if (TimeManager_IsPpsActive()) {
    flags |= MESH_V5_FLAG_PPS_ACTIVE;
  }

  int mesh_level = effective_telemetry_mesh_level();
  if (mesh_level < 0) {
    mesh_level = 0;
  } else if (mesh_level > 255) {
    mesh_level = 255;
  }

  uint16_t errors[8];
  uint8_t err_count = 0;
  for (size_t i = 0; i < DATA_MANAGER_ERROR_CAPACITY && err_count < 8U; i++) {
    if (data->error_code[i] != MRS_OK) {
      errors[err_count++] = data->error_code[i];
    }
  }

  size_t payload_len = MESH_BIN_V5_HDR_LEN + (size_t)err_count * 2U;
  size_t total_len = 4U + payload_len + 2U;
  if (total_len > capacity) {
    return -1;
  }

  buffer[0] = MESH_BIN_SYNC0;
  buffer[1] = MESH_BIN_SYNC1;
  tel_write_u16_le(buffer + 2, (uint16_t)payload_len);

  uint8_t *p = buffer + 4;
  p[0] = MESH_BIN_VER_NODE_STATUS;
  p[1] = flags;
  p[2] = (uint8_t)mesh_level;
  p[3] = bat_percent;
  memcpy(p + 4, mac, 6);
  p[10] = data->version[0];
  p[11] = data->version[1];
  p[12] = data->version[2];
  p[13] = err_count;
  p[14] = (uint8_t)parent_rssi;
  p[15] = io_mask;
  uint16_t free_heap_kb_u16 = (free_heap_kb > 65535U) ? 65535U : (uint16_t)free_heap_kb;
  uint8_t ram_used_pct = SystemPerformance_GetLatestRamPercent();
  uint8_t cpu_load_pct = SystemPerformance_GetLatestCpuPercent();

  tel_write_u32_le(p + 16, sequence);
  tel_write_u32_le(p + 20, uptime_s);
  /* Bytes 24..27 pack u16 free_heap_kb + u8 ram_used_pct + u8 cpu_load_pct
   * inside the fixed 28-byte MSBIN v5 header (zero wire overhead, no Gateway changes). */
  tel_write_u16_le(p + 24, free_heap_kb_u16);
  p[26] = ram_used_pct;
  p[27] = cpu_load_pct;

  size_t off = MESH_BIN_V5_HDR_LEN;
  for (uint8_t i = 0; i < err_count; i++) {
    tel_write_u16_le(p + off, errors[i]);
    off += 2U;
  }

  uint16_t crc = mesh_highrate_crc16(buffer, 4U + payload_len);
  tel_write_u16_le(buffer + 4U + payload_len, crc);
  return (int)total_len;
}

void mesh_telemetry_extract_origin(const uint8_t *frame, size_t length,
                                   char *mac, size_t mac_capacity,
                                   uint32_t *sequence, int *level) {
  if (mac != NULL && mac_capacity > 0) {
    mac[0] = '\0';
  }
  if (sequence != NULL) {
    *sequence = 0;
  }
  if (level != NULL) {
    *level = -1;
  }
  if (frame == NULL || length == 0) {
    return;
  }

  char json[MESH_TELEMETRY_FRAME_SIZE + 1];
  size_t copy_length = length > MESH_TELEMETRY_FRAME_SIZE
                           ? MESH_TELEMETRY_FRAME_SIZE
                           : length;
  memcpy(json, frame, copy_length);
  json[copy_length] = '\0';

  const char *mac_key = "\"M\":\"";
  char *position = strstr(json, mac_key);
  if (position != NULL && mac != NULL && mac_capacity > 0) {
    position += strlen(mac_key);
    size_t i = 0;
    while (position[i] != '\0' && position[i] != '"' &&
           i + 1 < mac_capacity) {
      mac[i] = position[i];
      i++;
    }
    mac[i] = '\0';
  }

  position = strstr(json, "\"seq\":");
  if (position != NULL && sequence != NULL) {
    *sequence = (uint32_t)strtoul(position + strlen("\"seq\":"), NULL, 10);
  }

  position = strstr(json, "\"n\":");
  if (position != NULL && level != NULL) {
    *level = (int)strtol(position + strlen("\"n\":"), NULL, 10);
  }
}
