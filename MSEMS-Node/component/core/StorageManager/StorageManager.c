#include "StorageManager.h"

#include "ErrorCodes.h"
#include "SD_Card.h"
#include "TimeManager.h"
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

static const char *TAG = "STORAGE_MANAGER";

/* Core storage tuning (supports both low-rate v4 float32 and high-rate multi-field v4 int16 batches up to 860B) */
#define SD_FRAME_MAX_LEN 860U
#define SD_QUEUE_DEPTH 16
#define SD_WRITE_VBUF_SIZE 1024U
#define SD_FLUSH_BYTES_THRESH 2048U
#define SD_FLUSH_INTERVAL_MS 2000U
#define SD_SPACE_CHECK_BYTES (256U * 1024U)
#define SD_SPACE_CHECK_INTERVAL_MS 15000U
#define SD_MAX_DATA_FILE_BYTES (10U * 1024U * 1024U)
#define SD_RING_CAP_USED_PCT 80U
#define SD_RING_PRUNE_TRIGGER_PERMILLE 805U /* 80.5% -> prune back to ~80.0% */
#define SD_RING_PRUNE_TARGET_PERMILLE 800U
#define SD_FREE_STOP_PCT 2U
#define SD_REPLAY_INTERVAL_MS 200U
#define SD_AUTO_PROBE_INTERVAL_MS 15000U
#define SD_CAP_ALERT_INTERVAL_US (6LL * 3600LL * 1000000LL)
#define SD_RAM_OVERFLOW_LOG_INTERVAL_US (10LL * 1000000LL)

/* Directory layout (Approach B structure + Approach A binary .msb) */
#define SD_DATA_ROOT MOUNT_POINT "/data"
#define SD_LOG_ROOT MOUNT_POINT "/log"
#define SD_OUTBOX_ROOT MOUNT_POINT "/outbox"
#define SD_PENDING_IDX_FILE MOUNT_POINT "/outbox/pending.idx"
#define SD_PENDING_TMP_FILE MOUNT_POINT "/outbox/pending.tmp"
#define SD_LEGACY_REPLAY_POS_FILE MOUNT_POINT "/replay.pos"

#define SD_NVS_NAMESPACE "msms_sd"
#define SD_NVS_KEY_BOOT "boot_cnt"
#define SD_NVS_KEY_LAST_LOG "last_log"
#define SD_NVS_KEY_LAST_FILE "last_file"

#define SD_OUTBOX_MAX_ENTRIES 24
#define SD_REL_PATH_MAX 80

typedef struct {
  uint16_t len;
  uint8_t status_flag;
  uint8_t data[SD_FRAME_MAX_LEN];
} sd_queue_item_t;

typedef struct {
  char rel_path[SD_REL_PATH_MAX];
  uint32_t offset;
} sd_outbox_entry_t;

static volatile sd_card_state_t s_state = SD_STATE_ERROR;
static volatile bool s_mounted = false;
static volatile bool s_accepting_frames = false;
static bool s_task_started = false;
static QueueHandle_t s_sd_queue = NULL;
static SemaphoreHandle_t s_sd_mutex = NULL;
static SemaphoreHandle_t s_sd_enq_mutex = NULL;
static DataManager_t *s_data_mgr = NULL;

static sd_link_online_fn s_link_fn = NULL;
static sd_replay_send_fn s_replay_send_fn = NULL;
static void *s_replay_ctx = NULL;

/* Cached telemetry */
static volatile uint32_t s_cached_total_kb = 0;
static volatile uint32_t s_cached_free_kb = 0;
static volatile uint8_t s_cached_used_pct = 0;
static volatile uint32_t s_boot_cnt = 1;
static volatile uint32_t s_outage_count = 0;
static volatile uint32_t s_replayed_frames = 0;
static volatile uint32_t s_ram_overflow_drops = 0;
static volatile bool s_ram_overflow_pending_log = false;
static volatile uint32_t s_active_sample_us = 1000000U;
static bool s_boot_cnt_loaded = false;
static bool s_unclean_checked = false;

/* Static 1 KB stdio buffer for active .msb stream (0 heap fragmentation) */
static char s_data_vbuf[SD_WRITE_VBUF_SIZE];

/* Active session / day / file state (protected by s_sd_mutex) */
static char s_cur_day_tag[12] = "";   /* "YYMMDD" or "BOOT0001" */
static char s_cur_dir_rel[24] = "";   /* "data/261228" or "data/BOOT0001" */
static char s_cur_file_name[48] = ""; /* "<MAC12>_<unix_s>_<sample_us>.msb" */
static char s_cur_rel_path[SD_REL_PATH_MAX] = "";
static bool s_active_in_outbox = false;
static uint32_t s_cur_data_bytes = 0;
static uint32_t s_session_bytes = 0;
static FILE *s_data_fp = NULL;
static int s_dl_fd = -1;
static char s_dl_path[128] = "";
static uint32_t s_dl_fsize = 0;
static TickType_t s_dl_last_tick = 0;
static uint32_t s_unflushed_bytes = 0;
static uint32_t s_written_since_space = 0;
static TickType_t s_last_flush_tick = 0;
static int64_t s_last_cap_alert_us = 0;
static int64_t s_last_ram_ovf_log_us = 0;
static bool s_full_event_logged = false;
static bool s_error_logged = false;

/* Outbox pointer table (protected by s_sd_mutex) */
static sd_outbox_entry_t s_outbox[SD_OUTBOX_MAX_ENTRIES];
static int s_outbox_count = 0;
static bool s_outbox_loaded = false;

/* Outage tracking */
static bool s_in_outage = false;
static char s_outage_start_iso[24] = "";
static int64_t s_outage_start_us = 0;
static uint32_t s_outage_frames = 0;

static void ensure_mutex(void) {
  if (s_sd_mutex == NULL) {
    s_sd_mutex = xSemaphoreCreateMutex();
  }
  if (s_sd_enq_mutex == NULL) {
    s_sd_enq_mutex = xSemaphoreCreateMutex();
  }
}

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
  case ESP_RST_DEEPSLEEP:
    return "DEEPSLP";
  case ESP_RST_BROWNOUT:
    return "BROWNOUT";
  default:
    return "OTHER";
  }
}

const char *StorageManager_StateToStr(sd_card_state_t state) {
  switch (state) {
  case SD_STATE_MOUNTED:
    return "mounted";
  case SD_STATE_LOW:
    return "low";
  case SD_STATE_FULL:
    return "full";
  case SD_STATE_EJECTED:
    return "ejected";
  default:
    return "error";
  }
}

static void sync_data_mgr_error_codes(sd_card_state_t st) {
  if (s_data_mgr == NULL) {
    return;
  }
  ErrorCodes_ClearRange(s_data_mgr->error_code, DATA_MANAGER_ERROR_CAPACITY,
                        MRS_ERR_SDCARD_INIT_FAILED, MRS_ERR_SDCARD_RAM_OVERFLOW);
  switch (st) {
  case SD_STATE_LOW:
    ErrorCodes_PushError(s_data_mgr->error_code, DATA_MANAGER_ERROR_CAPACITY,
                         MRS_ERR_SDCARD_LOW_SPACE);
    break;
  case SD_STATE_FULL:
    ErrorCodes_PushError(s_data_mgr->error_code, DATA_MANAGER_ERROR_CAPACITY,
                         MRS_ERR_SDCARD_FULL);
    break;
  case SD_STATE_ERROR:
    ErrorCodes_PushError(s_data_mgr->error_code, DATA_MANAGER_ERROR_CAPACITY,
                         MRS_ERR_SDCARD_INIT_FAILED);
    break;
  case SD_STATE_EJECTED:
  case SD_STATE_MOUNTED:
  default:
    break;
  }
}

static void load_and_inc_boot_cnt(void) {
  if (s_boot_cnt_loaded) {
    return;
  }
  s_boot_cnt_loaded = true;
  uint32_t cnt = 0;
  nvs_handle_t h;
  if (nvs_open(SD_NVS_NAMESPACE, NVS_READWRITE, &h) == ESP_OK) {
    (void)nvs_get_u32(h, SD_NVS_KEY_BOOT, &cnt);
    cnt++;
    if (cnt == 0U || cnt > 9999U) {
      cnt = 1U;
    }
    (void)nvs_set_u32(h, SD_NVS_KEY_BOOT, cnt);
    (void)nvs_commit(h);
    nvs_close(h);
  } else {
    cnt = 1U;
  }
  s_boot_cnt = cnt;
}

static void save_nvs_str(const char *key, const char *val) {
  if (key == NULL || val == NULL || val[0] == '\0') {
    return;
  }
  nvs_handle_t h;
  if (nvs_open(SD_NVS_NAMESPACE, NVS_READWRITE, &h) == ESP_OK) {
    (void)nvs_set_str(h, key, val);
    (void)nvs_commit(h);
    nvs_close(h);
  }
}

static bool load_nvs_str(const char *key, char *out, size_t out_sz) {
  if (key == NULL || out == NULL || out_sz == 0) {
    return false;
  }
  out[0] = '\0';
  nvs_handle_t h;
  if (nvs_open(SD_NVS_NAMESPACE, NVS_READONLY, &h) != ESP_OK) {
    return false;
  }
  size_t len = out_sz;
  esp_err_t err = nvs_get_str(h, key, out, &len);
  nvs_close(h);
  return (err == ESP_OK && out[0] != '\0');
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

static bool is_iso_date_folder(const char *name) {
  if (name == NULL || strlen(name) != 10) {
    return false;
  }
  if (name[4] != '-' || name[7] != '-') {
    return false;
  }
  for (int i = 0; i < 10; i++) {
    if (i == 4 || i == 7) continue;
    if (!isdigit((unsigned char)name[i])) return false;
  }
  return true;
}

static bool is_legacy_root_folder(const char *name) {
  if (name == NULL) return false;
  if (is_iso_date_folder(name) || is_digits_n(name, 8)) return true;
  if (strlen(name) == 8 && strncasecmp(name, "BOOT", 4) == 0 &&
      is_digits_n(name + 4, 4)) {
    return true;
  }
  return false;
}

static bool is_data_sub_folder(const char *name) {
  if (name == NULL) return false;
  if (is_digits_n(name, 6)) return true; /* YYMMDD */
  if (strlen(name) == 8 && strncasecmp(name, "BOOT", 4) == 0 &&
      is_digits_n(name + 4, 4)) {
    return true;
  }
  return false;
}

static bool has_ext_ci(const char *name, const char *ext) {
  if (name == NULL || ext == NULL) return false;
  size_t nl = strlen(name);
  size_t el = strlen(ext);
  if (nl <= el) return false;
  return strcasecmp(name + nl - el, ext) == 0;
}

static void get_now_day_and_time(char day_tag_out[12], char iso_out[24],
                                 uint32_t *unix_s_out, bool *rtc_valid_out) {
  struct tm tmv = {0};
  uint32_t epoch = TimeManager_GetEpochTime();
  time_t now = (epoch >= 1577836800U) ? (time_t)epoch : time(NULL);
  if (now >= 1577836800 && localtime_r(&now, &tmv) != NULL &&
      (tmv.tm_year + 1900) >= 2024 && (tmv.tm_year + 1900) <= 2099) {
    if (day_tag_out != NULL) {
      strftime(day_tag_out, 12, "%y%m%d", &tmv);
    }
    if (iso_out != NULL) {
      strftime(iso_out, 24, "%Y-%m-%dT%H:%M:%S", &tmv);
    }
    if (unix_s_out != NULL) {
      *unix_s_out = (uint32_t)now;
    }
    if (rtc_valid_out != NULL) {
      *rtc_valid_out = true;
    }
  } else {
    uint32_t up_s = (uint32_t)(esp_timer_get_time() / 1000000LL);
    if (day_tag_out != NULL) {
      snprintf(day_tag_out, 12, "BOOT%04" PRIu32, (uint32_t)(s_boot_cnt % 10000U));
    }
    if (iso_out != NULL) {
      snprintf(iso_out, 24, "BOOT%04" PRIu32 "+%" PRIu32 "s",
               (uint32_t)(s_boot_cnt % 10000U), up_s);
    }
    if (unix_s_out != NULL) {
      *unix_s_out = up_s;
    }
    if (rtc_valid_out != NULL) {
      *rtc_valid_out = false;
    }
  }
}

static void ensure_dir_exists(const char *path) {
  struct stat st;
  if (stat(path, &st) != 0) {
    (void)mkdir(path, 0775);
  }
}

static void get_self_mac_str(char out[18]) {
  uint8_t mac[6] = {0};
  if (esp_read_mac(mac, ESP_MAC_WIFI_STA) == ESP_OK) {
    snprintf(out, 18, "%02X:%02X:%02X:%02X:%02X:%02X",
             mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  } else {
    snprintf(out, 18, "00:00:00:00:00:00");
  }
}

static void get_self_node_id(char out[13]) {
  uint8_t mac[6] = {0};
  if (esp_read_mac(mac, ESP_MAC_WIFI_STA) == ESP_OK) {
    snprintf(out, 13, "%02X%02X%02X%02X%02X%02X",
             mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  } else {
    snprintf(out, 13, "000000000000");
  }
}

static void append_log_jsonl_locked(const char *json_line) {
  if (!s_mounted || json_line == NULL) {
    return;
  }
  char day_tag[12] = "";
  if (s_cur_day_tag[0] != '\0') {
    strlcpy(day_tag, s_cur_day_tag, sizeof(day_tag));
  } else {
    get_now_day_and_time(day_tag, NULL, NULL, NULL);
  }
  ensure_dir_exists(SD_LOG_ROOT);
  char path[96];
  snprintf(path, sizeof(path), SD_LOG_ROOT "/%.10s.jsonl", day_tag);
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

/* ============================================================================
 * Outbox Pointer Management (/sdcard/outbox/pending.idx)
 * ============================================================================ */

static void outbox_save_locked(void) {
  if (!s_mounted) return;
  if (s_outbox_count <= 0) {
    (void)unlink(SD_PENDING_IDX_FILE);
    return;
  }
  ensure_dir_exists(SD_OUTBOX_ROOT);
  FILE *f = fopen(SD_PENDING_TMP_FILE, "w");
  if (f == NULL) {
    return;
  }
  for (int i = 0; i < s_outbox_count; i++) {
    fprintf(f, "%s,%" PRIu32 "\n", s_outbox[i].rel_path, s_outbox[i].offset);
  }
  fflush(f);
  (void)fsync(fileno(f));
  fclose(f);
  (void)unlink(SD_PENDING_IDX_FILE);
  (void)rename(SD_PENDING_TMP_FILE, SD_PENDING_IDX_FILE);
}

static void outbox_load_locked(void) {
  if (s_outbox_loaded || !s_mounted) {
    return;
  }
  s_outbox_loaded = true;
  s_outbox_count = 0;
  FILE *f = fopen(SD_PENDING_IDX_FILE, "r");
  if (f == NULL) {
    return;
  }
  char line[128];
  while (s_outbox_count < SD_OUTBOX_MAX_ENTRIES &&
         fgets(line, sizeof(line), f) != NULL) {
    char *nl = strpbrk(line, "\r\n");
    if (nl != NULL) *nl = '\0';
    char *comma = strrchr(line, ',');
    if (comma == NULL || comma == line) continue;
    *comma = '\0';
    uint32_t off = (uint32_t)strtoul(comma + 1, NULL, 10);
    if (strlen(line) >= SD_REL_PATH_MAX) continue;
    strlcpy(s_outbox[s_outbox_count].rel_path, line, SD_REL_PATH_MAX);
    s_outbox[s_outbox_count].offset = off;
    s_outbox_count++;
  }
  fclose(f);
}

static void outbox_register_file_locked(const char *rel_path, uint32_t start_off) {
  if (rel_path == NULL || rel_path[0] == '\0') return;
  outbox_load_locked();
  for (int i = 0; i < s_outbox_count; i++) {
    if (strcmp(s_outbox[i].rel_path, rel_path) == 0) {
      return;
    }
  }
  if (s_outbox_count >= SD_OUTBOX_MAX_ENTRIES) {
    /* Drop oldest outbox pointer if table full to keep newest outages tracked */
    memmove(&s_outbox[0], &s_outbox[1],
            (size_t)(SD_OUTBOX_MAX_ENTRIES - 1) * sizeof(sd_outbox_entry_t));
    s_outbox_count = SD_OUTBOX_MAX_ENTRIES - 1;
  }
  strlcpy(s_outbox[s_outbox_count].rel_path, rel_path, SD_REL_PATH_MAX);
  s_outbox[s_outbox_count].offset = start_off;
  s_outbox_count++;
  outbox_save_locked();
}

static bool outbox_remove_file_locked(const char *rel_path) {
  if (rel_path == NULL || rel_path[0] == '\0') return false;
  outbox_load_locked();
  bool removed = false;
  for (int i = 0; i < s_outbox_count; i++) {
    if (strcmp(s_outbox[i].rel_path, rel_path) == 0) {
      if (i < s_outbox_count - 1) {
        memmove(&s_outbox[i], &s_outbox[i + 1],
                (size_t)(s_outbox_count - 1 - i) * sizeof(sd_outbox_entry_t));
      }
      s_outbox_count--;
      removed = true;
      break;
    }
  }
  if (removed) {
    outbox_save_locked();
  }
  return removed;
}

/* ============================================================================
 * Unclean Shutdown Check & Truncated-Tail Recovery (R6.7)
 * ============================================================================ */

static bool check_prev_log_clean_locked(char prev_log_out[40]) {
  prev_log_out[0] = '\0';
  if (!load_nvs_str(SD_NVS_KEY_LAST_LOG, prev_log_out, 40)) {
    return true;
  }
  char path[96];
  snprintf(path, sizeof(path), MOUNT_POINT "/%.39s", prev_log_out);
  FILE *f = fopen(path, "rb");
  if (f == NULL) {
    return true;
  }
  if (fseek(f, 0, SEEK_END) != 0) {
    fclose(f);
    return true;
  }
  long sz = ftell(f);
  long read_start = (sz > 256) ? (sz - 256) : 0;
  (void)fseek(f, read_start, SEEK_SET);
  char tail[257] = {0};
  size_t rd = fread(tail, 1, 256, f);
  tail[rd] = '\0';
  fclose(f);
  return (strstr(tail, "\"closed_cleanly\":true") != NULL);
}

static void recover_truncated_msb_locked(const char *prev_rel, const char *iso) {
  if (prev_rel == NULL || prev_rel[0] == '\0') return;
  char full_path[128];
  snprintf(full_path, sizeof(full_path), MOUNT_POINT "/%.79s", prev_rel);
  int fd = open(full_path, O_RDWR);
  if (fd < 0) return;

  struct stat st;
  if (fstat(fd, &st) != 0 || st.st_size <= 0) {
    close(fd);
    return;
  }
  uint32_t fsize = (uint32_t)st.st_size;
  uint32_t crc_check_start = (fsize > 8192U) ? (fsize - 8192U) : 0U;
  uint32_t off = 0;
  uint32_t last_good = 0;
  static uint8_t s_chk_buf[SD_FRAME_MAX_LEN];

  while (off + 4U <= fsize) {
    uint8_t hdr[4];
    if (lseek(fd, (off_t)off, SEEK_SET) < 0 || read(fd, hdr, 4) != 4) {
      break;
    }
    uint16_t flen = (uint16_t)hdr[2] | ((uint16_t)hdr[3] << 8);
    if (hdr[1] != 0U || flen < 10U || flen > SD_FRAME_MAX_LEN ||
        off + 4U + flen > fsize) {
      break;
    }
    if (off >= crc_check_start) {
      if (read(fd, s_chk_buf, flen) != (ssize_t)flen) break;
      if (s_chk_buf[0] != 0xAAU || s_chk_buf[1] != 0x55U) break;
      uint16_t plen = (uint16_t)s_chk_buf[2] | ((uint16_t)s_chk_buf[3] << 8);
      if ((size_t)plen + 6U != flen) break;
      uint16_t rx_crc = (uint16_t)s_chk_buf[4U + plen] |
                        ((uint16_t)s_chk_buf[5U + plen] << 8);
      uint16_t calc_crc = sd_crc16_ccitt(s_chk_buf, (size_t)plen + 4U);
      if (rx_crc != calc_crc) break;
    } else {
      uint8_t magic[4];
      if (read(fd, magic, 4) != 4) break;
      uint16_t plen = (uint16_t)magic[2] | ((uint16_t)magic[3] << 8);
      if (magic[0] != 0xAAU || magic[1] != 0x55U || (size_t)plen + 6U != flen) {
        break;
      }
    }
    off += 4U + flen;
    last_good = off;
  }

  if (last_good < fsize) {
    if (ftruncate(fd, (off_t)last_good) == 0) {
      (void)fsync(fd);
      char line[224];
      snprintf(line, sizeof(line),
               "{\"ev\":\"tail_truncated\",\"file\":\"%.79s\","
               "\"old_sz\":%" PRIu32 ",\"new_sz\":%" PRIu32 ",\"ts\":\"%s\"}",
               prev_rel, fsize, last_good, iso);
      append_log_jsonl_locked(line);
      ESP_LOGW(TAG, "Trimmed truncated tail of %s (%" PRIu32 " -> %" PRIu32 " B)",
               prev_rel, fsize, last_good);
    }
  }
  close(fd);
}

static void write_session_start_locked(void) {
  char day_tag[12], iso[24];
  get_now_day_and_time(day_tag, iso, NULL, NULL);

  if (!s_unclean_checked) {
    s_unclean_checked = true;
    char prev_log[40] = "";
    if (!check_prev_log_clean_locked(prev_log) && prev_log[0] != '\0') {
      char rec_line[176];
      snprintf(rec_line, sizeof(rec_line),
               "{\"ev\":\"prev_unclean_shutdown\",\"prev\":\"%.39s\",\"recovered\":true,\"ts\":\"%s\"}",
               prev_log, iso);
      append_log_jsonl_locked(rec_line);
      ESP_LOGW(TAG, "Detected unclean shutdown on previous session %s", prev_log);

      char prev_file[SD_REL_PATH_MAX] = "";
      if (load_nvs_str(SD_NVS_KEY_LAST_FILE, prev_file, sizeof(prev_file))) {
        recover_truncated_msb_locked(prev_file, iso);
      }
    }
  }

  char mac[18];
  get_self_mac_str(mac);
  const esp_app_desc_t *desc = esp_app_get_description();
  const char *fw = (desc != NULL) ? desc->version : "0.0.1";

  char ports_json[128] = "[";
  size_t poff = 1;
  bool first = true;
  if (s_data_mgr != NULL) {
    for (int p = 0; p < NUM_PORTS; p++) {
      const char *sname = s_data_mgr->objectInfo.selectedSensorName[p];
      if (sname != NULL && sname[0] != '\0' && strcmp(sname, "None") != 0) {
        int w = snprintf(ports_json + poff, sizeof(ports_json) - poff,
                         "%s{\"p\":%d,\"s\":\"%s\"}", first ? "" : ",", p + 1, sname);
        if (w > 0 && poff + (size_t)w < sizeof(ports_json) - 2U) {
          poff += (size_t)w;
          first = false;
        }
      }
    }
  }
  ports_json[poff++] = ']';
  ports_json[poff] = '\0';

  char line[512];
  snprintf(line, sizeof(line),
           "{\"ev\":\"session_start\",\"role\":\"node\",\"mac\":\"%.17s\",\"fw\":\"%.15s\","
           "\"boot\":%" PRIu32 ",\"rst\":\"%.15s\",\"file\":\"%.79s\",\"ports\":%.127s,\"ts\":\"%.23s\"}",
           mac, fw, (uint32_t)s_boot_cnt, get_reset_reason_str(),
           s_cur_rel_path, ports_json, iso);
  append_log_jsonl_locked(line);

  char log_rel[32];
  snprintf(log_rel, sizeof(log_rel), "log/%.10s.jsonl", s_cur_day_tag);
  save_nvs_str(SD_NVS_KEY_LAST_LOG, log_rel);
  save_nvs_str(SD_NVS_KEY_LAST_FILE, s_cur_rel_path);
}

static void write_session_end_locked(const char *reason) {
  if (!s_mounted || s_cur_day_tag[0] == '\0') {
    return;
  }
  char day_tag[12], iso[24];
  get_now_day_and_time(day_tag, iso, NULL, NULL);
  char line[256];
  snprintf(line, sizeof(line),
           "{\"ev\":\"session_end\",\"reason\":\"%.24s\",\"closed_cleanly\":true,"
           "\"file\":\"%.79s\",\"bytes\":%" PRIu32 ",\"ts\":\"%.23s\"}",
           reason ? reason : "close", s_cur_rel_path, s_session_bytes, iso);
  append_log_jsonl_locked(line);
}

static bool flush_active_files_locked(void) {
  bool ok = true;
  if (s_data_fp != NULL) {
    if (fflush(s_data_fp) != 0 || fsync(fileno(s_data_fp)) != 0) {
      ok = false;
    }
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
  s_unflushed_bytes = 0;
  if (write_end && s_cur_day_tag[0] != '\0') {
    write_session_end_locked(reason);
  }
}

static void close_active_files_no_sync_locked(void) {
  close_dl_fd_locked();
  if (s_data_fp != NULL) {
    fclose(s_data_fp);
    s_data_fp = NULL;
  }
  s_unflushed_bytes = 0;
}

/* ============================================================================
 * 80% Ring-Buffer Space Management
 * ============================================================================ */

static uint32_t remove_dir_recursive_locked(const char *dir_path) {
  uint32_t removed = 0;
  DIR *d = opendir(dir_path);
  if (d == NULL) {
    return 0;
  }
  struct dirent *ent;
  while ((ent = readdir(d)) != NULL) {
    if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) {
      continue;
    }
    char child[160];
    int cn = snprintf(child, sizeof(child), "%.105s/%.50s", dir_path, ent->d_name);
    if (cn <= 0 || (size_t)cn >= sizeof(child)) {
      continue;
    }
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

static bool prune_one_oldest_data_file_locked(const char *iso) {
  /* 1. First clean any legacy root folders (YYYY-MM-DD, YYYYMMDD, BOOT*) if present */
  DIR *root = opendir(MOUNT_POINT);
  if (root != NULL) {
    char oldest_legacy[16] = "";
    struct dirent *de;
    while ((de = readdir(root)) != NULL) {
      if (!is_legacy_root_folder(de->d_name)) continue;
      if (oldest_legacy[0] == '\0' || strcmp(de->d_name, oldest_legacy) < 0) {
        strlcpy(oldest_legacy, de->d_name, sizeof(oldest_legacy));
      }
    }
    closedir(root);
    if (oldest_legacy[0] != '\0') {
      char lpath[80];
      snprintf(lpath, sizeof(lpath), MOUNT_POINT "/%.15s", oldest_legacy);
      uint32_t rm = remove_dir_recursive_locked(lpath);
      if (rm > 0U) {
        char line[192];
        snprintf(line, sizeof(line),
                 "{\"ev\":\"ring_prune\",\"legacy_dir\":\"%.15s\",\"files\":%" PRIu32 ",\"ts\":\"%s\"}",
                 oldest_legacy, rm, iso);
        append_log_jsonl_locked(line);
        return true;
      }
    }
  }

  /* 2. Find oldest non-active .msb inside /sdcard/data/<YYMMDD|BOOTNNNN>/ */
  DIR *data_dir = opendir(SD_DATA_ROOT);
  if (data_dir == NULL) return false;

  char best_rel[SD_REL_PATH_MAX] = "";
  char best_sub[16] = "";
  struct dirent *de;
  while ((de = readdir(data_dir)) != NULL) {
    if (!is_data_sub_folder(de->d_name)) continue;
    char sub_path[64];
    snprintf(sub_path, sizeof(sub_path), SD_DATA_ROOT "/%.12s", de->d_name);
    DIR *sd = opendir(sub_path);
    if (sd == NULL) continue;

    bool has_any = false;
    struct dirent *fe;
    while ((fe = readdir(sd)) != NULL) {
      if (strcmp(fe->d_name, ".") == 0 || strcmp(fe->d_name, "..") == 0) continue;
      has_any = true;
      if (!has_ext_ci(fe->d_name, ".msb")) continue;
      char rel[SD_REL_PATH_MAX];
      snprintf(rel, sizeof(rel), "data/%.12s/%.55s", de->d_name, fe->d_name);
      if (strcmp(rel, s_cur_rel_path) == 0) continue;
      if (best_rel[0] == '\0' || strcmp(rel, best_rel) < 0) {
        strlcpy(best_rel, rel, sizeof(best_rel));
        strlcpy(best_sub, de->d_name, sizeof(best_sub));
      }
    }
    closedir(sd);

    if (!has_any && strcmp(de->d_name, s_cur_day_tag) != 0) {
      (void)rmdir(sub_path);
    }
  }
  closedir(data_dir);

  if (best_rel[0] == '\0') {
    return false;
  }

  char full_path[128];
  snprintf(full_path, sizeof(full_path), MOUNT_POINT "/%.79s", best_rel);
  if (unlink(full_path) != 0) {
    return false;
  }
  bool was_pending = outbox_remove_file_locked(best_rel);

  /* Remove day folder if now empty and not active */
  if (strcmp(best_sub, s_cur_day_tag) != 0) {
    char sub_path[64];
    snprintf(sub_path, sizeof(sub_path), SD_DATA_ROOT "/%.12s", best_sub);
    (void)rmdir(sub_path);
  }

  char line[224];
  snprintf(line, sizeof(line),
           "{\"ev\":\"ring_prune\",\"file\":\"%.79s\",\"dropped_outbox\":%s,\"ts\":\"%s\"}",
           best_rel, was_pending ? "true" : "false", iso);
  append_log_jsonl_locked(line);
  ESP_LOGW(TAG, "Ring-buffer (>=80%% cap) pruned oldest file: %s", best_rel);
  return true;
}

static bool refresh_space_and_state_locked(void) {
  uint32_t total_kb = 0, free_kb = 0;
  if (getSD_CardSpaceKB(&total_kb, &free_kb) != ESP_OK || total_kb == 0U) {
    s_cached_total_kb = 0;
    s_cached_free_kb = 0;
    s_cached_used_pct = 0;
    return false;
  }

  uint32_t used_kb = (total_kb > free_kb) ? (total_kb - free_kb) : 0U;
  uint32_t used_permille = (uint32_t)(((uint64_t)used_kb * 1000ULL) / (uint64_t)total_kb);

  char day_tag[12], iso[24];
  get_now_day_and_time(day_tag, iso, NULL, NULL);

  /* 80% Ring-Buffer: if usage exceeds 80.5%, prune oldest closed .msb files back to ~80.0% */
  if (used_permille >= SD_RING_PRUNE_TRIGGER_PERMILLE) {
    for (int tries = 0; tries < 8 && used_permille > SD_RING_PRUNE_TARGET_PERMILLE; tries++) {
      if (!prune_one_oldest_data_file_locked(iso)) {
        break;
      }
      if (getSD_CardSpaceKB(&total_kb, &free_kb) != ESP_OK || total_kb == 0U) {
        return false;
      }
      used_kb = (total_kb > free_kb) ? (total_kb - free_kb) : 0U;
      used_permille = (uint32_t)(((uint64_t)used_kb * 1000ULL) / (uint64_t)total_kb);
    }
  }

  s_cached_total_kb = total_kb;
  s_cached_free_kb = free_kb;
  uint32_t used_pct = (uint32_t)(((uint64_t)used_kb * 100ULL + (total_kb / 2U)) / (uint64_t)total_kb);
  if (used_pct > 100U) used_pct = 100U;
  s_cached_used_pct = (uint8_t)used_pct;

  uint32_t free_pct = (uint32_t)(((uint64_t)free_kb * 100ULL) / (uint64_t)total_kb);
  sd_card_state_t prev = s_state;
  sd_card_state_t next = SD_STATE_MOUNTED;
  if (free_pct < SD_FREE_STOP_PCT) {
    next = SD_STATE_FULL;
  } else if (used_pct >= SD_RING_CAP_USED_PCT) {
    next = SD_STATE_LOW;
  }

  s_state = next;
  s_accepting_frames = (s_mounted && next != SD_STATE_FULL);
  if (next != prev) {
    sync_data_mgr_error_codes(next);
  }

  int64_t now_us = esp_timer_get_time();
  if (next == SD_STATE_LOW) {
    if (s_last_cap_alert_us == 0 || (now_us - s_last_cap_alert_us) >= SD_CAP_ALERT_INTERVAL_US) {
      s_last_cap_alert_us = now_us;
      char line[160];
      snprintf(line, sizeof(line),
               "{\"ev\":\"sd_cap_80pct\",\"used_pct\":%" PRIu32 ",\"free_mb\":%" PRIu32 ",\"ts\":\"%s\"}",
               used_pct, free_kb / 1024U, iso);
      append_log_jsonl_locked(line);
      ESP_LOGW(TAG, "SD Card at >=80%% cap (%" PRIu32 "%% used, ring-buffer active)", used_pct);
    }
  } else if (next == SD_STATE_MOUNTED) {
    s_last_cap_alert_us = 0;
    s_full_event_logged = false;
  } else if (next == SD_STATE_FULL && !s_full_event_logged) {
    s_full_event_logged = true;
    char line[160];
    snprintf(line, sizeof(line),
             "{\"ev\":\"sd_full\",\"used_pct\":%" PRIu32 ",\"free_mb\":%" PRIu32 ",\"ts\":\"%s\"}",
             used_pct, free_kb / 1024U, iso);
    append_log_jsonl_locked(line);
    close_active_files_locked(true, "sd_full");
    ESP_LOGW(TAG, "SD Card full (<%u%% free, no older data to prune) -> logging paused",
             (unsigned)SD_FREE_STOP_PCT);
  }
  return true;
}

/* ============================================================================
 * Active Data File Opening & 10 MB Rotation
 * ============================================================================ */

static bool open_new_msb_file_locked(const char *day_tag, uint32_t ts_val, bool rtc_valid) {
  ensure_dir_exists(SD_DATA_ROOT);
  char dir_full[64];
  snprintf(dir_full, sizeof(dir_full), SD_DATA_ROOT "/%.10s", day_tag);
  ensure_dir_exists(dir_full);

  char node_id[13];
  get_self_node_id(node_id);
  uint32_t sample_us = s_active_sample_us;
  if (sample_us == 0U) sample_us = 1000000U;

  char fname[48] = "";
  char full_path[128] = "";
  struct stat st;
  uint32_t candidate_ts = ts_val;
  for (int attempt = 0; attempt < 32; attempt++) {
    if (rtc_valid) {
      snprintf(fname, sizeof(fname), "%.12s_%" PRIu32 "_%" PRIu32 ".msb",
               node_id, candidate_ts, sample_us);
    } else {
      snprintf(fname, sizeof(fname), "%.12s_BOOT%04" PRIu32 "_%06" PRIu32 "_%" PRIu32 ".msb",
               node_id, (uint32_t)(s_boot_cnt % 10000U),
               (uint32_t)(candidate_ts % 1000000U), sample_us);
    }
    snprintf(full_path, sizeof(full_path), "%.50s/%.47s", dir_full, fname);
    if (stat(full_path, &st) != 0) {
      break;
    }
    candidate_ts++;
  }

  s_data_fp = fopen(full_path, "ab");
  if (s_data_fp == NULL) {
    ESP_LOGW(TAG, "Failed to open %s (errno=%d)", full_path, errno);
    return false;
  }
  (void)setvbuf(s_data_fp, s_data_vbuf, _IOFBF, sizeof(s_data_vbuf));

  snprintf(s_cur_day_tag, sizeof(s_cur_day_tag), "%.10s", day_tag);
  snprintf(s_cur_dir_rel, sizeof(s_cur_dir_rel), "data/%.10s", day_tag);
  strlcpy(s_cur_file_name, fname, sizeof(s_cur_file_name));
  snprintf(s_cur_rel_path, sizeof(s_cur_rel_path), "data/%.10s/%.47s", day_tag, fname);
  s_cur_data_bytes = (stat(full_path, &st) == 0 && st.st_size > 0) ? (uint32_t)st.st_size : 0U;
  s_active_in_outbox = false;
  return true;
}

static bool ensure_active_file_open_locked(void) {
  if (!s_mounted || s_state == SD_STATE_FULL || s_state == SD_STATE_EJECTED) {
    return false;
  }

  char day_tag[12] = "";
  char iso[24] = "";
  uint32_t ts_val = 0;
  bool rtc_valid = false;
  get_now_day_and_time(day_tag, iso, &ts_val, &rtc_valid);

  /* Same day/boot folder: only rotate if >= 10 MB (never rotate on freq change) */
  if (s_data_fp != NULL && strcmp(day_tag, s_cur_day_tag) == 0) {
    if (s_cur_data_bytes >= SD_MAX_DATA_FILE_BYTES) {
      fflush(s_data_fp);
      (void)fsync(fileno(s_data_fp));
      fclose(s_data_fp);
      s_data_fp = NULL;
      s_unflushed_bytes = 0;

      if (!open_new_msb_file_locked(day_tag, ts_val, rtc_valid)) {
        return false;
      }
      char line[192];
      snprintf(line, sizeof(line),
               "{\"ev\":\"rotate_10mb\",\"file\":\"%.79s\",\"ts\":\"%s\"}",
               s_cur_rel_path, iso);
      append_log_jsonl_locked(line);
      save_nvs_str(SD_NVS_KEY_LAST_FILE, s_cur_rel_path);
    }
    return true;
  }

  /* New day, first open after boot/remount, or RTC just synced from BOOT -> YYMMDD */
  close_active_files_locked(s_cur_day_tag[0] != '\0', "day_rollover");
  s_session_bytes = 0;

  if (!refresh_space_and_state_locked() || s_state == SD_STATE_FULL) {
    return false;
  }
  if (!open_new_msb_file_locked(day_tag, ts_val, rtc_valid)) {
    return false;
  }
  write_session_start_locked();
  return true;
}

static void update_outage_tracker_locked(bool link_online, bool frame_offline) {
  if (!link_online) {
    if (!s_in_outage) {
      get_now_day_and_time(NULL, s_outage_start_iso, NULL, NULL);
      s_outage_start_us = esp_timer_get_time();
      s_outage_frames = 0;
      s_in_outage = true;
    }
    if (frame_offline) {
      s_outage_frames++;
    }
  } else if (s_in_outage) {
    char end_iso[24];
    get_now_day_and_time(NULL, end_iso, NULL, NULL);
    uint32_t dur_s = (uint32_t)((esp_timer_get_time() - s_outage_start_us) / 1000000LL);
    s_outage_count++;
    char line[220];
    snprintf(line, sizeof(line),
             "{\"ev\":\"outage\",\"reason\":\"ROOT_DISCONNECTED\","
             "\"start\":\"%s\",\"end\":\"%s\",\"dur_s\":%" PRIu32 ",\"frames\":%" PRIu32 "}",
             s_outage_start_iso, end_iso, dur_s, s_outage_frames);
    append_log_jsonl_locked(line);
    ESP_LOGI(TAG, "Root outage ended (%s -> %s, %" PRIu32 "s, %" PRIu32 " frames)",
             s_outage_start_iso, end_iso, dur_s, s_outage_frames);
    s_in_outage = false;
    s_outage_frames = 0;
  }
}

static bool write_item_to_sd_locked(const sd_queue_item_t *item) {
  if (!ensure_active_file_open_locked()) {
    return (s_state == SD_STATE_FULL || s_state == SD_STATE_EJECTED);
  }

  uint32_t rec_offset = s_cur_data_bytes;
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

  /* Pointer-based Store-and-Forward: record byte offset once in outbox/pending.idx (no RETRY.MSB) */
  if (item->status_flag != SD_REC_STATUS_LIVE_OK && !s_active_in_outbox) {
    outbox_register_file_locked(s_cur_rel_path, rec_offset);
    s_active_in_outbox = true;
  }
  return true;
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
    frame[5] |= 0x10U;
  } else if (ver == 5U) {
    frame[5] |= 0x20U;
  } else {
    return;
  }
  uint16_t crc = sd_crc16_ccitt(frame, (size_t)payload_len + 4U);
  frame[4U + payload_len] = (uint8_t)(crc & 0xFFU);
  frame[5U + payload_len] = (uint8_t)((crc >> 8) & 0xFFU);
}

static bool replay_step_one_frame_locked(void) {
  if (!s_mounted || s_replay_send_fn == NULL || s_link_fn == NULL ||
      !s_link_fn(s_replay_ctx)) {
    return true;
  }

  outbox_load_locked();
  if (s_outbox_count <= 0) {
    return true;
  }

  char rel_path[SD_REL_PATH_MAX];
  strlcpy(rel_path, s_outbox[0].rel_path, sizeof(rel_path));
  uint32_t cur_off = s_outbox[0].offset;
  bool is_active = (strcmp(rel_path, s_cur_rel_path) == 0);

  if (is_active && s_data_fp != NULL) {
    if (!flush_active_files_locked()) {
      return false;
    }
  }

  char full_path[128];
  snprintf(full_path, sizeof(full_path), MOUNT_POINT "/%.79s", rel_path);
  struct stat st;
  if (stat(full_path, &st) != 0) {
    /* File was deleted (e.g. ring-buffer prune) or card removed */
    DIR *probe = opendir(MOUNT_POINT);
    if (probe == NULL) {
      return false;
    }
    closedir(probe);
    (void)outbox_remove_file_locked(rel_path);
    if (is_active) s_active_in_outbox = false;
    return true;
  }

  FILE *f = fopen(full_path, "rb");
  if (f == NULL) {
    return false;
  }
  if (cur_off > 0U && fseek(f, (long)cur_off, SEEK_SET) != 0) {
    fclose(f);
    (void)outbox_remove_file_locked(rel_path);
    if (is_active) s_active_in_outbox = false;
    return true;
  }

  static uint8_t s_replay_buf[SD_FRAME_MAX_LEN];
  int skipped = 0;
  while (skipped < 16) {
    uint8_t hdr[4];
    if (fread(hdr, 1, 4, f) != 4) {
      fclose(f);
      (void)outbox_remove_file_locked(rel_path);
      if (is_active) s_active_in_outbox = false;
      ESP_LOGI(TAG, "Completed outbox replay of %s", rel_path);
      return true;
    }

    uint16_t flen = (uint16_t)hdr[2] | ((uint16_t)hdr[3] << 8);
    if (hdr[1] != 0U || flen < 10U || flen > SD_FRAME_MAX_LEN) {
      fclose(f);
      (void)outbox_remove_file_locked(rel_path);
      if (is_active) s_active_in_outbox = false;
      return true;
    }

    if (hdr[0] == SD_REC_STATUS_LIVE_OK) {
      if (fseek(f, (long)flen, SEEK_CUR) != 0) {
        fclose(f);
        (void)outbox_remove_file_locked(rel_path);
        if (is_active) s_active_in_outbox = false;
        return true;
      }
      cur_off += 4U + flen;
      skipped++;
      continue;
    }

    if (fread(s_replay_buf, 1, flen, f) != flen) {
      fclose(f);
      (void)outbox_remove_file_locked(rel_path);
      if (is_active) s_active_in_outbox = false;
      return true;
    }
    uint32_t next_off = cur_off + 4U + flen;
    fclose(f);

    set_msbin_replay_flag(s_replay_buf, flen);
    if (s_replay_send_fn(s_replay_buf, flen, s_replay_ctx)) {
      s_outbox[0].offset = next_off;
      outbox_save_locked();
      s_replayed_frames++;
    }
    return true;
  }

  /* Skipped 16 LIVE_OK records this tick: checkpoint offset and yield */
  fclose(f);
  s_outbox[0].offset = cur_off;
  outbox_save_locked();
  return true;
}

static void mark_sd_error_locked(const char *reason) {
  s_accepting_frames = false;
  s_mounted = false;
  s_state = SD_STATE_ERROR;
  s_cur_day_tag[0] = '\0';
  s_cur_dir_rel[0] = '\0';
  s_cur_file_name[0] = '\0';
  s_cur_rel_path[0] = '\0';
  s_active_in_outbox = false;
  s_outbox_loaded = false;
  s_outbox_count = 0;
  s_cached_total_kb = 0;
  s_cached_free_kb = 0;
  s_cached_used_pct = 0;
  if (s_sd_queue != NULL) {
    xQueueReset(s_sd_queue);
  }
  close_active_files_no_sync_locked();
  deinitSDCard();
  sync_data_mgr_error_codes(SD_STATE_ERROR);
  if (!s_error_logged) {
    s_error_logged = true;
    ESP_LOGW(TAG, "SD card lost/error (%s) -> logging stopped; auto-probe every 15s",
             reason ? reason : "io");
  }
}

static void sd_storage_task(void *pvParameters) {
  (void)pvParameters;
  static sd_queue_item_t s_item;
  s_last_flush_tick = xTaskGetTickCount();
  TickType_t last_replay_tick = s_last_flush_tick;
  TickType_t last_space_tick = s_last_flush_tick;
  TickType_t last_probe_tick = s_last_flush_tick;

  if (s_mounted && xSemaphoreTake(s_sd_mutex, pdMS_TO_TICKS(1000)) == pdTRUE) {
    (void)refresh_space_and_state_locked();
    outbox_load_locked();
    xSemaphoreGive(s_sd_mutex);
  }
  ESP_LOGI(TAG, "Node SD task started (ring@80%%, 10MB split, 1KB/2s fsync, boot=%" PRIu32 ")",
           (uint32_t)s_boot_cnt);

  for (;;) {
    if (!s_mounted) {
      TickType_t now = xTaskGetTickCount();
      if (s_state == SD_STATE_ERROR &&
          (now - last_probe_tick) >= pdMS_TO_TICKS(SD_AUTO_PROBE_INTERVAL_MS)) {
        last_probe_tick = now;
        if (xSemaphoreTake(s_sd_mutex, pdMS_TO_TICKS(500)) == pdTRUE) {
          if (!s_mounted && s_state == SD_STATE_ERROR) {
            if (initSDCardQuiet() == ESP_OK) {
              s_mounted = true;
              s_state = SD_STATE_MOUNTED;
              s_error_logged = false;
              s_cur_day_tag[0] = '\0';
              s_cur_dir_rel[0] = '\0';
              s_cur_file_name[0] = '\0';
              s_cur_rel_path[0] = '\0';
              s_active_in_outbox = false;
              s_outbox_loaded = false;
              s_cur_data_bytes = 0;
              s_session_bytes = 0;
              s_full_event_logged = false;
              if (refresh_space_and_state_locked()) {
                outbox_load_locked();
                s_accepting_frames = (s_state != SD_STATE_FULL);
                sync_data_mgr_error_codes(s_state);
                s_last_flush_tick = xTaskGetTickCount();
                last_space_tick = s_last_flush_tick;
                last_replay_tick = s_last_flush_tick;
                ESP_LOGI(TAG, "SD card auto-mounted (total=%" PRIu32 "MB, free=%" PRIu32 "MB)",
                         (uint32_t)(s_cached_total_kb / 1024U),
                         (uint32_t)(s_cached_free_kb / 1024U));
              } else {
                deinitSDCard();
                s_mounted = false;
                s_state = SD_STATE_ERROR;
              }
            }
          }
          xSemaphoreGive(s_sd_mutex);
        }
      }
      vTaskDelay(pdMS_TO_TICKS(250));
      continue;
    }

    bool got_item = (s_sd_queue != NULL &&
                     xQueueReceive(s_sd_queue, &s_item, pdMS_TO_TICKS(100)) == pdTRUE);

    if (xSemaphoreTake(s_sd_mutex, pdMS_TO_TICKS(500)) != pdTRUE) {
      continue;
    }

    if (!s_mounted) {
      xSemaphoreGive(s_sd_mutex);
      continue;
    }

    bool io_failed = false;
    const char *fail_reason = "io";

    if (s_ram_overflow_pending_log) {
      int64_t now_us = esp_timer_get_time();
      if (s_last_ram_ovf_log_us == 0 ||
          (now_us - s_last_ram_ovf_log_us) >= SD_RAM_OVERFLOW_LOG_INTERVAL_US) {
        s_ram_overflow_pending_log = false;
        s_last_ram_ovf_log_us = now_us;
        char iso[24];
        get_now_day_and_time(NULL, iso, NULL, NULL);
        char line[144];
        snprintf(line, sizeof(line),
                 "{\"ev\":\"ram_overflow\",\"drops\":%" PRIu32 ",\"ts\":\"%s\"}",
                 (uint32_t)s_ram_overflow_drops, iso);
        append_log_jsonl_locked(line);
        ESP_LOGW(TAG, "SD RAM queue overflow (total drops=%" PRIu32 ")",
                 (uint32_t)s_ram_overflow_drops);
      }
    }

    if (got_item) {
      bool link_ok = (s_item.status_flag == SD_REC_STATUS_LIVE_OK);
      update_outage_tracker_locked(link_ok, !link_ok);
      if (!write_item_to_sd_locked(&s_item)) {
        io_failed = true;
        fail_reason = "write failed";
      }
    } else if (s_link_fn != NULL) {
      update_outage_tracker_locked(s_link_fn(s_replay_ctx), false);
    }

    TickType_t now = xTaskGetTickCount();
    if (s_dl_fd >= 0 && (now - s_dl_last_tick) >= pdMS_TO_TICKS(15000U)) {
      close_dl_fd_locked();
    }
    if (!io_failed &&
        (s_unflushed_bytes >= SD_FLUSH_BYTES_THRESH ||
         (s_unflushed_bytes > 0 &&
          (now - s_last_flush_tick) >= pdMS_TO_TICKS(SD_FLUSH_INTERVAL_MS)))) {
      if (!flush_active_files_locked()) {
        io_failed = true;
        fail_reason = "fsync failed";
      }
    }

    if (!io_failed &&
        (s_written_since_space >= SD_SPACE_CHECK_BYTES ||
         (now - last_space_tick) >= pdMS_TO_TICKS(SD_SPACE_CHECK_INTERVAL_MS))) {
      s_written_since_space = 0;
      last_space_tick = now;
      if (!refresh_space_and_state_locked()) {
        io_failed = true;
        fail_reason = "card unreadable";
      }
    }

    if (!io_failed &&
        (now - last_replay_tick) >= pdMS_TO_TICKS(SD_REPLAY_INTERVAL_MS)) {
      last_replay_tick = now;
      if (!replay_step_one_frame_locked()) {
        io_failed = true;
        fail_reason = "card removed";
      }
    }

    if (io_failed) {
      mark_sd_error_locked(fail_reason);
      last_probe_tick = xTaskGetTickCount();
      xSemaphoreGive(s_sd_mutex);
      continue;
    }

    xSemaphoreGive(s_sd_mutex);
  }
}

esp_err_t StorageManager_Init(void) {
  ensure_mutex();
  load_and_inc_boot_cnt();
  if (s_sd_queue == NULL) {
    s_sd_queue = xQueueCreate(SD_QUEUE_DEPTH, sizeof(sd_queue_item_t));
  }
  if (s_mounted) {
    return ESP_OK;
  }

  esp_err_t ret = initSDCard();
  if (ret == ESP_OK) {
    s_mounted = true;
    s_state = SD_STATE_MOUNTED;
    s_error_logged = false;
    s_outbox_loaded = false;
    if (refresh_space_and_state_locked()) {
      outbox_load_locked();
      s_accepting_frames = (s_state != SD_STATE_FULL);
      ESP_LOGI(TAG, "StorageManager initialized (boot=%" PRIu32 ", total=%" PRIu32 "MB, free=%" PRIu32 "MB, used=%u%%)",
               (uint32_t)s_boot_cnt, (uint32_t)(s_cached_total_kb / 1024U),
               (uint32_t)(s_cached_free_kb / 1024U), (unsigned)s_cached_used_pct);
      return ESP_OK;
    }
    deinitSDCard();
    s_mounted = false;
  }

  s_state = SD_STATE_ERROR;
  s_error_logged = true;
  s_accepting_frames = false;
  s_cached_total_kb = 0;
  s_cached_free_kb = 0;
  s_cached_used_pct = 0;
  ESP_LOGW(TAG, "StorageManager SD mount failed (0x%x) -> auto-probe every 15s", (unsigned)ret);
  return ret;
}

bool StorageManager_IsMounted(void) { return s_mounted; }

void StorageManager_GetStatus(sd_storage_status_t *out) {
  if (out == NULL) {
    return;
  }
  memset(out, 0, sizeof(*out));
  out->state = s_state;
  out->mounted = s_mounted;
  out->total_kb = s_cached_total_kb;
  out->free_kb = s_cached_free_kb;
  out->used_pct = s_cached_used_pct;
  out->boot_cnt = s_boot_cnt;
  out->outage_count = s_outage_count;
  out->replayed_frames = s_replayed_frames;
  out->ram_overflow_drops = s_ram_overflow_drops;
  if (s_cur_dir_rel[0] != '\0') {
    strlcpy(out->cur_dir, s_cur_dir_rel, sizeof(out->cur_dir));
    strlcpy(out->cur_file, s_cur_file_name, sizeof(out->cur_file));
  }
}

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
  if (!s_accepting_frames || !s_mounted || s_sd_queue == NULL || frame == NULL ||
      len < 10U || len > SD_FRAME_MAX_LEN) {
    return false;
  }
  /* Skip synthetic Stress Test frames (MSBIN v1/v4 bit0 = STRESS) */
  if (frame[0] == 0xAAU && frame[1] == 0x55U &&
      (frame[4] == 1U || frame[4] == 4U) && (frame[5] & 0x01U) != 0U) {
    return false;
  }

  /* Track fastest configured sampling period (smallest sample_us) from MSBIN v4 rate_hz */
  if (frame[0] == 0xAAU && frame[1] == 0x55U && frame[4] == 4U && len >= 22U) {
    uint16_t rate_hz = (uint16_t)frame[16] | ((uint16_t)frame[17] << 8);
    if (rate_hz > 0U) {
      uint32_t period_us = 1000000U / (uint32_t)rate_hz;
      if (period_us == 0U) period_us = 100U;
      if (s_cur_file_name[0] == '\0' || period_us < s_active_sample_us) {
        s_active_sample_us = period_us;
      }
    }
  }

  static sd_queue_item_t s_enq_item;
  if (s_sd_enq_mutex == NULL ||
      xSemaphoreTake(s_sd_enq_mutex, pdMS_TO_TICKS(10)) != pdTRUE) {
    s_ram_overflow_drops++;
    s_ram_overflow_pending_log = true;
    return false;
  }
  s_enq_item.len = (uint16_t)len;
  s_enq_item.status_flag = link_online ? SD_REC_STATUS_LIVE_OK : SD_REC_STATUS_LOST_ROOT;
  memcpy(s_enq_item.data, frame, len);
  BaseType_t sent = xQueueSend(s_sd_queue, &s_enq_item, 0);
  xSemaphoreGive(s_sd_enq_mutex);
  if (sent != pdTRUE) {
    s_ram_overflow_drops++;
    s_ram_overflow_pending_log = true;
    return false;
  }
  return true;
}

void StorageManager_StartTask(DataManager_t *data) {
  ensure_mutex();
  s_data_mgr = data;
  sync_data_mgr_error_codes(s_state);
  if (s_task_started) {
    return;
  }
  if (s_sd_queue == NULL) {
    s_sd_queue = xQueueCreate(SD_QUEUE_DEPTH, sizeof(sd_queue_item_t));
  }
  /* Always start task on CPU0 so CPU1 remains dedicated to high-rate gptimer ISR */
  if (xTaskCreatePinnedToCore(sd_storage_task, "sd_storage", 5120, data, 2,
                              NULL, 0) == pdPASS) {
    s_task_started = true;
  }
}

void StorageManager_LogEvent(const char *event_name, const char *detail_json) {
  if (!s_mounted || event_name == NULL || s_sd_mutex == NULL) {
    return;
  }
  if (xSemaphoreTake(s_sd_mutex, pdMS_TO_TICKS(300)) != pdTRUE) {
    return;
  }
  char iso[24];
  get_now_day_and_time(NULL, iso, NULL, NULL);
  char line[224];
  if (detail_json != NULL && detail_json[0] != '\0') {
    snprintf(line, sizeof(line), "{\"ev\":\"%.32s\",%.128s,\"ts\":\"%.23s\"}",
             event_name, detail_json, iso);
  } else {
    snprintf(line, sizeof(line), "{\"ev\":\"%.32s\",\"ts\":\"%.23s\"}",
             event_name, iso);
  }
  append_log_jsonl_locked(line);
  xSemaphoreGive(s_sd_mutex);
}

esp_err_t StorageManager_SafeEject(void) {
  ensure_mutex();
  s_accepting_frames = false;

  if (xSemaphoreTake(s_sd_mutex, pdMS_TO_TICKS(3000)) != pdTRUE) {
    return ESP_ERR_TIMEOUT;
  }

  if (s_mounted) {
    if (s_sd_queue != NULL) {
      static sd_queue_item_t s_eject_item;
      while (xQueueReceive(s_sd_queue, &s_eject_item, 0) == pdTRUE) {
        (void)write_item_to_sd_locked(&s_eject_item);
      }
    }
    close_active_files_locked(true, "safe_eject");
    deinitSDCard();
    s_mounted = false;
  }

  s_cur_day_tag[0] = '\0';
  s_cur_dir_rel[0] = '\0';
  s_cur_file_name[0] = '\0';
  s_cur_rel_path[0] = '\0';
  s_active_in_outbox = false;
  s_outbox_loaded = false;
  s_outbox_count = 0;
  s_cur_data_bytes = 0;
  s_session_bytes = 0;
  s_cached_total_kb = 0;
  s_cached_free_kb = 0;
  s_cached_used_pct = 0;
  s_state = SD_STATE_EJECTED;
  sync_data_mgr_error_codes(SD_STATE_EJECTED);

  ESP_LOGI(TAG, "SD Card safely unmounted (all queued data flushed & session closed cleanly)");
  xSemaphoreGive(s_sd_mutex);
  return ESP_OK;
}

esp_err_t StorageManager_Remount(void) {
  ensure_mutex();
  if (xSemaphoreTake(s_sd_mutex, pdMS_TO_TICKS(3000)) != pdTRUE) {
    return ESP_ERR_TIMEOUT;
  }

  if (s_mounted) {
    (void)refresh_space_and_state_locked();
    sync_data_mgr_error_codes(s_state);
    xSemaphoreGive(s_sd_mutex);
    return ESP_OK;
  }

  esp_err_t ret = initSDCard();
  if (ret == ESP_OK) {
    s_mounted = true;
    s_state = SD_STATE_MOUNTED;
    s_error_logged = false;
    s_cur_day_tag[0] = '\0';
    s_cur_dir_rel[0] = '\0';
    s_cur_file_name[0] = '\0';
    s_cur_rel_path[0] = '\0';
    s_active_in_outbox = false;
    s_outbox_loaded = false;
    s_cur_data_bytes = 0;
    s_session_bytes = 0;
    s_full_event_logged = false;
    if (refresh_space_and_state_locked()) {
      outbox_load_locked();
      s_accepting_frames = (s_state != SD_STATE_FULL);
      sync_data_mgr_error_codes(s_state);
      ESP_LOGI(TAG, "SD Card remounted OK (%" PRIu32 " MB free, used=%u%%)",
               (uint32_t)(s_cached_free_kb / 1024U), (unsigned)s_cached_used_pct);
      xSemaphoreGive(s_sd_mutex);
      return ESP_OK;
    }
    deinitSDCard();
    s_mounted = false;
  }

  s_state = SD_STATE_ERROR;
  s_accepting_frames = false;
  sync_data_mgr_error_codes(SD_STATE_ERROR);
  xSemaphoreGive(s_sd_mutex);
  return (ret != ESP_OK) ? ret : ESP_FAIL;
}

esp_err_t StorageManager_ResetCard(uint32_t *deleted_files_out) {
  if (deleted_files_out != NULL) {
    *deleted_files_out = 0;
  }
  ensure_mutex();
  if (xSemaphoreTake(s_sd_mutex, pdMS_TO_TICKS(5000)) != pdTRUE) {
    return ESP_ERR_TIMEOUT;
  }
  if (!s_mounted) {
    xSemaphoreGive(s_sd_mutex);
    return ESP_ERR_INVALID_STATE;
  }

  s_accepting_frames = false;
  if (s_sd_queue != NULL) {
    xQueueReset(s_sd_queue);
  }
  close_active_files_locked(true, "sd_reset");

  uint32_t deleted = 0;
  deleted += remove_dir_recursive_locked(SD_DATA_ROOT);
  deleted += remove_dir_recursive_locked(SD_LOG_ROOT);
  deleted += remove_dir_recursive_locked(SD_OUTBOX_ROOT);

  /* Also clean any legacy root folders and legacy replay.pos */
  DIR *root = opendir(MOUNT_POINT);
  if (root != NULL) {
    struct dirent *de;
    while ((de = readdir(root)) != NULL) {
      if (!is_legacy_root_folder(de->d_name)) {
        continue;
      }
      char path[80];
      snprintf(path, sizeof(path), MOUNT_POINT "/%.15s", de->d_name);
      deleted += remove_dir_recursive_locked(path);
    }
    closedir(root);
  }
  if (unlink(SD_LEGACY_REPLAY_POS_FILE) == 0) {
    deleted++;
  }

  s_cur_day_tag[0] = '\0';
  s_cur_dir_rel[0] = '\0';
  s_cur_file_name[0] = '\0';
  s_cur_rel_path[0] = '\0';
  s_active_in_outbox = false;
  s_outbox_loaded = true;
  s_outbox_count = 0;
  s_cur_data_bytes = 0;
  s_session_bytes = 0;
  s_outage_count = 0;
  s_replayed_frames = 0;
  s_ram_overflow_drops = 0;
  s_last_cap_alert_us = 0;
  s_full_event_logged = false;

  (void)refresh_space_and_state_locked();
  sync_data_mgr_error_codes(s_state);
  s_accepting_frames = (s_mounted && s_state != SD_STATE_FULL);

  if (deleted_files_out != NULL) {
    *deleted_files_out = deleted;
  }
  ESP_LOGI(TAG, "SD Card reset completed (deleted %" PRIu32 " files, free=%" PRIu32 "MB)",
           deleted, (uint32_t)(s_cached_free_kb / 1024U));
  xSemaphoreGive(s_sd_mutex);
  return ESP_OK;
}

static void emit_file_entry(char *out_buf, size_t out_sz, size_t *pos,
                            int skip, int page_size, int *total, int *emitted,
                            bool *has_more, const char *rel_path, unsigned long fsize) {
  if (*total >= skip && *emitted < page_size) {
    char entry[128];
    int n = snprintf(entry, sizeof(entry), "%s{\"p\":\"%.90s\",\"s\":%lu}",
                     *emitted == 0 ? "" : ",", rel_path, fsize);
    if (n > 0 && *pos + (size_t)n + 2U < out_sz) {
      memcpy(out_buf + *pos, entry, (size_t)n);
      *pos += (size_t)n;
      (*emitted)++;
    } else {
      *has_more = true;
    }
  } else if (*total >= skip + page_size) {
    *has_more = true;
  }
  (*total)++;
}

esp_err_t StorageManager_ListFilesJson(char *out_buf, size_t out_sz,
                                       int page, int page_size,
                                       bool *has_more_out, int *total_out) {
  if (out_buf == NULL || out_sz < 4) {
    return ESP_ERR_INVALID_ARG;
  }
  if (has_more_out) *has_more_out = false;
  if (total_out) *total_out = 0;
  if (page < 0) page = 0;
  if (page_size <= 0) page_size = 5;

  ensure_mutex();
  if (xSemaphoreTake(s_sd_mutex, pdMS_TO_TICKS(3000)) != pdTRUE) {
    return ESP_ERR_TIMEOUT;
  }
  if (!s_mounted) {
    snprintf(out_buf, out_sz, "[]");
    xSemaphoreGive(s_sd_mutex);
    return ESP_ERR_INVALID_STATE;
  }

  (void)flush_active_files_locked();

  int skip = page * page_size;
  int total = 0;
  int emitted = 0;
  bool has_more = false;
  bool done_scan = false;
  size_t pos = 0;
  out_buf[pos++] = '[';

  /* 1. List .msb files inside /sdcard/data/<YYMMDD|BOOTNNNN>/
   * Collect subfolder names first & close data_dir before opening each subfolder
   * so only 1 FatFs DIR (~500 B heap) is open at a time (avoids nested DIR spikes).
   * Also skip stat() for entries outside [skip, skip + page_size) and early-exit
   * once we have emitted page_size items and confirmed has_more, preventing
   * s_sd_mutex / mesh_tcp starvation during 1000 Hz streaming. */
  char data_subdirs[32][16];
  int data_subdir_cnt = 0;
  DIR *data_dir = opendir(SD_DATA_ROOT);
  if (data_dir != NULL) {
    struct dirent *de;
    while ((de = readdir(data_dir)) != NULL && data_subdir_cnt < 32) {
      if (!is_data_sub_folder(de->d_name)) continue;
      snprintf(data_subdirs[data_subdir_cnt], sizeof(data_subdirs[0]), "%.15s",
               de->d_name);
      data_subdir_cnt++;
    }
    closedir(data_dir);
  }

  for (int si = 0; si < data_subdir_cnt && !done_scan; si++) {
    char sub_path[64];
    snprintf(sub_path, sizeof(sub_path), SD_DATA_ROOT "/%.15s", data_subdirs[si]);
    DIR *sd = opendir(sub_path);
    if (sd == NULL) continue;
    struct dirent *fe;
    while ((fe = readdir(sd)) != NULL) {
      if (strcmp(fe->d_name, ".") == 0 || strcmp(fe->d_name, "..") == 0) continue;
      if (fe->d_type == DT_DIR) continue;
      if (total < skip) {
        total++;
        continue;
      }
      if (emitted >= page_size) {
        has_more = true;
        total++;
        done_scan = true;
        break;
      }
      char fpath[144];
      snprintf(fpath, sizeof(fpath), "%.60s/%.64s", sub_path, fe->d_name);
      struct stat st;
      if (stat(fpath, &st) != 0 || S_ISDIR(st.st_mode)) continue;
      char rel[96];
      snprintf(rel, sizeof(rel), "data/%.15s/%.64s", data_subdirs[si], fe->d_name);
      emit_file_entry(out_buf, out_sz, &pos, skip, page_size, &total, &emitted,
                      &has_more, rel, (unsigned long)st.st_size);
      if (has_more) {
        done_scan = true;
        break;
      }
    }
    closedir(sd);
  }

  /* 2. List .jsonl files inside /sdcard/log/ */
  if (!done_scan) {
    DIR *log_dir = opendir(SD_LOG_ROOT);
    if (log_dir != NULL) {
      struct dirent *le;
      while ((le = readdir(log_dir)) != NULL) {
        if (strcmp(le->d_name, ".") == 0 || strcmp(le->d_name, "..") == 0) continue;
        if (le->d_type == DT_DIR) continue;
        if (total < skip) {
          total++;
          continue;
        }
        if (emitted >= page_size) {
          has_more = true;
          total++;
          done_scan = true;
          break;
        }
        char fpath[112];
        snprintf(fpath, sizeof(fpath), SD_LOG_ROOT "/%.64s", le->d_name);
        struct stat st;
        if (stat(fpath, &st) != 0 || S_ISDIR(st.st_mode)) continue;
        char rel[80];
        snprintf(rel, sizeof(rel), "log/%.64s", le->d_name);
        emit_file_entry(out_buf, out_sz, &pos, skip, page_size, &total, &emitted,
                        &has_more, rel, (unsigned long)st.st_size);
        if (has_more) {
          done_scan = true;
          break;
        }
      }
      closedir(log_dir);
    }
  }

  /* 3. Backward-compatible listing of legacy /sdcard/<YYYY-MM-DD>/<HH>/ files */
  if (!done_scan) {
    char legacy_days[16][16];
    int legacy_day_cnt = 0;
    DIR *root = opendir(MOUNT_POINT);
    if (root != NULL) {
      struct dirent *de;
      while ((de = readdir(root)) != NULL && legacy_day_cnt < 16) {
        if (!is_legacy_root_folder(de->d_name)) continue;
        snprintf(legacy_days[legacy_day_cnt], sizeof(legacy_days[0]), "%.15s",
                 de->d_name);
        legacy_day_cnt++;
      }
      closedir(root);
    }

    for (int di = 0; di < legacy_day_cnt && !done_scan; di++) {
      char dpath[64];
      snprintf(dpath, sizeof(dpath), MOUNT_POINT "/%.15s", legacy_days[di]);
      char hours[24][4];
      int hour_cnt = 0;
      DIR *dd = opendir(dpath);
      if (dd != NULL) {
        struct dirent *he;
        while ((he = readdir(dd)) != NULL && hour_cnt < 24) {
          if (!is_digits_n(he->d_name, 2)) continue;
          snprintf(hours[hour_cnt], sizeof(hours[0]), "%.2s", he->d_name);
          hour_cnt++;
        }
        closedir(dd);
      }

      for (int hi = 0; hi < hour_cnt && !done_scan; hi++) {
        char hpath[80];
        snprintf(hpath, sizeof(hpath), MOUNT_POINT "/%.15s/%.2s",
                 legacy_days[di], hours[hi]);
        DIR *hd = opendir(hpath);
        if (hd == NULL) continue;
        struct dirent *fe;
        while ((fe = readdir(hd)) != NULL) {
          if (strcmp(fe->d_name, ".") == 0 || strcmp(fe->d_name, "..") == 0) continue;
          if (fe->d_type == DT_DIR) continue;
          if (total < skip) {
            total++;
            continue;
          }
          if (emitted >= page_size) {
            has_more = true;
            total++;
            done_scan = true;
            break;
          }
          char fpath[144];
          snprintf(fpath, sizeof(fpath), "%.78s/%.48s", hpath, fe->d_name);
          struct stat st;
          if (stat(fpath, &st) != 0 || S_ISDIR(st.st_mode)) continue;
          char rel[80];
          snprintf(rel, sizeof(rel), "%.15s/%.2s/%.48s", legacy_days[di],
                   hours[hi], fe->d_name);
          emit_file_entry(out_buf, out_sz, &pos, skip, page_size, &total, &emitted,
                          &has_more, rel, (unsigned long)st.st_size);
          if (has_more) {
            done_scan = true;
            break;
          }
        }
        closedir(hd);
      }
    }
  }

  out_buf[pos++] = ']';
  out_buf[pos] = '\0';
  if (has_more_out) *has_more_out = has_more;
  if (total_out) *total_out = total;

  xSemaphoreGive(s_sd_mutex);
  return ESP_OK;
}

static bool is_safe_rel_path(const char *rel) {
  if (rel == NULL || rel[0] == '\0' || rel[0] == '/' || rel[0] == '\\') {
    return false;
  }
  if (strstr(rel, "..") != NULL) {
    return false;
  }
  return strlen(rel) < 112U;
}

esp_err_t StorageManager_ReadChunkB64(const char *rel_path, uint32_t offset,
                                      uint16_t max_raw_bytes, char *b64_out,
                                      size_t b64_sz, uint32_t *file_size_out,
                                      uint16_t *raw_read_out, bool *eof_out) {
  if (!is_safe_rel_path(rel_path) || b64_out == NULL || b64_sz < 8U) {
    return ESP_ERR_INVALID_ARG;
  }
  if (max_raw_bytes == 0U || max_raw_bytes > 512U) {
    max_raw_bytes = 480U;
  }
  if (file_size_out) *file_size_out = 0;
  if (raw_read_out) *raw_read_out = 0;
  if (eof_out) *eof_out = true;
  b64_out[0] = '\0';

  ensure_mutex();
  if (xSemaphoreTake(s_sd_mutex, pdMS_TO_TICKS(3000)) != pdTRUE) {
    return ESP_ERR_TIMEOUT;
  }
  if (!s_mounted) {
    xSemaphoreGive(s_sd_mutex);
    return ESP_ERR_INVALID_STATE;
  }

  if (offset == 0U) {
    (void)flush_active_files_locked();
  }

  char full_path[128];
  snprintf(full_path, sizeof(full_path), MOUNT_POINT "/%.111s", rel_path);

  if (s_dl_fd < 0 || strcmp(s_dl_path, full_path) != 0 || offset == 0U) {
    close_dl_fd_locked();
    struct stat st;
    if (stat(full_path, &st) != 0 || S_ISDIR(st.st_mode)) {
      xSemaphoreGive(s_sd_mutex);
      return ESP_ERR_NOT_FOUND;
    }
    s_dl_fsize = (uint32_t)st.st_size;
    if (offset >= s_dl_fsize) {
      if (file_size_out) *file_size_out = s_dl_fsize;
      if (eof_out) *eof_out = true;
      xSemaphoreGive(s_sd_mutex);
      return ESP_OK;
    }
    s_dl_fd = open(full_path, O_RDONLY);
    if (s_dl_fd < 0) {
      xSemaphoreGive(s_sd_mutex);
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
    xSemaphoreGive(s_sd_mutex);
    return ESP_OK;
  }

  if (lseek(s_dl_fd, (off_t)offset, SEEK_SET) < 0) {
    close_dl_fd_locked();
    xSemaphoreGive(s_sd_mutex);
    return ESP_FAIL;
  }

  uint8_t raw_buf[512];
  ssize_t rd = read(s_dl_fd, raw_buf, max_raw_bytes);
  if (rd < 0) {
    close_dl_fd_locked();
    xSemaphoreGive(s_sd_mutex);
    return ESP_FAIL;
  }

  size_t b64_len = 0;
  if (rd > 0) {
    if (mbedtls_base64_encode((unsigned char *)b64_out, b64_sz, &b64_len,
                              raw_buf, (size_t)rd) != 0) {
      b64_out[0] = '\0';
      close_dl_fd_locked();
      xSemaphoreGive(s_sd_mutex);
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

  xSemaphoreGive(s_sd_mutex);
  return ESP_OK;
}
