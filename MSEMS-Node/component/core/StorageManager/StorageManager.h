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

/** Status flag written into each record of /sdcard/data/<YYMMDD|BOOTNNNN>/<file>.msb */
typedef enum {
  SD_REC_STATUS_LIVE_OK = 0x00,
  SD_REC_STATUS_LOST_ROOT = 0x01,
  SD_REC_STATUS_LOST_SERVER = 0x02,
} sd_record_status_t;

/** Unified SD lifecycle state reported to OLED, MSBIN v5, and Web Dashboard. */
typedef enum {
  SD_STATE_MOUNTED = 0,  /**< Mounted and logging normally (used < 80%) */
  SD_STATE_LOW = 1,      /**< Mounted, used >= 80% (ring-buffer active, red alert) */
  SD_STATE_FULL = 2,     /**< Mounted, free < 2% after pruning -> logging paused */
  SD_STATE_EJECTED = 3,  /**< Safely unmounted by user (not an error) */
  SD_STATE_ERROR = 4,    /**< Missing card or mount/IO error */
} sd_card_state_t;

typedef struct {
  sd_card_state_t state;
  bool mounted;
  uint32_t total_kb;
  uint32_t free_kb;
  uint8_t used_pct;
  uint32_t boot_cnt;
  uint32_t outage_count;
  uint32_t replayed_frames;
  uint32_t ram_overflow_drops;
  char cur_dir[32];
  char cur_file[48];
} sd_storage_status_t;

/** Callback used by Replay worker to re-transmit buffered MSBIN frames when link recovers. */
typedef bool (*sd_replay_send_fn)(const uint8_t *frame, size_t len, void *context);

/** Callback returning whether upstream link (Root TCP) is currently online. */
typedef bool (*sd_link_online_fn)(void *context);

/** Mount SD card, increment NVS boot_cnt, and initialize storage state. */
esp_err_t StorageManager_Init(void);

/** Check whether SD card is currently mounted. */
bool StorageManager_IsMounted(void);

/** Non-blocking snapshot of SD card health, space, boot count, and current session. */
void StorageManager_GetStatus(sd_storage_status_t *out);

/** Human-readable lowercase state string ("mounted"|"low"|"full"|"ejected"|"error"). */
const char *StorageManager_StateToStr(sd_card_state_t state);

/** Legacy helper: append a text line to a file under /sdcard. */
esp_err_t StorageManager_AppendToFile(const char *filepath, const char *data);

/** Register upstream link probe and replay sender callbacks (called by FunctionManager). */
void StorageManager_SetReplayHandlers(sd_link_online_fn link_fn,
                                      sd_replay_send_fn send_fn,
                                      void *context);

/**
 * @brief Non-blocking enqueue of an MSBIN frame for continuous SD logging.
 *        Writes once to /sdcard/data/<YYMMDD|BOOTNNNN>/<node_id>_<unix_s|BOOT>_<sample_us>.msb
 *        (rotates at 10 MB, 1 KB write buffer + 1 KB / 2 s fsync).
 *        When link_online is false, marks SD_REC_STATUS_LOST_ROOT and registers the byte offset
 *        in /sdcard/outbox/pending.idx for pointer-based Store-and-Forward replay on reconnect.
 */
bool StorageManager_EnqueueFrame(const uint8_t *frame, size_t len, bool link_online);

/** Start background SD writer + 80% ring-buffer monitor + pointer-based replay task. */
void StorageManager_StartTask(DataManager_t *data);

/** Log a custom event line (e.g. rtc_sync) into current /sdcard/log/<day>.jsonl. */
void StorageManager_LogEvent(const char *event_name, const char *detail_json);

/**
 * @brief Safe Eject: stops accepting new frames, drains RAM queue completely to SD,
 *        writes session_end (closed_cleanly=true) into /sdcard/log/, flushes/fsyncs/closes
 *        all files, and cleanly unmounts the SD card (transitions to SD_STATE_EJECTED).
 */
esp_err_t StorageManager_SafeEject(void);

/**
 * @brief Remount SD card after safe eject or re-insertion without rebooting.
 */
esp_err_t StorageManager_Remount(void);

/**
 * @brief Clear all recorded data (/data, /log, /outbox, and legacy folders) while keeping FAT32.
 */
esp_err_t StorageManager_ResetCard(uint32_t *deleted_files_out);

/**
 * @brief List files inside /sdcard/data/, /sdcard/log/ (and legacy folders) into compact JSON array:
 *        [{"p":"data/261228/9451DC30369C_1798416000_1000000.msb","s":12345},...]
 */
esp_err_t StorageManager_ListFilesJson(char *out_buf, size_t out_sz,
                                       int page, int page_size,
                                       bool *has_more_out, int *total_out);

/**
 * @brief Read a file chunk at offset and Base64-encode it for remote download.
 */
esp_err_t StorageManager_ReadChunkB64(const char *rel_path, uint32_t offset,
                                      uint16_t max_raw_bytes, char *b64_out,
                                      size_t b64_sz, uint32_t *file_size_out,
                                      uint16_t *raw_read_out, bool *eof_out);

#ifdef __cplusplus
}
#endif

#endif // STORAGE_MANAGER_H
