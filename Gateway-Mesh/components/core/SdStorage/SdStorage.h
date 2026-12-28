#ifndef SD_STORAGE_H
#define SD_STORAGE_H

#include "app_state.h"
#include "esp_err.h"
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
  GW_SD_STATUS_LIVE_OK = 0x00,
  GW_SD_STATUS_LOST_ROOT = 0x01,
  GW_SD_STATUS_LOST_SERVER = 0x02,
} gw_sd_record_status_t;

typedef enum {
  GW_SD_STATE_MOUNTED = 0, /**< Mounted and logging normally (used < 80%) */
  GW_SD_STATE_LOW = 1,     /**< Mounted, used >= 80% (ring-buffer active, red alert) */
  GW_SD_STATE_FULL = 2,    /**< Mounted, free < 2% after pruning -> logging paused */
  GW_SD_STATE_EJECTED = 3, /**< Safely unmounted by user */
  GW_SD_STATE_ERROR = 4,   /**< Missing card or mount/IO error */
} gw_sd_state_t;

typedef bool (*gw_sd_replay_send_fn)(const uint8_t *frame, size_t len, void *context);

typedef void (*gw_sd_outage_cb_t)(const char *start_iso, const char *end_iso,
                                  uint32_t duration_s, const char *reason,
                                  uint32_t buffered_frames, void *context);

typedef struct {
  gw_sd_state_t state;
  bool mounted;
  uint32_t total_kb;
  uint32_t free_kb;
  uint8_t used_pct;
  bool replaying;
  uint32_t boot_cnt;
  uint32_t outage_count;
  uint32_t replayed_frames;
  uint32_t ram_overflow_drops;
  char cur_dir[32];
  char cur_file[48];
} gw_sd_status_t;

/** Start Gateway continuous SD logging (ring@80%, 10MB split, 1KB/2s fsync, /data + /log + /outbox/pending.idx). */
void sd_storage_start(dm_ws_t *ws_state, gw_sd_replay_send_fn replay_fn, void *replay_ctx);

/** Optional callback invoked on outage recovery (in addition to /log/<day>.jsonl). */
void sd_storage_set_outage_cb(gw_sd_outage_cb_t cb, void *context);

/** Non-blocking cached snapshot of SD card health & replay state. */
void sd_storage_get_status(gw_sd_status_t *out);

/** Human-readable lowercase state string ("mounted"|"low"|"full"|"ejected"|"error"). */
const char *sd_storage_state_to_str(gw_sd_state_t state);

/** True if SD card is mounted and ready for logging. */
bool sd_storage_is_ready(void);

/** Non-blocking enqueue of a verified MSBIN frame received from Root UART. */
bool sd_storage_enqueue_frame(const uint8_t *frame, size_t len, bool ws_connected);

/** Flush RAM queue, write session_end(closed_cleanly=true), and unmount SD safely (keeps SPI2 bus alive). */
esp_err_t sd_storage_safe_eject(void);

/** Remount SD card after safe eject or insertion without rebooting. */
esp_err_t sd_storage_remount(void);

/** Clear all recorded data (/data, /log, /outbox, and legacy folders) while keeping FAT32. */
esp_err_t sd_storage_reset_card(uint32_t *deleted_files_out);

/** List files under /sdcard/data/, /sdcard/log/ (and legacy folders) into compact JSON array. */
esp_err_t sd_storage_list_files_json(char *out_buf, size_t out_sz,
                                     int page, int page_size,
                                     bool *has_more_out, int *total_out);

/** Read a file chunk at offset and Base64-encode it for WebSocket download. */
esp_err_t sd_storage_read_chunk_b64(const char *rel_path, uint32_t offset,
                                    uint16_t max_raw_bytes, char *b64_out,
                                    size_t b64_sz, uint32_t *file_size_out,
                                    uint16_t *raw_read_out, bool *eof_out);

#ifdef __cplusplus
}
#endif

#endif // SD_STORAGE_H
