#ifndef SD_STORAGE_H
#define SD_STORAGE_H

#include "app_state.h"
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

typedef bool (*gw_sd_replay_send_fn)(const uint8_t *frame, size_t len, void *context);

typedef void (*gw_sd_outage_cb_t)(const char *start_iso, const char *end_iso,
                                  uint32_t duration_s, const char *reason,
                                  uint32_t buffered_frames, void *context);

typedef struct {
  bool mounted;
  uint32_t total_kb;
  uint32_t free_kb;
  uint8_t used_pct;
  bool replaying;
  uint32_t outage_count;
  uint32_t replayed_frames;
} gw_sd_status_t;

/** Start Gateway continuous SD logging + 50% ring retention + Server replay task. */
void sd_storage_start(dm_ws_t *ws_state, gw_sd_replay_send_fn replay_fn, void *replay_ctx);

/** Optional callback invoked on outage recovery (in addition to outage.csv). */
void sd_storage_set_outage_cb(gw_sd_outage_cb_t cb, void *context);

/** Non-blocking cached snapshot of SD card health & replay state. */
void sd_storage_get_status(gw_sd_status_t *out);

/** True if SD card is mounted and SD logger task is active. */
bool sd_storage_is_ready(void);

/**
 * @brief Non-blocking enqueue of a verified MSBIN frame received from Root UART.
 *        Always archived to /sdcard/YYYYMMDD/HH/data.msb.
 *        When ws_connected is false, marked LOST_SERVER (0x02), appended to retry.msb,
 *        and tracked in outage.csv for automatic replay once WebSocket reconnects.
 */
bool sd_storage_enqueue_frame(const uint8_t *frame, size_t len, bool ws_connected);

#ifdef __cplusplus
}
#endif

#endif // SD_STORAGE_H
