#ifndef MESH_HIGHRATE_H
#define MESH_HIGHRATE_H

#include "MeshManager.h"
#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "sdkconfig.h"
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifndef CONFIG_MESH_SEND_FREQ_HZ
#define CONFIG_MESH_SEND_FREQ_HZ 1
#endif

#if CONFIG_MESH_SEND_FREQ_HZ > 10000
#error "CONFIG_MESH_SEND_FREQ_HZ vuot qua gioi han toi da 10000 Hz! Hay chinh lai trong menuconfig (0..10000 Hz)."
#endif
#if CONFIG_MESH_SEND_FREQ_HZ < 0
#error "CONFIG_MESH_SEND_FREQ_HZ khong hop le (< 0 Hz)! Hay chinh lai trong menuconfig (0..10000 Hz)."
#endif

#define MESH_SEND_FREQ_MIN_HZ 0
#define MESH_SEND_FREQ_MAX_HZ 10000
#define MESH_BATCH_THRESHOLD_HZ 10
#define MESH_HIGHRATE_MAX_BATCH_SAMPLES 400
#define MESH_HIGHRATE_JSON_MAX_SAMPLES 50
#define MESH_HIGHRATE_B64_MAX_SAMPLES 100

/* Unified MSBIN binary framing (coexists cleanly with control JSON '\n' lines):
 *   0xAA 0x55 <payload_len:u16_le> <ver:u8> <payload...> <crc16_ccitt:u16_le>
 *   ver = 1: Legacy High-rate / Stress-test burst (i16 samples)
 *   ver = 2: Legacy Normal Sensor Telemetry (all ports + status combined)
 *   ver = 3: Root Coordinator Status (mac, ver, channel, uptime, queue/frame stats, heap, err[])
 *   ver = 4: Unified Per-Port Sensor Data (1..10000 Hz; float32 multi-field OR int16 high-rate batch)
 *   ver = 5: Node Status & Health (0.5..1 Hz + event-driven: bat, charging, rails, rssi, heap, err[])
 */
#define MESH_BIN_SYNC0 0xAAU
#define MESH_BIN_SYNC1 0x55U
#define MESH_BIN_VERSION 1U
#define MESH_BIN_VER_BURST 1U
#define MESH_BIN_VER_TELEMETRY 2U
#define MESH_BIN_VER_ROOT_STATUS 3U
#define MESH_BIN_VER_SENSOR 4U
#define MESH_BIN_VER_NODE_STATUS 5U
#define MESH_BIN_FLAG_STRESS 0x01U
#define MESH_BIN_FLAG_WAVE_SINE 0x02U
#define MESH_V4_FLAG_STRESS 0x01U
#define MESH_V4_FLAG_WAVE_SINE 0x02U
#define MESH_V4_FLAG_FMT_FLOAT32 0x04U
#define MESH_V4_FLAG_RTC_VALID 0x08U
#define MESH_V4_FLAG_REPLAY 0x10U
#define MESH_V5_FLAG_CHARGING 0x01U
#define MESH_V5_FLAG_RTC_VALID 0x02U
#define MESH_V5_FLAG_RAIL_5V 0x04U
#define MESH_V5_FLAG_RAIL_3V3 0x08U
#define MESH_V5_FLAG_EVENT 0x10U
#define MESH_V5_FLAG_REPLAY 0x20U
#define MESH_V5_FLAG_PPS_ENABLED 0x40U
#define MESH_V5_FLAG_PPS_ACTIVE 0x80U
#define MESH_BIN_MIN_PAYLOAD_LEN 24U
#define MESH_BIN_PAYLOAD_HDR_LEN 30U
#define MESH_BIN_V2_HDR_LEN 24U
#define MESH_BIN_V3_HDR_LEN 38U
#define MESH_BIN_V4_HDR_LEN 32U
#define MESH_BIN_V5_HDR_LEN 28U
#define MESH_BIN_FRAME_OVERHEAD 36U /* v1: 2 sync + 2 len + 30 hdr + 2 crc16 */
#define MESH_BIN_V4_FRAME_OVERHEAD 38U /* v4: 2 sync + 2 len + 32 hdr + 2 crc16 */
#define MESH_BIN_MIN_FRAME_LEN (MESH_BIN_MIN_PAYLOAD_LEN + 6U)
#define MESH_BIN_MAX_PAYLOAD_LEN \
  (MESH_BIN_V4_HDR_LEN + MESH_HIGHRATE_MAX_BATCH_SAMPLES * 2U)

/*
 * Real oscilloscope test waveforms: fixed 1000 samples per full cycle across ALL freq_hz.
 * Signal frequency scales proportionally with sampling rate (f_wave = freq_hz / 1000):
 *  - 10 kHz -> 10 Hz wave (12 cycles in 1.2s)
 *  -  5 kHz ->  5 Hz wave ( 6 cycles in 1.2s)
 *  -  1 kHz ->  1 Hz wave (12 cycles in 12s, 1.2 cycles in 1.2s)
 *  - 500 Hz -> 0.5Hz wave ( 6 cycles in 12s)
 */
#define MESH_STRESS_CYCLE_SAMPLES 1000U
#define MESH_STRESS_TRIANGLE_STEP 1
#define MESH_STRESS_TRIANGLE_HALF (MESH_STRESS_CYCLE_SAMPLES / 2U) /* 500 */
#define MESH_STRESS_SINE_PEAK 1000U

typedef struct {
  uint32_t seq;
  uint64_t t0_ms;
  int64_t t0_esp_us; /* Raw esp_timer_get_time() captured in ISR at sample[0] */
  uint16_t rate_hz;
  uint16_t scale;
  uint16_t peak;
  uint16_t count;
  uint8_t port;
  uint8_t sensor_type;
  uint8_t field_count;
  bool stress_test;
  mesh_stress_wave_t wave_type;
  mesh_highrate_encoding_t encoding;
  int16_t samples[MESH_HIGHRATE_MAX_BATCH_SAMPLES];
} mesh_highrate_batch_t;

typedef struct {
  uint8_t version;
  uint8_t flags;
  uint8_t mesh_level;
  uint8_t port;
  uint8_t sensor_type;
  uint8_t field_count;
  uint8_t mac_raw[6];
  char mac_str[18];
  uint16_t rate_hz;
  uint16_t scale;
  uint16_t peak;
  uint16_t sample_count;
  uint32_t seq;
  uint64_t t0_ms;
} mesh_bin_header_t;

typedef void (*mesh_highrate_wake_fn)(void *context);
typedef void (*mesh_highrate_wake_isr_fn)(void *context,
                                          BaseType_t *high_task_awoken);

esp_err_t mesh_highrate_init(mesh_highrate_wake_fn wake_cb,
                             mesh_highrate_wake_isr_fn wake_isr_cb,
                             void *wake_ctx);
void mesh_highrate_deinit(void);

esp_err_t mesh_highrate_configure(uint16_t freq_hz, bool stress_test,
                                  mesh_highrate_encoding_t encoding);
esp_err_t mesh_highrate_configure_wave(uint16_t freq_hz,
                                       mesh_stress_wave_t wave,
                                       mesh_highrate_encoding_t encoding);
esp_err_t mesh_highrate_apply_saved_or_default(mesh_highrate_encoding_t encoding,
                                               bool init_stress);
bool mesh_highrate_has_saved_nvs_config(void);
esp_err_t mesh_highrate_set_port_freq_hz(uint8_t port, uint16_t freq_hz);
esp_err_t mesh_highrate_set_all_port_freqs(const uint16_t freqs[3]);
uint16_t mesh_highrate_get_port_freq_hz(uint8_t port);
uint16_t mesh_highrate_get_freq_hz(void);
bool mesh_highrate_is_stress_test(void);
mesh_stress_wave_t mesh_highrate_get_stress_wave(void);
bool mesh_highrate_is_batching(void);
uint16_t mesh_highrate_get_batch_size(void);
bool mesh_highrate_is_stream_active(void);
mesh_highrate_encoding_t mesh_highrate_get_encoding(void);

void mesh_highrate_set_sample_source(mesh_highrate_sample_fn fn, void *context);
void mesh_highrate_set_mode_change_cb(mesh_mode_change_cb_t cb, void *context);
void mesh_highrate_update_cached_sensor(uint8_t port, float value, bool valid);
void mesh_highrate_update_cached_sensor_multi(uint8_t port, uint8_t sensor_type,
                                              uint8_t field_count,
                                              const float *values, bool valid);
void mesh_highrate_update_cached_sensor_type(uint8_t port, uint8_t sensor_type);
void mesh_highrate_set_sensor_port(uint8_t port);
uint8_t mesh_highrate_get_sensor_port(void);

bool mesh_highrate_pop_batch(mesh_highrate_batch_t *out_batch);
void mesh_highrate_check_health(void);
void mesh_highrate_clear_queue(void);
uint32_t mesh_highrate_get_dropped_batches(void);

/** Encode a batch as MSBIN v1 binary (default), Base64 JSON, or JSON array. */
int mesh_highrate_encode_batch(uint8_t *buffer, size_t capacity,
                               const mesh_highrate_batch_t *batch,
                               bool *out_is_binary);

/** CRC16-CCITT (poly 0x1021, init 0xFFFF) shared across Node, Root, Gateway, PC. */
uint16_t mesh_highrate_crc16(const uint8_t *data, size_t len);

/** Quick check + full header/CRC validation for MSBIN binary frames (v1/v2/v3). */
bool mesh_highrate_is_binary_frame(const uint8_t *frame, size_t len);
bool mesh_highrate_parse_binary_header(const uint8_t *frame, size_t len,
                                       mesh_bin_header_t *out_hdr);
bool mesh_highrate_parse_binary_origin(const uint8_t *frame, size_t len,
                                       uint8_t *out_ver, char *mac_out,
                                       size_t mac_cap, uint32_t *out_seq,
                                       int *out_level);

#endif /* MESH_HIGHRATE_H */
