#ifndef STORAGE_MANAGER_H
#define STORAGE_MANAGER_H

#include "DataManager.h"
#include "esp_err.h"
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/** Status flag written into each record of /sdcard/YYYYMMDD/HH/data.msb */
typedef enum {
  SD_REC_STATUS_LIVE_OK = 0x00,
  SD_REC_STATUS_LOST_ROOT = 0x01,
  SD_REC_STATUS_LOST_SERVER = 0x02,
} sd_record_status_t;

/** Callback used by Replay worker to re-transmit buffered MSBIN frames when link recovers. */
typedef bool (*sd_replay_send_fn)(const uint8_t *frame, size_t len, void *context);

/** Callback returning whether upstream link (Root TCP) is currently online. */
typedef bool (*sd_link_online_fn)(void *context);

/** Mount SD card and initialize storage state. */
esp_err_t StorageManager_Init(void);

/** Check whether SD card is mounted and ready. */
bool StorageManager_IsMounted(void);

/** Legacy helper: append a text line to a file under /sdcard. */
esp_err_t StorageManager_AppendToFile(const char *filepath, const char *data);

/** Register upstream link probe and replay sender callbacks (called by FunctionManager). */
void StorageManager_SetReplayHandlers(sd_link_online_fn link_fn,
                                      sd_replay_send_fn send_fn,
                                      void *context);

/**
 * @brief Non-blocking enqueue of an MSBIN frame for continuous SD logging.
 *        Always writes to /sdcard/YYYYMMDD/HH/data.msb.
 *        When link_online is false, marks SD_REC_STATUS_LOST_ROOT and also queues
 *        into retry.msb + outage.csv for automatic replay on reconnect.
 */
bool StorageManager_EnqueueFrame(const uint8_t *frame, size_t len, bool link_online);

/** Start background SD writer + 50% ring retention + store-and-forward replay task. */
void StorageManager_StartTask(DataManager_t *data);

#ifdef __cplusplus
}
#endif

#endif // STORAGE_MANAGER_H
