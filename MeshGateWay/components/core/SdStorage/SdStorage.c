#include "SdStorage.h"

#include "SD_Card.h"
#include "esp_app_desc.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "mbedtls/base64.h"
#include "nvs.h"
#include "nvs_flash.h"
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

static const char *TAG = "sd_storage";

#define GW_SD_FRAME_MAX_LEN 900U
#define GW_SD_QUEUE_DEPTH 20
#define GW_SD_FLUSH_BYTES_THRESH 4096U
#define GW_SD_FLUSH_INTERVAL_MS 2000U
#define GW_SD_SPACE_CHECK_BYTES (512U * 1024U)
#define GW_SD_SPACE_REFRESH_MS 15000U
#define GW_SD_MAX_DATA_FILE_BYTES (50U * 1024U * 1024U)
#define GW_SD_FREE_LOW_PCT 10U
#define GW_SD_FREE_STOP_PCT 2U
#define GW_SD_REPLAY_INTERVAL_MS 125U
#define GW_SD_IO_ERR_LIMIT 3U

#define GW_SD_REPLAY_POS_FILE MOUNT_POINT "/replay.pos"
#define GW_SD_NVS_NS "gw_sd"
#define GW_SD_NVS_BOOT "boot_cnt"
#define GW_SD_NVS_LAST_SESS "last_sess"

typedef struct {
  uint16_t len;
  uint8_t status_flag;
  uint8_t data[GW_SD_FRAME_MAX_LEN];
} gw_sd_item_t;

static volatile gw_sd_state_t s_state = GW_SD_STATE_ERROR;
static volatile bool s_ready = false;
static volatile bool s_accepting = false;
static bool s_task_started = false;
static QueueHandle_t s_queue = NULL;
static SemaphoreHandle_t s_mutex = NULL;
static dm_ws_t *s_ws_state = NULL;
static gw_sd_replay_send_fn s_replay_fn = NULL;
static void *s_replay_ctx = NULL;

static char s_cur_day[12] = "";
static char s_cur_hour[4] = "";
static uint8_t s_cur_part = 1;
static uint32_t s_cur_data_bytes = 0;
static uint32_t s_session_bytes = 0;
static FILE *s_data_fp = NULL;
static FILE *s_retry_fp = NULL;
static int s_dl_fd = -1;
static char s_dl_path[112] = "";
static uint32_t s_dl_fsize = 0;
static TickType_t s_dl_last_tick = 0;
static uint32_t s_unflushed_bytes = 0;
static uint32_t s_written_since_space = 0;
static TickType_t s_last_flush_tick = 0;
static bool s_low_event_logged = false;
static bool s_full_event_logged = false;
static bool s_error_logged = false;
static bool s_unclean_checked = false;
#define GW_SD_AUTO_PROBE_INTERVAL_MS (15000U)

static bool s_in_outage = false;
static char s_outage_start_iso[24] = "";
static int64_t s_outage_start_us = 0;
static uint32_t s_outage_frames = 0;

static gw_sd_outage_cb_t s_outage_cb = NULL;
static void *s_outage_cb_ctx = NULL;
static volatile uint32_t s_cached_total_kb = 0;
static volatile uint32_t s_cached_free_kb = 0;
static volatile uint8_t s_cached_used_pct = 0;
static volatile bool s_replaying = false;
static volatile uint32_t s_boot_cnt = 1;
static volatile uint32_t s_outage_count = 0;
static volatile uint32_t s_replayed_frames = 0;
static bool s_boot_cnt_loaded = false;

static void ensure_mutex(void) {
  if (s_mutex == NULL) {
    s_mutex = xSemaphoreCreateMutex();
  }
}

static uint16_t gw_sd_crc16(const uint8_t *data, size_t len) {
  uint16_t crc = 0xFFFFU;
  for (size_t i = 0; i < len; i++) {
    crc ^= (uint16_t)data[i] << 8;
    for (int b = 0; b < 8; b++) {
      if (crc & 0x8000U) {
        crc = (uint16_t)((crc << 1) ^ 0x1021U);
      } else {
        crc <<= 1;
      }
    }
  }
  return crc;
}

static const char *get_reset_reason_str(void) {
  switch (esp_reset_reason()) {
  case ESP_RST_POWERON:
    return "POWERON";
  case ESP_RST_SW:
    return "SW_RST";
  case ESP_RST_PANIC:
    return "PANIC";
  case ESP_RST_INT_WDT:
  case ESP_RST_TASK_WDT:
  case ESP_RST_WDT:
    return "WDT_RST";
  case ESP_RST_BROWNOUT:
    return "BROWNOUT";
  default:
    return "OTHER";
  }
}

const char *sd_storage_state_to_str(gw_sd_state_t state) {
  switch (state) {
  case GW_SD_STATE_MOUNTED:
    return "mounted";
  case GW_SD_STATE_LOW:
    return "low";
  case GW_SD_STATE_FULL:
    return "full";
  case GW_SD_STATE_EJECTED:
    return "ejected";
  default:
    return "error";
  }
}

static void load_and_inc_boot_cnt(void) {
  if (s_boot_cnt_loaded) return;
  s_boot_cnt_loaded = true;
  uint32_t cnt = 0;
  nvs_handle_t h;
  if (nvs_open(GW_SD_NVS_NS, NVS_READWRITE, &h) == ESP_OK) {
    (void)nvs_get_u32(h, GW_SD_NVS_BOOT, &cnt);
    cnt++;
    if (cnt == 0U || cnt > 9999U) cnt = 1U;
    (void)nvs_set_u32(h, GW_SD_NVS_BOOT, cnt);
    (void)nvs_commit(h);
    nvs_close(h);
  } else {
    cnt = 1U;
  }
  s_boot_cnt = cnt;
}

static void save_last_session_nvs(const char *rel) {
  if (rel == NULL || rel[0] == '\0') return;
  nvs_handle_t h;
  if (nvs_open(GW_SD_NVS_NS, NVS_READWRITE, &h) == ESP_OK) {
    (void)nvs_set_str(h, GW_SD_NVS_LAST_SESS, rel);
    (void)nvs_commit(h);
    nvs_close(h);
  }
}

static bool load_last_session_nvs(char *out, size_t out_sz) {
  if (out == NULL || out_sz == 0) return false;
  out[0] = '\0';
  nvs_handle_t h;
  if (nvs_open(GW_SD_NVS_NS, NVS_READONLY, &h) != ESP_OK) return false;
  size_t len = out_sz;
  esp_err_t err = nvs_get_str(h, GW_SD_NVS_LAST_SESS, out, &len);
  nvs_close(h);
  return (err == ESP_OK && out[0] != '\0');
}

static bool is_digits_n(const char *s, size_t n) {
  if (s == NULL || strlen(s) != n) return false;
  for (size_t i = 0; i < n; i++) {
    if (!isdigit((unsigned char)s[i])) return false;
  }
  return true;
}

static bool is_iso_date_folder(const char *name) {
  if (name == NULL || strlen(name) != 10) return false;
  if (name[4] != '-' || name[7] != '-') return false;
  for (int i = 0; i < 10; i++) {
    if (i == 4 || i == 7) continue;
    if (!isdigit((unsigned char)name[i])) return false;
  }
  return true;
}

static bool is_data_root_folder(const char *name) {
  if (name == NULL) return false;
  if (is_iso_date_folder(name) || is_digits_n(name, 8)) return true;
  if (strlen(name) == 8 && strncasecmp(name, "BOOT", 4) == 0 &&
      is_digits_n(name + 4, 4)) {
    return true;
  }
  return false;
}

static void get_now_day_hour_iso(char day_out[12], char hour_out[4], char iso_out[24]) {
  struct tm tmv = {0};
  time_t now = time(NULL);
  if (now >= 1577836800 && localtime_r(&now, &tmv) != NULL &&
      (tmv.tm_year + 1900) >= 2024 && (tmv.tm_year + 1900) <= 2099) {
    strftime(day_out, 12, "%Y-%m-%d", &tmv);
    strftime(hour_out, 4, "%H", &tmv);
    if (iso_out != NULL) {
      strftime(iso_out, 24, "%Y-%m-%dT%H:%M:%S", &tmv);
    }
  } else {
    snprintf(day_out, 12, "BOOT%04" PRIu32, (uint32_t)(s_boot_cnt % 10000U));
    snprintf(hour_out, 4, "00");
    if (iso_out != NULL) {
      snprintf(iso_out, 24, "BOOT%04" PRIu32 "+%" PRIu32 "s",
               (uint32_t)(s_boot_cnt % 10000U),
               (uint32_t)(esp_timer_get_time() / 1000000LL));
    }
  }
}

static void ensure_dir_exists(const char *path) {
  struct stat st;
  if (stat(path, &st) != 0) {
    (void)mkdir(path, 0775);
  }
}

static void format_data_filename(uint8_t part, char out[20]) {
  if (part <= 1U) {
    snprintf(out, 20, "DATA.MSB");
  } else {
    snprintf(out, 20, "DATA_%02u.MSB", (unsigned)part);
  }
}

static void get_gw_mac_str(char out[18]) {
  uint8_t mac[6] = {0};
  if (esp_read_mac(mac, ESP_MAC_WIFI_STA) == ESP_OK) {
    snprintf(out, 18, "%02X:%02X:%02X:%02X:%02X:%02X",
             mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  } else {
    snprintf(out, 18, "00:00:00:00:00:00");
  }
}

static void append_session_jsonl_locked(const char *json_line) {
  if (!s_ready || s_cur_day[0] == '\0' || s_cur_hour[0] == '\0' ||
      json_line == NULL) {
    return;
  }
  char path[96];
  snprintf(path, sizeof(path), MOUNT_POINT "/%.10s/%.2s/SESSION.JSONL",
           s_cur_day, s_cur_hour);
  FILE *f = fopen(path, "a");
  if (f == NULL) {
    ESP_LOGW(TAG, "Failed to open %s (errno=%d)", path, errno);
    return;
  }
  fprintf(f, "%s\n", json_line);
  fflush(f);
  (void)fsync(fileno(f));
  fclose(f);
}

static bool check_prev_session_clean_locked(char prev_dir_out[24]) {
  prev_dir_out[0] = '\0';
  if (!load_last_session_nvs(prev_dir_out, 24)) return true;
  char path[96];
  snprintf(path, sizeof(path), MOUNT_POINT "/%s/SESSION.JSONL", prev_dir_out);
  FILE *f = fopen(path, "rb");
  if (f == NULL) return true;
  if (fseek(f, 0, SEEK_END) != 0) {
    fclose(f);
    return true;
  }
  long sz = ftell(f);
  (void)fseek(f, (sz > 256) ? (sz - 256) : 0, SEEK_SET);
  char tail[257] = {0};
  size_t rd = fread(tail, 1, 256, f);
  tail[rd] = '\0';
  fclose(f);
  return (strstr(tail, "\"closed_cleanly\":true") != NULL);
}

static void write_session_start_locked(void) {
  char d[12], h[4], iso[24];
  get_now_day_hour_iso(d, h, iso);

  if (!s_unclean_checked) {
    s_unclean_checked = true;
    char prev_dir[24] = "";
    if (!check_prev_session_clean_locked(prev_dir) && prev_dir[0] != '\0') {
      char rec[160];
      snprintf(rec, sizeof(rec),
               "{\"ev\":\"prev_unclean_shutdown\",\"prev\":\"%s\",\"recovered\":true,\"ts\":\"%s\"}",
               prev_dir, iso);
      append_session_jsonl_locked(rec);
    }
  }

  char mac[18];
  get_gw_mac_str(mac);
  const esp_app_desc_t *desc = esp_app_get_description();
  const char *fw = (desc != NULL) ? desc->version : "0.0.1";

  char line[224];
  snprintf(line, sizeof(line),
           "{\"ev\":\"session_start\",\"role\":\"gateway\",\"mac\":\"%s\",\"fw\":\"%s\","
           "\"boot\":%" PRIu32 ",\"rst\":\"%s\",\"ts\":\"%s\"}",
           mac, fw, (uint32_t)s_boot_cnt, get_reset_reason_str(), iso);
  append_session_jsonl_locked(line);

  char rel[24];
  snprintf(rel, sizeof(rel), "%.10s/%.2s", s_cur_day, s_cur_hour);
  save_last_session_nvs(rel);
}

static void write_session_end_locked(const char *reason) {
  if (!s_ready || s_cur_day[0] == '\0' || s_cur_hour[0] == '\0') return;
  char d[12], h[4], iso[24];
  get_now_day_hour_iso(d, h, iso);
  char line[192];
  snprintf(line, sizeof(line),
           "{\"ev\":\"session_end\",\"reason\":\"%s\",\"closed_cleanly\":true,"
           "\"bytes\":%" PRIu32 ",\"ts\":\"%s\"}",
           reason ? reason : "close", s_session_bytes, iso);
  append_session_jsonl_locked(line);
}

static bool flush_active_files_locked(void) {
  bool ok = true;
  if (s_data_fp != NULL) {
    if (fflush(s_data_fp) != 0 || fsync(fileno(s_data_fp)) != 0) ok = false;
  }
  if (s_retry_fp != NULL) {
    if (fflush(s_retry_fp) != 0 || fsync(fileno(s_retry_fp)) != 0) ok = false;
  }
  s_unflushed_bytes = 0;
  s_last_flush_tick = xTaskGetTickCount();
  return ok;
}

static void close_dl_fd_locked(void) {
  if (s_dl_fd >= 0) {
    close(s_dl_fd);
    s_dl_fd = -1;
  }
  s_dl_path[0] = '\0';
  s_dl_fsize = 0;
}

static void close_active_files_locked(bool write_end, const char *reason) {
  close_dl_fd_locked();
  if (s_data_fp != NULL) {
    fflush(s_data_fp);
    (void)fsync(fileno(s_data_fp));
    fclose(s_data_fp);
    s_data_fp = NULL;
  }
  if (s_retry_fp != NULL) {
    fflush(s_retry_fp);
    (void)fsync(fileno(s_retry_fp));
    fclose(s_retry_fp);
    s_retry_fp = NULL;
  }
  s_unflushed_bytes = 0;
  if (write_end && s_cur_day[0] != '\0') {
    write_session_end_locked(reason);
  }
}

static void close_active_files_no_sync_locked(void) {
  close_dl_fd_locked();
  if (s_data_fp != NULL) {
    fclose(s_data_fp);
    s_data_fp = NULL;
  }
  if (s_retry_fp != NULL) {
    fclose(s_retry_fp);
    s_retry_fp = NULL;
  }
  s_unflushed_bytes = 0;
}

static void update_cached_sd_space(uint32_t total_kb, uint32_t free_kb) {
  s_cached_total_kb = total_kb;
  s_cached_free_kb = free_kb;
  if (total_kb > 0U) {
    uint32_t used_kb = (total_kb > free_kb) ? (total_kb - free_kb) : 0U;
    uint32_t pct = (used_kb * 100U) / total_kb;
    s_cached_used_pct = (pct > 100U) ? 100U : (uint8_t)pct;
  } else {
    s_cached_used_pct = 0U;
  }
}

static bool refresh_space_and_state_locked(void) {
  uint32_t total_kb = 0, free_kb = 0;
  if (getSD_CardSpaceKB(&total_kb, &free_kb) != ESP_OK || total_kb == 0U) {
    update_cached_sd_space(0U, 0U);
    return false;
  }
  update_cached_sd_space(total_kb, free_kb);

  uint32_t free_pct = (free_kb * 100U) / total_kb;
  gw_sd_state_t next = GW_SD_STATE_MOUNTED;
  if (free_pct < GW_SD_FREE_STOP_PCT) {
    next = GW_SD_STATE_FULL;
  } else if (free_pct < GW_SD_FREE_LOW_PCT) {
    next = GW_SD_STATE_LOW;
  }

  s_state = next;
  s_accepting = (s_ready && next != GW_SD_STATE_FULL);

  char d[12], h[4], iso[24];
  get_now_day_hour_iso(d, h, iso);
  if (next == GW_SD_STATE_LOW && !s_low_event_logged) {
    s_low_event_logged = true;
    char line[128];
    snprintf(line, sizeof(line),
             "{\"ev\":\"sd_low\",\"free_pct\":%" PRIu32 ",\"free_mb\":%" PRIu32 ",\"ts\":\"%s\"}",
             free_pct, free_kb / 1024U, iso);
    append_session_jsonl_locked(line);
    ESP_LOGW(TAG, "Gateway SD low space: %" PRIu32 "%% free", free_pct);
  } else if (next == GW_SD_STATE_FULL && !s_full_event_logged) {
    s_full_event_logged = true;
    char line[128];
    snprintf(line, sizeof(line),
             "{\"ev\":\"sd_full\",\"free_pct\":%" PRIu32 ",\"free_mb\":%" PRIu32 ",\"ts\":\"%s\"}",
             free_pct, free_kb / 1024U, iso);
    append_session_jsonl_locked(line);
    close_active_files_locked(true, "sd_full");
    ESP_LOGW(TAG, "Gateway SD full (<%u%% free) -> logging paused, old data kept",
             (unsigned)GW_SD_FREE_STOP_PCT);
  }
  return true;
}

static bool open_data_file_part_locked(void) {
  char fname[20];
  format_data_filename(s_cur_part, fname);
  char file_path[112];
  snprintf(file_path, sizeof(file_path), MOUNT_POINT "/%.10s/%.2s/%s",
           s_cur_day, s_cur_hour, fname);

  struct stat st;
  s_cur_data_bytes = (stat(file_path, &st) == 0 && st.st_size > 0) ? (uint32_t)st.st_size : 0U;
  while (s_cur_data_bytes >= GW_SD_MAX_DATA_FILE_BYTES && s_cur_part < 99U) {
    s_cur_part++;
    format_data_filename(s_cur_part, fname);
    snprintf(file_path, sizeof(file_path), MOUNT_POINT "/%.10s/%.2s/%s",
             s_cur_day, s_cur_hour, fname);
    s_cur_data_bytes = (stat(file_path, &st) == 0 && st.st_size > 0) ? (uint32_t)st.st_size : 0U;
  }

  s_data_fp = fopen(file_path, "ab");
  if (s_data_fp == NULL) {
    ESP_LOGW(TAG, "Failed to open %s (errno=%d)", file_path, errno);
    return false;
  }
  (void)setvbuf(s_data_fp, NULL, _IOFBF, 512);
  return true;
}

static bool ensure_active_hour_open_locked(void) {
  if (!s_ready || s_state == GW_SD_STATE_FULL || s_state == GW_SD_STATE_EJECTED) {
    return false;
  }

  char day[12] = "";
  char hour[4] = "";
  get_now_day_hour_iso(day, hour, NULL);

  if (s_data_fp != NULL && strcmp(day, s_cur_day) == 0 &&
      strcmp(hour, s_cur_hour) == 0) {
    if (s_cur_data_bytes >= GW_SD_MAX_DATA_FILE_BYTES && s_cur_part < 99U) {
      fflush(s_data_fp);
      (void)fsync(fileno(s_data_fp));
      fclose(s_data_fp);
      s_data_fp = NULL;
      s_cur_part++;
      char d[12], h[4], iso[24];
      get_now_day_hour_iso(d, h, iso);
      char line[128];
      snprintf(line, sizeof(line),
               "{\"ev\":\"rotate_50mb\",\"part\":%u,\"ts\":\"%s\"}",
               (unsigned)s_cur_part, iso);
      append_session_jsonl_locked(line);
      return open_data_file_part_locked();
    }
    return true;
  }

  close_active_files_locked(s_cur_day[0] != '\0', "hour_rollover");

  snprintf(s_cur_day, sizeof(s_cur_day), "%.10s", day);
  snprintf(s_cur_hour, sizeof(s_cur_hour), "%.2s", hour);
  s_cur_part = 1;
  s_cur_data_bytes = 0;
  s_session_bytes = 0;
  s_low_event_logged = false;
  s_full_event_logged = false;

  if (!refresh_space_and_state_locked() || s_state == GW_SD_STATE_FULL) {
    return false;
  }

  char dir_path[64];
  snprintf(dir_path, sizeof(dir_path), MOUNT_POINT "/%.10s", s_cur_day);
  ensure_dir_exists(dir_path);
  snprintf(dir_path, sizeof(dir_path), MOUNT_POINT "/%.10s/%.2s", s_cur_day, s_cur_hour);
  ensure_dir_exists(dir_path);

  write_session_start_locked();
  return open_data_file_part_locked();
}

static void update_outage_tracker_locked(bool ws_online, bool frame_offline) {
  if (!ws_online) {
    if (!s_in_outage) {
      char d[12], h[4];
      get_now_day_hour_iso(d, h, s_outage_start_iso);
      s_outage_start_us = esp_timer_get_time();
      s_outage_frames = 0;
      s_in_outage = true;
    }
    if (frame_offline) {
      s_outage_frames++;
    }
  } else if (s_in_outage) {
    char d[12], h[4], end_iso[24];
    get_now_day_hour_iso(d, h, end_iso);
    uint32_t dur_s = (uint32_t)((esp_timer_get_time() - s_outage_start_us) / 1000000LL);
    uint32_t buffered = s_outage_frames;
    s_outage_count++;
    char line[220];
    snprintf(line, sizeof(line),
             "{\"ev\":\"outage\",\"reason\":\"SERVER_DISCONNECTED\","
             "\"start\":\"%s\",\"end\":\"%s\",\"dur_s\":%" PRIu32 ",\"frames\":%" PRIu32 "}",
             s_outage_start_iso, end_iso, dur_s, buffered);
    append_session_jsonl_locked(line);
    ESP_LOGI(TAG, "Server outage ended (%s -> %s, %" PRIu32 "s, %" PRIu32 " frames)",
             s_outage_start_iso, end_iso, dur_s, buffered);
    if (s_outage_cb != NULL) {
      s_outage_cb(s_outage_start_iso, end_iso, dur_s, "SERVER_DISCONNECTED",
                  buffered, s_outage_cb_ctx);
    }
    s_in_outage = false;
    s_outage_frames = 0;
  }
}

static bool write_item_to_sd_locked(const gw_sd_item_t *item) {
  if (!ensure_active_hour_open_locked()) {
    return (s_state == GW_SD_STATE_FULL || s_state == GW_SD_STATE_EJECTED);
  }

  uint8_t hdr[4] = {
      item->status_flag,
      0U,
      (uint8_t)(item->len & 0xFFU),
      (uint8_t)((item->len >> 8) & 0xFFU),
  };
  if (fwrite(hdr, 1, sizeof(hdr), s_data_fp) != sizeof(hdr) ||
      fwrite(item->data, 1, item->len, s_data_fp) != item->len) {
    return false;
  }
  uint32_t added = (uint32_t)(sizeof(hdr) + item->len);
  s_unflushed_bytes += added;
  s_written_since_space += added;
  s_cur_data_bytes += added;
  s_session_bytes += added;

  if (item->status_flag != GW_SD_STATUS_LIVE_OK) {
    if (s_retry_fp == NULL) {
      char rpath[96];
      snprintf(rpath, sizeof(rpath), MOUNT_POINT "/%.10s/%.2s/RETRY.MSB",
               s_cur_day, s_cur_hour);
      s_retry_fp = fopen(rpath, "ab");
    }
    if (s_retry_fp != NULL) {
      uint8_t rlen[2] = {
          (uint8_t)(item->len & 0xFFU),
          (uint8_t)((item->len >> 8) & 0xFFU),
      };
      if (fwrite(rlen, 1, 2, s_retry_fp) == 2 &&
          fwrite(item->data, 1, item->len, s_retry_fp) == item->len) {
        uint32_t r_added = (uint32_t)(2U + item->len);
        s_unflushed_bytes += r_added;
        s_written_since_space += r_added;
      } else {
        return false;
      }
    } else {
      return false;
    }
  }
  return true;
}

static void set_msbin_replay_flag(uint8_t *frame, size_t len) {
  if (frame == NULL || len < 10U || frame[0] != 0xAAU || frame[1] != 0x55U) return;
  uint16_t payload_len = (uint16_t)frame[2] | ((uint16_t)frame[3] << 8);
  if ((size_t)payload_len + 6U != len) return;
  uint8_t ver = frame[4];
  if (ver == 4U) {
    frame[5] |= 0x10U;
  } else if (ver == 5U) {
    frame[5] |= 0x20U;
  } else {
    return;
  }
  uint16_t crc = gw_sd_crc16(frame, (size_t)payload_len + 4U);
  frame[4U + payload_len] = (uint8_t)(crc & 0xFFU);
  frame[5U + payload_len] = (uint8_t)((crc >> 8) & 0xFFU);
}

static bool find_oldest_retry_folder_locked(char out_day[12], char out_hour[4],
                                            bool skip_active, bool *io_err_out) {
  if (io_err_out != NULL) *io_err_out = false;
  DIR *root_dir = opendir(MOUNT_POINT);
  if (root_dir == NULL) {
    if (io_err_out != NULL) *io_err_out = true;
    return false;
  }

  char best_day[12] = "";
  char best_hour[4] = "";
  struct dirent *de;
  while ((de = readdir(root_dir)) != NULL) {
    if (!is_data_root_folder(de->d_name)) continue;
    char day_path[64];
    snprintf(day_path, sizeof(day_path), MOUNT_POINT "/%.10s", de->d_name);
    DIR *day_dir = opendir(day_path);
    if (day_dir == NULL) continue;

    struct dirent *he;
    while ((he = readdir(day_dir)) != NULL) {
      if (!is_digits_n(he->d_name, 2)) continue;
      if (skip_active && strcmp(de->d_name, s_cur_day) == 0 &&
          strcmp(he->d_name, s_cur_hour) == 0) {
        continue;
      }
      char rpath[96];
      struct stat st;
      snprintf(rpath, sizeof(rpath), MOUNT_POINT "/%.10s/%.2s/RETRY.MSB",
               de->d_name, he->d_name);
      if (stat(rpath, &st) != 0 || st.st_size == 0) continue;
      if (best_day[0] == '\0' || strcmp(de->d_name, best_day) < 0 ||
          (strcmp(de->d_name, best_day) == 0 && strcmp(he->d_name, best_hour) < 0)) {
        snprintf(best_day, sizeof(best_day), "%.10s", de->d_name);
        snprintf(best_hour, sizeof(best_hour), "%.2s", he->d_name);
      }
    }
    closedir(day_dir);
  }
  closedir(root_dir);

  if (best_day[0] == '\0') return false;
  snprintf(out_day, 12, "%.10s", best_day);
  snprintf(out_hour, 4, "%.2s", best_hour);
  return true;
}

static void save_replay_pos_locked(const char *day, const char *hour, long offset) {
  FILE *f = fopen(GW_SD_REPLAY_POS_FILE, "w");
  if (f != NULL) {
    fprintf(f, "%.10s %.2s %ld\n", day, hour, offset);
    fflush(f);
    (void)fsync(fileno(f));
    fclose(f);
  }
}

static bool load_replay_pos_locked(char day[12], char hour[4], long *offset) {
  FILE *f = fopen(GW_SD_REPLAY_POS_FILE, "r");
  if (f == NULL) return false;
  char d[12] = "";
  char h[4] = "";
  long off = 0;
  bool ok = (fscanf(f, "%10s %2s %ld", d, h, &off) == 3 &&
             is_data_root_folder(d) && is_digits_n(h, 2) && off >= 0);
  fclose(f);
  if (ok) {
    snprintf(day, 12, "%.10s", d);
    snprintf(hour, 4, "%.2s", h);
    *offset = off;
  }
  return ok;
}

static bool replay_step_one_frame_locked(void) {
  if (!s_ready || s_replay_fn == NULL || s_ws_state == NULL ||
      !s_ws_state->connected) {
    s_replaying = false;
    return true;
  }
  if (s_retry_fp != NULL) {
    if (fflush(s_retry_fp) != 0 || fsync(fileno(s_retry_fp)) != 0) {
      s_replaying = false;
      return false;
    }
  }

  char rday[12] = "";
  char rhour[4] = "";
  long offset = 0;
  bool have_pos = load_replay_pos_locked(rday, rhour, &offset);

  char rpath[96];
  struct stat st;
  if (have_pos) {
    snprintf(rpath, sizeof(rpath), MOUNT_POINT "/%.10s/%.2s/RETRY.MSB", rday, rhour);
    if (stat(rpath, &st) != 0 || st.st_size == 0) {
      have_pos = false;
      (void)unlink(GW_SD_REPLAY_POS_FILE);
    }
  }

  if (!have_pos) {
    bool io_err = false;
    if (!find_oldest_retry_folder_locked(rday, rhour, true, &io_err)) {
      if (io_err) {
        s_replaying = false;
        return false;
      }
      if (!find_oldest_retry_folder_locked(rday, rhour, false, &io_err)) {
        s_replaying = false;
        return !io_err;
      }
    }
    offset = 0;
    snprintf(rpath, sizeof(rpath), MOUNT_POINT "/%.10s/%.2s/RETRY.MSB", rday, rhour);
  }

  s_replaying = true;
  bool is_active_retry = (strcmp(rday, s_cur_day) == 0 && strcmp(rhour, s_cur_hour) == 0);
  if (is_active_retry && s_retry_fp != NULL) {
    fflush(s_retry_fp);
    (void)fsync(fileno(s_retry_fp));
    fclose(s_retry_fp);
    s_retry_fp = NULL;
  }

  FILE *f = fopen(rpath, "rb");
  if (f == NULL) {
    s_replaying = false;
    return true;
  }
  if (offset > 0 && fseek(f, offset, SEEK_SET) != 0) {
    fclose(f);
    (void)unlink(GW_SD_REPLAY_POS_FILE);
    s_replaying = false;
    return true;
  }

  uint8_t lbuf[2];
  if (fread(lbuf, 1, 2, f) != 2) {
    fclose(f);
    (void)unlink(rpath);
    (void)unlink(GW_SD_REPLAY_POS_FILE);
    ESP_LOGI(TAG, "Completed Gateway replay of %s/%s/RETRY.MSB", rday, rhour);
    return true;
  }

  uint16_t flen = (uint16_t)lbuf[0] | ((uint16_t)lbuf[1] << 8);
  static uint8_t s_replay_buf[GW_SD_FRAME_MAX_LEN];
  if (flen == 0 || flen > GW_SD_FRAME_MAX_LEN || fread(s_replay_buf, 1, flen, f) != flen) {
    fclose(f);
    (void)unlink(rpath);
    (void)unlink(GW_SD_REPLAY_POS_FILE);
    return true;
  }
  long next_off = ftell(f);
  fclose(f);

  set_msbin_replay_flag(s_replay_buf, flen);
  if (s_replay_fn(s_replay_buf, flen, s_replay_ctx)) {
    save_replay_pos_locked(rday, rhour, next_off);
    s_replayed_frames++;
  }
  return true;
}

static void mark_sd_error_locked(const char *reason) {
  s_accepting = false;
  s_ready = false;
  s_replaying = false;
  s_state = GW_SD_STATE_ERROR;
  s_cur_day[0] = '\0';
  s_cur_hour[0] = '\0';
  update_cached_sd_space(0U, 0U);
  if (s_queue != NULL) {
    xQueueReset(s_queue);
  }
  close_active_files_no_sync_locked();
  deinitSDCard();
  if (!s_error_logged) {
    s_error_logged = true;
    ESP_LOGW(TAG, "Gateway SD unavailable (%s) -> capacity=0; auto-probe every 15s",
             reason ? reason : "error");
  }
}

static bool mount_sd_locked_ex(bool quiet) {
  esp_err_t sd_ret = quiet ? initSDCardQuiet() : initSDCard();
  if (sd_ret != ESP_OK) {
    if (!quiet) {
      mark_sd_error_locked("not detected or mount failed");
    }
    return false;
  }
  s_ready = true;
  s_error_logged = false;
  if (!refresh_space_and_state_locked()) {
    if (!quiet) {
      mark_sd_error_locked("unreadable capacity");
    } else {
      s_ready = false;
      deinitSDCard();
    }
    return false;
  }
  if (s_queue == NULL) {
    s_queue = xQueueCreate(GW_SD_QUEUE_DEPTH, sizeof(gw_sd_item_t));
    if (s_queue == NULL) {
      mark_sd_error_locked("queue alloc failed");
      return false;
    }
  }
  s_cur_day[0] = '\0';
  s_cur_hour[0] = '\0';
  s_cur_part = 1;
  s_cur_data_bytes = 0;
  s_session_bytes = 0;
  s_low_event_logged = false;
  s_full_event_logged = false;
  s_accepting = (s_state != GW_SD_STATE_FULL);
  ESP_LOGI(TAG, "Gateway SD %s (boot=%" PRIu32 ", total=%" PRIu32 "MB, free=%" PRIu32 "MB)",
           quiet ? "auto-mounted" : "mounted",
           (uint32_t)s_boot_cnt, (uint32_t)(s_cached_total_kb / 1024U),
           (uint32_t)(s_cached_free_kb / 1024U));
  return true;
}

static bool mount_sd_locked(void) {
  return mount_sd_locked_ex(false);
}

static void sd_storage_task(void *arg) {
  (void)arg;
  static gw_sd_item_t s_item;
  load_and_inc_boot_cnt();

  if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(3000)) == pdTRUE) {
    (void)mount_sd_locked();
    xSemaphoreGive(s_mutex);
  }

  s_last_flush_tick = xTaskGetTickCount();
  TickType_t last_replay_tick = s_last_flush_tick;
  TickType_t last_space_tick = s_last_flush_tick;
  TickType_t last_probe_tick = s_last_flush_tick;

  for (;;) {
    if (!s_ready) {
      /* Auto-probe every 15s ONLY when in GW_SD_STATE_ERROR (missing/removed card).
       * Never auto-probe when user explicitly Safe-Ejected (GW_SD_STATE_EJECTED). */
      TickType_t now = xTaskGetTickCount();
      if (s_state == GW_SD_STATE_ERROR &&
          (now - last_probe_tick) >= pdMS_TO_TICKS(GW_SD_AUTO_PROBE_INTERVAL_MS)) {
        last_probe_tick = now;
        if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(500)) == pdTRUE) {
          if (!s_ready && s_state == GW_SD_STATE_ERROR) {
            if (mount_sd_locked_ex(true)) {
              s_last_flush_tick = xTaskGetTickCount();
              last_space_tick = s_last_flush_tick;
              last_replay_tick = s_last_flush_tick;
            }
          }
          xSemaphoreGive(s_mutex);
        }
      }
      vTaskDelay(pdMS_TO_TICKS(250));
      continue;
    }

    bool got_item = (s_queue != NULL &&
                     xQueueReceive(s_queue, &s_item, pdMS_TO_TICKS(100)) == pdTRUE);

    if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(500)) != pdTRUE) {
      continue;
    }
    if (!s_ready) {
      xSemaphoreGive(s_mutex);
      continue;
    }

    bool io_failed = false;
    const char *fail_reason = "io";

    if (got_item) {
      bool ws_ok = (s_item.status_flag == GW_SD_STATUS_LIVE_OK);
      update_outage_tracker_locked(ws_ok, !ws_ok);
      if (!write_item_to_sd_locked(&s_item)) {
        io_failed = true;
        fail_reason = "write error";
      }
    } else if (s_ws_state != NULL) {
      update_outage_tracker_locked(s_ws_state->connected, false);
    }

    TickType_t now = xTaskGetTickCount();
    if (s_dl_fd >= 0 && (now - s_dl_last_tick) >= pdMS_TO_TICKS(15000U)) {
      close_dl_fd_locked();
    }
    if (!io_failed &&
        (s_unflushed_bytes >= GW_SD_FLUSH_BYTES_THRESH ||
         (s_unflushed_bytes > 0 &&
          (now - s_last_flush_tick) >= pdMS_TO_TICKS(GW_SD_FLUSH_INTERVAL_MS)))) {
      if (!flush_active_files_locked()) {
        io_failed = true;
        fail_reason = "fsync error";
      }
    }

    if (!io_failed &&
        (s_written_since_space >= GW_SD_SPACE_CHECK_BYTES ||
         (now - last_space_tick) >= pdMS_TO_TICKS(GW_SD_SPACE_REFRESH_MS))) {
      s_written_since_space = 0;
      last_space_tick = now;
      if (!refresh_space_and_state_locked()) {
        io_failed = true;
        fail_reason = "card unreadable";
      }
    }

    if (!io_failed &&
        (now - last_replay_tick) >= pdMS_TO_TICKS(GW_SD_REPLAY_INTERVAL_MS)) {
      last_replay_tick = now;
      if (!replay_step_one_frame_locked()) {
        io_failed = true;
        fail_reason = "card removed";
      }
    }

    if (io_failed) {
      mark_sd_error_locked(fail_reason);
      last_probe_tick = xTaskGetTickCount();
      xSemaphoreGive(s_mutex);
      continue;
    }

    xSemaphoreGive(s_mutex);
  }
}

void sd_storage_start(dm_ws_t *ws_state, gw_sd_replay_send_fn replay_fn, void *replay_ctx) {
  ensure_mutex();
  s_ws_state = ws_state;
  s_replay_fn = replay_fn;
  s_replay_ctx = replay_ctx;
  if (s_task_started) return;

  s_ready = false;
  s_accepting = false;
  s_replaying = false;
  s_state = GW_SD_STATE_ERROR;
  update_cached_sd_space(0U, 0U);
  if (xTaskCreatePinnedToCore(sd_storage_task, "sd_storage", 6144, NULL, 2, NULL, 0) == pdPASS) {
    s_task_started = true;
  } else {
    ESP_LOGE(TAG, "Failed to create Gateway SD storage task");
  }
}

void sd_storage_set_outage_cb(gw_sd_outage_cb_t cb, void *context) {
  s_outage_cb = cb;
  s_outage_cb_ctx = context;
}

void sd_storage_get_status(gw_sd_status_t *out) {
  if (out == NULL) return;
  memset(out, 0, sizeof(*out));
  out->state = s_state;
  out->mounted = s_ready;
  out->total_kb = s_cached_total_kb;
  out->free_kb = s_cached_free_kb;
  out->used_pct = s_cached_used_pct;
  out->replaying = s_replaying;
  out->boot_cnt = s_boot_cnt;
  out->outage_count = s_outage_count;
  out->replayed_frames = s_replayed_frames;
  if (s_cur_day[0] != '\0' && s_cur_hour[0] != '\0') {
    snprintf(out->cur_dir, sizeof(out->cur_dir), "%.10s/%.2s", s_cur_day, s_cur_hour);
    format_data_filename(s_cur_part, out->cur_file);
  }
}

bool sd_storage_is_ready(void) { return s_ready; }

bool sd_storage_enqueue_frame(const uint8_t *frame, size_t len, bool ws_connected) {
  if (!s_accepting || !s_ready || s_queue == NULL || frame == NULL ||
      len < 10U || len > GW_SD_FRAME_MAX_LEN) {
    return false;
  }
  if (frame[0] != 0xAAU || frame[1] != 0x55U) return false;
  if ((frame[4] == 1U || frame[4] == 4U) && (frame[5] & 0x01U) != 0U) return false;

  gw_sd_item_t item;
  item.len = (uint16_t)len;
  item.status_flag = ws_connected ? GW_SD_STATUS_LIVE_OK : GW_SD_STATUS_LOST_SERVER;
  memcpy(item.data, frame, len);
  return xQueueSend(s_queue, &item, 0) == pdTRUE;
}

esp_err_t sd_storage_safe_eject(void) {
  ensure_mutex();
  s_accepting = false;
  if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(3000)) != pdTRUE) {
    return ESP_ERR_TIMEOUT;
  }

  if (s_ready) {
    if (s_queue != NULL) {
      static gw_sd_item_t drain_item;
      while (xQueueReceive(s_queue, &drain_item, 0) == pdTRUE) {
        (void)write_item_to_sd_locked(&drain_item);
      }
    }
    close_active_files_locked(true, "safe_eject");
    deinitSDCard();
    s_ready = false;
  }

  s_replaying = false;
  s_cur_day[0] = '\0';
  s_cur_hour[0] = '\0';
  s_cur_part = 1;
  s_cur_data_bytes = 0;
  s_session_bytes = 0;
  s_state = GW_SD_STATE_EJECTED;
  update_cached_sd_space(0U, 0U);
  ESP_LOGI(TAG, "Gateway SD safely unmounted (all queued data flushed)");
  xSemaphoreGive(s_mutex);
  return ESP_OK;
}

esp_err_t sd_storage_remount(void) {
  ensure_mutex();
  if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(3000)) != pdTRUE) {
    return ESP_ERR_TIMEOUT;
  }
  if (s_ready) {
    (void)refresh_space_and_state_locked();
    xSemaphoreGive(s_mutex);
    return ESP_OK;
  }
  bool ok = mount_sd_locked();
  xSemaphoreGive(s_mutex);
  return ok ? ESP_OK : ESP_FAIL;
}

static uint32_t remove_dir_recursive_locked(const char *dir_path) {
  uint32_t removed = 0;
  DIR *d = opendir(dir_path);
  if (d == NULL) return 0;
  struct dirent *ent;
  while ((ent = readdir(d)) != NULL) {
    if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) continue;
    char child[160];
    int cn = snprintf(child, sizeof(child), "%.110s/%.46s", dir_path, ent->d_name);
    if (cn <= 0 || (size_t)cn >= sizeof(child)) continue;
    struct stat st;
    if (stat(child, &st) == 0 && S_ISDIR(st.st_mode)) {
      removed += remove_dir_recursive_locked(child);
    } else if (unlink(child) == 0) {
      removed++;
    }
  }
  closedir(d);
  (void)rmdir(dir_path);
  return removed;
}

esp_err_t sd_storage_reset_card(uint32_t *deleted_files_out) {
  if (deleted_files_out) *deleted_files_out = 0;
  ensure_mutex();
  if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(5000)) != pdTRUE) {
    return ESP_ERR_TIMEOUT;
  }
  if (!s_ready) {
    xSemaphoreGive(s_mutex);
    return ESP_ERR_INVALID_STATE;
  }

  s_accepting = false;
  if (s_queue != NULL) xQueueReset(s_queue);
  close_active_files_locked(true, "sd_reset");

  uint32_t deleted = 0;
  DIR *root = opendir(MOUNT_POINT);
  if (root != NULL) {
    struct dirent *de;
    while ((de = readdir(root)) != NULL) {
      if (!is_data_root_folder(de->d_name)) continue;
      char path[80];
      snprintf(path, sizeof(path), MOUNT_POINT "/%.10s", de->d_name);
      deleted += remove_dir_recursive_locked(path);
    }
    closedir(root);
  }
  if (unlink(GW_SD_REPLAY_POS_FILE) == 0) deleted++;

  s_cur_day[0] = '\0';
  s_cur_hour[0] = '\0';
  s_cur_part = 1;
  s_cur_data_bytes = 0;
  s_session_bytes = 0;
  s_outage_count = 0;
  s_replayed_frames = 0;
  s_low_event_logged = false;
  s_full_event_logged = false;

  (void)refresh_space_and_state_locked();
  s_accepting = (s_ready && s_state != GW_SD_STATE_FULL);
  if (deleted_files_out) *deleted_files_out = deleted;
  ESP_LOGI(TAG, "Gateway SD reset completed (deleted %" PRIu32 " files)", deleted);
  xSemaphoreGive(s_mutex);
  return ESP_OK;
}

esp_err_t sd_storage_list_files_json(char *out_buf, size_t out_sz,
                                     int page, int page_size,
                                     bool *has_more_out, int *total_out) {
  if (out_buf == NULL || out_sz < 4) return ESP_ERR_INVALID_ARG;
  if (has_more_out) *has_more_out = false;
  if (total_out) *total_out = 0;
  if (page < 0) page = 0;
  if (page_size <= 0) page_size = 24;

  ensure_mutex();
  if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(3000)) != pdTRUE) {
    return ESP_ERR_TIMEOUT;
  }
  if (!s_ready) {
    snprintf(out_buf, out_sz, "[]");
    xSemaphoreGive(s_mutex);
    return ESP_ERR_INVALID_STATE;
  }

  (void)flush_active_files_locked();

  int skip = page * page_size;
  int total = 0;
  int emitted = 0;
  bool has_more = false;
  size_t pos = 0;
  out_buf[pos++] = '[';

  DIR *root = opendir(MOUNT_POINT);
  if (root != NULL) {
    struct dirent *de;
    while ((de = readdir(root)) != NULL) {
      if (!is_data_root_folder(de->d_name)) continue;
      char dpath[64];
      snprintf(dpath, sizeof(dpath), MOUNT_POINT "/%.10s", de->d_name);
      DIR *dd = opendir(dpath);
      if (dd == NULL) continue;

      struct dirent *he;
      while ((he = readdir(dd)) != NULL) {
        if (!is_digits_n(he->d_name, 2)) continue;
        char hpath[80];
        snprintf(hpath, sizeof(hpath), MOUNT_POINT "/%.10s/%.2s", de->d_name, he->d_name);
        DIR *hd = opendir(hpath);
        if (hd == NULL) continue;

        struct dirent *fe;
        while ((fe = readdir(hd)) != NULL) {
          if (strcmp(fe->d_name, ".") == 0 || strcmp(fe->d_name, "..") == 0) continue;
          char fpath[128];
          int fn = snprintf(fpath, sizeof(fpath), "%.79s/%.46s", hpath, fe->d_name);
          if (fn <= 0 || (size_t)fn >= sizeof(fpath)) continue;
          struct stat st;
          if (stat(fpath, &st) != 0 || S_ISDIR(st.st_mode)) continue;

          if (total >= skip && emitted < page_size) {
            char entry[96];
            int n = snprintf(entry, sizeof(entry), "%s{\"p\":\"%.10s/%.2s/%.46s\",\"s\":%lu}",
                             emitted == 0 ? "" : ",",
                             de->d_name, he->d_name, fe->d_name,
                             (unsigned long)st.st_size);
            if (n > 0 && pos + (size_t)n + 2U < out_sz) {
              memcpy(out_buf + pos, entry, (size_t)n);
              pos += (size_t)n;
              emitted++;
            } else {
              has_more = true;
            }
          } else if (total >= skip + page_size) {
            has_more = true;
          }
          total++;
        }
        closedir(hd);
      }
      closedir(dd);
    }
    closedir(root);
  }

  out_buf[pos++] = ']';
  out_buf[pos] = '\0';
  if (has_more_out) *has_more_out = has_more;
  if (total_out) *total_out = total;

  xSemaphoreGive(s_mutex);
  return ESP_OK;
}

static bool is_safe_rel_path(const char *rel) {
  if (rel == NULL || rel[0] == '\0' || rel[0] == '/' || rel[0] == '\\') return false;
  if (strstr(rel, "..") != NULL) return false;
  return strlen(rel) < 96U;
}

esp_err_t sd_storage_read_chunk_b64(const char *rel_path, uint32_t offset,
                                    uint16_t max_raw_bytes, char *b64_out,
                                    size_t b64_sz, uint32_t *file_size_out,
                                    uint16_t *raw_read_out, bool *eof_out) {
  if (!is_safe_rel_path(rel_path) || b64_out == NULL || b64_sz < 8U) {
    return ESP_ERR_INVALID_ARG;
  }
  if (max_raw_bytes == 0U || max_raw_bytes > 2048U) {
    max_raw_bytes = 2048U;
  }
  if (file_size_out) *file_size_out = 0;
  if (raw_read_out) *raw_read_out = 0;
  if (eof_out) *eof_out = true;
  b64_out[0] = '\0';

  ensure_mutex();
  if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(3000)) != pdTRUE) {
    return ESP_ERR_TIMEOUT;
  }
  if (!s_ready) {
    xSemaphoreGive(s_mutex);
    return ESP_ERR_INVALID_STATE;
  }

  if (offset == 0U) {
    (void)flush_active_files_locked();
  }

  char full_path[112];
  snprintf(full_path, sizeof(full_path), MOUNT_POINT "/%s", rel_path);

  if (s_dl_fd < 0 || strcmp(s_dl_path, full_path) != 0 || offset == 0U) {
    close_dl_fd_locked();
    struct stat st;
    if (stat(full_path, &st) != 0 || S_ISDIR(st.st_mode)) {
      xSemaphoreGive(s_mutex);
      return ESP_ERR_NOT_FOUND;
    }
    s_dl_fsize = (uint32_t)st.st_size;
    if (offset >= s_dl_fsize) {
      if (file_size_out) *file_size_out = s_dl_fsize;
      if (eof_out) *eof_out = true;
      xSemaphoreGive(s_mutex);
      return ESP_OK;
    }
    s_dl_fd = open(full_path, O_RDONLY);
    if (s_dl_fd < 0) {
      xSemaphoreGive(s_mutex);
      return ESP_FAIL;
    }
    strlcpy(s_dl_path, full_path, sizeof(s_dl_path));
  }

  uint32_t fsize = s_dl_fsize;
  if (file_size_out) *file_size_out = fsize;
  s_dl_last_tick = xTaskGetTickCount();

  if (offset >= fsize) {
    close_dl_fd_locked();
    if (eof_out) *eof_out = true;
    xSemaphoreGive(s_mutex);
    return ESP_OK;
  }

  if (lseek(s_dl_fd, (off_t)offset, SEEK_SET) < 0) {
    close_dl_fd_locked();
    xSemaphoreGive(s_mutex);
    return ESP_FAIL;
  }

  static uint8_t s_raw_buf[2048];
  ssize_t rd = read(s_dl_fd, s_raw_buf, max_raw_bytes);
  if (rd < 0) {
    close_dl_fd_locked();
    xSemaphoreGive(s_mutex);
    return ESP_FAIL;
  }

  size_t b64_len = 0;
  if (rd > 0) {
    if (mbedtls_base64_encode((unsigned char *)b64_out, b64_sz, &b64_len,
                              s_raw_buf, (size_t)rd) != 0) {
      b64_out[0] = '\0';
      close_dl_fd_locked();
      xSemaphoreGive(s_mutex);
      return ESP_ERR_NO_MEM;
    }
    b64_out[b64_len] = '\0';
  }

  bool is_eof = (rd == 0) || (offset + (uint32_t)rd >= fsize);
  if (is_eof) {
    close_dl_fd_locked();
  }
  if (raw_read_out) *raw_read_out = (uint16_t)rd;
  if (eof_out) *eof_out = is_eof;

  xSemaphoreGive(s_mutex);
  return ESP_OK;
}
