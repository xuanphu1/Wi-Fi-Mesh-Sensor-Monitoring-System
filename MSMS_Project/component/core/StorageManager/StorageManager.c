#include "StorageManager.h"

#include "SD_Card.h"
#include "TimeManager.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

static const char *TAG = "STORAGE_MANAGER";

#define SD_FRAME_MAX_LEN 900U
#define SD_QUEUE_DEPTH 16
#define SD_FLUSH_BYTES_THRESH 4096U
#define SD_FLUSH_INTERVAL_MS 2000U
#define SD_QUOTA_CHECK_BYTES (1024U * 1024U)
#define SD_QUOTA_HIGH_PCT 50U
#define SD_QUOTA_LOW_PCT 45U
#define SD_REPLAY_INTERVAL_MS 200U

#define SD_REPLAY_POS_FILE MOUNT_POINT "/replay.pos"

typedef struct {
  uint16_t len;
  uint8_t status_flag;
  uint8_t data[SD_FRAME_MAX_LEN];
} sd_queue_item_t;

static bool s_mounted = false;
static bool s_task_started = false;
static QueueHandle_t s_sd_queue = NULL;

static sd_link_online_fn s_link_fn = NULL;
static sd_replay_send_fn s_replay_send_fn = NULL;
static void *s_replay_ctx = NULL;

/* Active hour state */
static char s_cur_day[12] = "";
static char s_cur_hour[4] = "";
static FILE *s_data_fp = NULL;
static FILE *s_retry_fp = NULL;
static uint32_t s_unflushed_bytes = 0;
static uint32_t s_written_since_quota = 0;
static TickType_t s_last_flush_tick = 0;

/* Outage tracking */
static bool s_in_outage = false;
static char s_outage_start_iso[24] = "";
static int64_t s_outage_start_us = 0;
static uint32_t s_outage_frames = 0;

static uint16_t sd_crc16_ccitt(const uint8_t *data, size_t len) {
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

static bool is_digits_n(const char *s, size_t n) {
  if (s == NULL || strlen(s) != n) {
    return false;
  }
  for (size_t i = 0; i < n; i++) {
    if (!isdigit((unsigned char)s[i])) {
      return false;
    }
  }
  return true;
}

static void get_now_day_hour_iso(char day_out[12], char hour_out[4], char iso_out[24]) {
  struct tm tmv = {0};
  uint32_t epoch = TimeManager_GetEpochTime();
  time_t now = (epoch >= 1577836800U) ? (time_t)epoch : time(NULL);
  if (now >= 1577836800 && localtime_r(&now, &tmv) != NULL && (tmv.tm_year + 1900) >= 2024) {
    snprintf(day_out, 12, "%04d%02d%02d", tmv.tm_year + 1900, tmv.tm_mon + 1, tmv.tm_mday);
    snprintf(hour_out, 4, "%02d", tmv.tm_hour);
    if (iso_out != NULL) {
      snprintf(iso_out, 24, "%04d-%02d-%02dT%02d:%02d:%02d",
               tmv.tm_year + 1900, tmv.tm_mon + 1, tmv.tm_mday,
               tmv.tm_hour, tmv.tm_min, tmv.tm_sec);
    }
  } else {
    snprintf(day_out, 12, "00000000");
    snprintf(hour_out, 4, "00");
    if (iso_out != NULL) {
      snprintf(iso_out, 24, "1970-01-01T00:00:00");
    }
  }
}

static void ensure_dir_exists(const char *path) {
  struct stat st;
  if (stat(path, &st) != 0) {
    (void)mkdir(path, 0775);
  }
}

static void close_active_files(void) {
  if (s_data_fp != NULL) {
    fflush(s_data_fp);
    fclose(s_data_fp);
    s_data_fp = NULL;
  }
  if (s_retry_fp != NULL) {
    fflush(s_retry_fp);
    fclose(s_retry_fp);
    s_retry_fp = NULL;
  }
  s_unflushed_bytes = 0;
}

static void flush_active_files(void) {
  if (s_data_fp != NULL) {
    fflush(s_data_fp);
  }
  if (s_retry_fp != NULL) {
    fflush(s_retry_fp);
  }
  s_unflushed_bytes = 0;
  s_last_flush_tick = xTaskGetTickCount();
}

static void delete_hour_folder(const char *day, const char *hour) {
  char path[96];
  snprintf(path, sizeof(path), MOUNT_POINT "/%.8s/%.2s/data.msb", day, hour);
  (void)unlink(path);
  snprintf(path, sizeof(path), MOUNT_POINT "/%.8s/%.2s/retry.msb", day, hour);
  (void)unlink(path);
  snprintf(path, sizeof(path), MOUNT_POINT "/%.8s/%.2s/outage.csv", day, hour);
  (void)unlink(path);
  snprintf(path, sizeof(path), MOUNT_POINT "/%.8s/%.2s", day, hour);
  (void)rmdir(path);
}

static bool find_oldest_hour_folder(char out_day[12], char out_hour[4],
                                    bool only_with_retry, bool skip_active) {
  DIR *root_dir = opendir(MOUNT_POINT);
  if (root_dir == NULL) {
    return false;
  }

  char best_day[12] = "";
  char best_hour[4] = "";
  struct dirent *de;
  while ((de = readdir(root_dir)) != NULL) {
    if (!is_digits_n(de->d_name, 8)) {
      continue;
    }
    char day_path[64];
    snprintf(day_path, sizeof(day_path), MOUNT_POINT "/%.8s", de->d_name);
    DIR *day_dir = opendir(day_path);
    if (day_dir == NULL) {
      continue;
    }

    struct dirent *he;
    bool day_has_any_hour = false;
    while ((he = readdir(day_dir)) != NULL) {
      if (!is_digits_n(he->d_name, 2)) {
        continue;
      }
      day_has_any_hour = true;
      if (skip_active && strcmp(de->d_name, s_cur_day) == 0 &&
          strcmp(he->d_name, s_cur_hour) == 0) {
        continue;
      }
      if (only_with_retry) {
        char rpath[96];
        struct stat st;
        snprintf(rpath, sizeof(rpath), MOUNT_POINT "/%.8s/%.2s/retry.msb",
                 de->d_name, he->d_name);
        if (stat(rpath, &st) != 0 || st.st_size == 0) {
          continue;
        }
      }
      if (best_day[0] == '\0' || strcmp(de->d_name, best_day) < 0 ||
          (strcmp(de->d_name, best_day) == 0 && strcmp(he->d_name, best_hour) < 0)) {
        snprintf(best_day, sizeof(best_day), "%.8s", de->d_name);
        snprintf(best_hour, sizeof(best_hour), "%.2s", he->d_name);
      }
    }
    closedir(day_dir);

    /* Prune empty non-active day folders */
    if (!day_has_any_hour && strcmp(de->d_name, s_cur_day) != 0) {
      (void)rmdir(day_path);
    }
  }
  closedir(root_dir);

  if (best_day[0] == '\0') {
    return false;
  }
  snprintf(out_day, 12, "%.8s", best_day);
  snprintf(out_hour, 4, "%.2s", best_hour);
  return true;
}

static void enforce_50pct_quota(void) {
  uint32_t total_kb = 0;
  uint32_t free_kb = 0;
  if (getSD_CardSpaceKB(&total_kb, &free_kb) != ESP_OK || total_kb == 0U) {
    return;
  }
  uint32_t used_kb = (total_kb > free_kb) ? (total_kb - free_kb) : 0U;
  uint32_t high_kb = (total_kb * SD_QUOTA_HIGH_PCT) / 100U;
  uint32_t low_kb = (total_kb * SD_QUOTA_LOW_PCT) / 100U;

  if (used_kb < high_kb) {
    return;
  }

  ESP_LOGW(TAG, "SD usage %" PRIu32 "/%" PRIu32 " KB >= %u%% -> pruning oldest hour folders",
           used_kb, total_kb, (unsigned)SD_QUOTA_HIGH_PCT);

  for (int guard = 0; guard < 32 && used_kb > low_kb; guard++) {
    char old_day[12] = "";
    char old_hour[4] = "";
    if (!find_oldest_hour_folder(old_day, old_hour, false, true)) {
      break;
    }
    delete_hour_folder(old_day, old_hour);
    ESP_LOGI(TAG, "Pruned SD hour folder %s/%s", old_day, old_hour);
    if (getSD_CardSpaceKB(&total_kb, &free_kb) != ESP_OK || total_kb == 0U) {
      break;
    }
    used_kb = (total_kb > free_kb) ? (total_kb - free_kb) : 0U;
  }
}

static bool ensure_active_hour_open(void) {
  char day[12] = "";
  char hour[4] = "";
  get_now_day_hour_iso(day, hour, NULL);

  if (s_data_fp != NULL && strcmp(day, s_cur_day) == 0 && strcmp(hour, s_cur_hour) == 0) {
    return true;
  }

  close_active_files();
  snprintf(s_cur_day, sizeof(s_cur_day), "%.8s", day);
  snprintf(s_cur_hour, sizeof(s_cur_hour), "%.2s", hour);

  enforce_50pct_quota();

  char dir_path[64];
  snprintf(dir_path, sizeof(dir_path), MOUNT_POINT "/%.8s", s_cur_day);
  ensure_dir_exists(dir_path);
  snprintf(dir_path, sizeof(dir_path), MOUNT_POINT "/%.8s/%.2s", s_cur_day, s_cur_hour);
  ensure_dir_exists(dir_path);

  char file_path[96];
  snprintf(file_path, sizeof(file_path), MOUNT_POINT "/%.8s/%.2s/data.msb", s_cur_day, s_cur_hour);
  s_data_fp = fopen(file_path, "ab");
  if (s_data_fp == NULL) {
    ESP_LOGW(TAG, "Failed to open %s (errno=%d)", file_path, errno);
    return false;
  }
  return true;
}

static void record_outage_csv(const char *start_iso, const char *end_iso,
                              uint32_t duration_s, const char *reason,
                              uint32_t frames) {
  if (s_cur_day[0] == '\0' || s_cur_hour[0] == '\0') {
    return;
  }
  char path[96];
  snprintf(path, sizeof(path), MOUNT_POINT "/%.8s/%.2s/outage.csv", s_cur_day, s_cur_hour);
  struct stat st;
  bool need_header = (stat(path, &st) != 0 || st.st_size == 0);
  FILE *f = fopen(path, "a");
  if (f == NULL) {
    return;
  }
  if (need_header) {
    fprintf(f, "start_time,end_time,duration_s,reason,buffered_frames\n");
  }
  fprintf(f, "%s,%s,%" PRIu32 ",%s,%" PRIu32 "\n",
          start_iso, end_iso, duration_s, reason, frames);
  fclose(f);
}

static void update_outage_tracker(bool link_online, bool frame_offline) {
  if (!link_online) {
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
    record_outage_csv(s_outage_start_iso, end_iso, dur_s, "ROOT_DISCONNECTED", s_outage_frames);
    ESP_LOGI(TAG, "Root outage ended (%s -> %s, %" PRIu32 "s, %" PRIu32 " frames buffered)",
             s_outage_start_iso, end_iso, dur_s, s_outage_frames);
    s_in_outage = false;
    s_outage_frames = 0;
  }
}

static void write_item_to_sd(const sd_queue_item_t *item) {
  if (!ensure_active_hour_open()) {
    return;
  }

  /* 4-byte archive header: [status_flag, 0, len_lo, len_hi] + raw MSBIN frame */
  uint8_t hdr[4] = {
      item->status_flag,
      0U,
      (uint8_t)(item->len & 0xFFU),
      (uint8_t)((item->len >> 8) & 0xFFU),
  };
  if (fwrite(hdr, 1, sizeof(hdr), s_data_fp) == sizeof(hdr) &&
      fwrite(item->data, 1, item->len, s_data_fp) == item->len) {
    uint32_t added = (uint32_t)(sizeof(hdr) + item->len);
    s_unflushed_bytes += added;
    s_written_since_quota += added;
  }

  /* If disconnected from Root, also append to retry.msb for Store-and-Forward replay */
  if (item->status_flag != SD_REC_STATUS_LIVE_OK) {
    if (s_retry_fp == NULL) {
      char rpath[96];
      snprintf(rpath, sizeof(rpath), MOUNT_POINT "/%.8s/%.2s/retry.msb", s_cur_day, s_cur_hour);
      s_retry_fp = fopen(rpath, "ab");
    }
    if (s_retry_fp != NULL) {
      uint8_t rlen[2] = {
          (uint8_t)(item->len & 0xFFU),
          (uint8_t)((item->len >> 8) & 0xFFU),
      };
      if (fwrite(rlen, 1, 2, s_retry_fp) == 2 &&
          fwrite(item->data, 1, item->len, s_retry_fp) == item->len) {
        uint32_t added = (uint32_t)(2U + item->len);
        s_unflushed_bytes += added;
        s_written_since_quota += added;
      }
    }
  }
}

static void set_msbin_replay_flag(uint8_t *frame, size_t len) {
  if (frame == NULL || len < 10U || frame[0] != 0xAAU || frame[1] != 0x55U) {
    return;
  }
  uint16_t payload_len = (uint16_t)frame[2] | ((uint16_t)frame[3] << 8);
  if ((size_t)payload_len + 6U != len) {
    return;
  }
  uint8_t ver = frame[4];
  if (ver == 4U) {
    frame[5] |= 0x10U; /* MESH_V4_FLAG_REPLAY */
  } else if (ver == 5U) {
    frame[5] |= 0x20U; /* MESH_V5_FLAG_REPLAY */
  } else {
    return;
  }
  uint16_t crc = sd_crc16_ccitt(frame, (size_t)payload_len + 4U);
  frame[4U + payload_len] = (uint8_t)(crc & 0xFFU);
  frame[5U + payload_len] = (uint8_t)((crc >> 8) & 0xFFU);
}

static void save_replay_pos(const char *day, const char *hour, long offset) {
  FILE *f = fopen(SD_REPLAY_POS_FILE, "w");
  if (f != NULL) {
    fprintf(f, "%.8s %.2s %ld\n", day, hour, offset);
    fclose(f);
  }
}

static bool load_replay_pos(char day[12], char hour[4], long *offset) {
  FILE *f = fopen(SD_REPLAY_POS_FILE, "r");
  if (f == NULL) {
    return false;
  }
  char d[12] = "";
  char h[4] = "";
  long off = 0;
  bool ok = (fscanf(f, "%8s %2s %ld", d, h, &off) == 3 &&
             is_digits_n(d, 8) && is_digits_n(h, 2) && off >= 0);
  fclose(f);
  if (ok) {
    snprintf(day, 12, "%.8s", d);
    snprintf(hour, 4, "%.2s", h);
    *offset = off;
  }
  return ok;
}

static void replay_step_one_frame(void) {
  if (s_replay_send_fn == NULL || s_link_fn == NULL || !s_link_fn(s_replay_ctx)) {
    return;
  }

  /* Flush active retry file first if we need to replay from current hour */
  if (s_retry_fp != NULL) {
    fflush(s_retry_fp);
  }

  char rday[12] = "";
  char rhour[4] = "";
  long offset = 0;
  bool have_pos = load_replay_pos(rday, rhour, &offset);

  char rpath[96];
  struct stat st;
  if (have_pos) {
    snprintf(rpath, sizeof(rpath), MOUNT_POINT "/%.8s/%.2s/retry.msb", rday, rhour);
    if (stat(rpath, &st) != 0 || st.st_size == 0) {
      have_pos = false;
      (void)unlink(SD_REPLAY_POS_FILE);
    }
  }

  if (!have_pos) {
    /* Prefer oldest non-active hour first; fall back to current hour if needed */
    if (!find_oldest_hour_folder(rday, rhour, true, true)) {
      if (!find_oldest_hour_folder(rday, rhour, true, false)) {
        return;
      }
    }
    offset = 0;
    snprintf(rpath, sizeof(rpath), MOUNT_POINT "/%.8s/%.2s/retry.msb", rday, rhour);
  }

  /* If replaying from the currently open retry file, close writer handle cleanly first */
  bool is_active_retry = (strcmp(rday, s_cur_day) == 0 && strcmp(rhour, s_cur_hour) == 0);
  if (is_active_retry && s_retry_fp != NULL) {
    fflush(s_retry_fp);
    fclose(s_retry_fp);
    s_retry_fp = NULL;
  }

  FILE *f = fopen(rpath, "rb");
  if (f == NULL) {
    return;
  }
  if (offset > 0 && fseek(f, offset, SEEK_SET) != 0) {
    fclose(f);
    (void)unlink(SD_REPLAY_POS_FILE);
    return;
  }

  uint8_t lbuf[2];
  if (fread(lbuf, 1, 2, f) != 2) {
    fclose(f);
    (void)unlink(rpath);
    (void)unlink(SD_REPLAY_POS_FILE);
    ESP_LOGI(TAG, "Completed replay of %s/%s/retry.msb", rday, rhour);
    return;
  }

  uint16_t flen = (uint16_t)lbuf[0] | ((uint16_t)lbuf[1] << 8);
  static uint8_t s_replay_buf[SD_FRAME_MAX_LEN];
  if (flen == 0 || flen > SD_FRAME_MAX_LEN || fread(s_replay_buf, 1, flen, f) != flen) {
    fclose(f);
    (void)unlink(rpath);
    (void)unlink(SD_REPLAY_POS_FILE);
    return;
  }
  long next_off = ftell(f);
  fclose(f);

  set_msbin_replay_flag(s_replay_buf, flen);
  if (s_replay_send_fn(s_replay_buf, flen, s_replay_ctx)) {
    save_replay_pos(rday, rhour, next_off);
  }
}

static void sd_storage_task(void *pvParameters) {
  (void)pvParameters;
  static sd_queue_item_t s_item;
  s_last_flush_tick = xTaskGetTickCount();
  TickType_t last_replay_tick = s_last_flush_tick;

  enforce_50pct_quota();
  ESP_LOGI(TAG, "SD continuous storage & replay task started (50%% ring quota)");

  for (;;) {
    if (s_sd_queue != NULL &&
        xQueueReceive(s_sd_queue, &s_item, pdMS_TO_TICKS(100)) == pdTRUE) {
      bool link_ok = (s_item.status_flag == SD_REC_STATUS_LIVE_OK);
      update_outage_tracker(link_ok, !link_ok);
      write_item_to_sd(&s_item);
    } else if (s_link_fn != NULL) {
      update_outage_tracker(s_link_fn(s_replay_ctx), false);
    }

    TickType_t now = xTaskGetTickCount();
    if (s_unflushed_bytes >= SD_FLUSH_BYTES_THRESH ||
        (s_unflushed_bytes > 0 &&
         (now - s_last_flush_tick) >= pdMS_TO_TICKS(SD_FLUSH_INTERVAL_MS))) {
      flush_active_files();
    }

    if (s_written_since_quota >= SD_QUOTA_CHECK_BYTES) {
      s_written_since_quota = 0;
      flush_active_files();
      enforce_50pct_quota();
    }

    if ((now - last_replay_tick) >= pdMS_TO_TICKS(SD_REPLAY_INTERVAL_MS)) {
      last_replay_tick = now;
      replay_step_one_frame();
    }
  }
}

esp_err_t StorageManager_Init(void) {
  if (s_mounted) {
    return ESP_OK;
  }
  esp_err_t ret = initSDCard();
  if (ret == ESP_OK) {
    s_mounted = true;
    if (s_sd_queue == NULL) {
      s_sd_queue = xQueueCreate(SD_QUEUE_DEPTH, sizeof(sd_queue_item_t));
    }
    ESP_LOGI(TAG, "StorageManager initialized (SD mounted at %s)", MOUNT_POINT);
  } else {
    ESP_LOGW(TAG, "StorageManager SD mount failed (0x%x)", (unsigned)ret);
  }
  return ret;
}

bool StorageManager_IsMounted(void) { return s_mounted; }

esp_err_t StorageManager_AppendToFile(const char *filepath, const char *data) {
  if (!s_mounted || filepath == NULL || data == NULL) {
    return ESP_FAIL;
  }
  return writeFinalFileSD_Card(filepath, data);
}

void StorageManager_SetReplayHandlers(sd_link_online_fn link_fn,
                                      sd_replay_send_fn send_fn,
                                      void *context) {
  s_link_fn = link_fn;
  s_replay_send_fn = send_fn;
  s_replay_ctx = context;
}

bool StorageManager_EnqueueFrame(const uint8_t *frame, size_t len, bool link_online) {
  if (!s_mounted || s_sd_queue == NULL || frame == NULL ||
      len < 10U || len > SD_FRAME_MAX_LEN) {
    return false;
  }
  /* Skip synthetic Stress Test frames (MSBIN v1/v4 bit0 = STRESS) */
  if (frame[0] == 0xAAU && frame[1] == 0x55U &&
      (frame[4] == 1U || frame[4] == 4U) && (frame[5] & 0x01U) != 0U) {
    return false;
  }

  sd_queue_item_t item;
  item.len = (uint16_t)len;
  item.status_flag = link_online ? SD_REC_STATUS_LIVE_OK : SD_REC_STATUS_LOST_ROOT;
  memcpy(item.data, frame, len);
  return xQueueSend(s_sd_queue, &item, 0) == pdTRUE;
}

void StorageManager_StartTask(DataManager_t *data) {
  if (!s_mounted) {
    ESP_LOGW(TAG, "SD card not mounted, storage task not started");
    return;
  }
  if (s_task_started) {
    return;
  }
  if (s_sd_queue == NULL) {
    s_sd_queue = xQueueCreate(SD_QUEUE_DEPTH, sizeof(sd_queue_item_t));
    if (s_sd_queue == NULL) {
      ESP_LOGE(TAG, "Failed to create SD queue");
      return;
    }
  }
  if (xTaskCreate(sd_storage_task, "sd_storage", 6144, data, 2, NULL) == pdPASS) {
    s_task_started = true;
  }
}
