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

/** Start Gateway continuous SD logging + 50% ring retention + Server replay task. */
void sd_storage_start(dm_ws_t *ws_state, gw_sd_replay_send_fn replay_fn, void *replay_ctx);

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
