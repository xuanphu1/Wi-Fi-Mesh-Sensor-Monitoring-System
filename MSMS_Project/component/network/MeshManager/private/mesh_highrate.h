#ifndef MESH_HIGHRATE_H
#define MESH_HIGHRATE_H

#include "MeshManager.h"
#include "esp_err.h"
#include "sdkconfig.h"
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifndef CONFIG_MESH_SEND_FREQ_HZ
#define CONFIG_MESH_SEND_FREQ_HZ 1
#endif

#if CONFIG_MESH_SEND_FREQ_HZ > 1000
#error "CONFIG_MESH_SEND_FREQ_HZ vuot qua gioi han toi da 1000 Hz! Hay chinh lai trong menuconfig (0..1000 Hz)."
#endif
#if CONFIG_MESH_SEND_FREQ_HZ < 0
#error "CONFIG_MESH_SEND_FREQ_HZ khong hop le (< 0 Hz)! Hay chinh lai trong menuconfig (0..1000 Hz)."
#endif

#define MESH_SEND_FREQ_MIN_HZ 0
#define MESH_SEND_FREQ_MAX_HZ 1000
#define MESH_BATCH_THRESHOLD_HZ 10
#define MESH_BATCH_TARGET_PKT_HZ 10
#define MESH_HIGHRATE_MAX_BATCH_SAMPLES 100
#define MESH_HIGHRATE_JSON_MAX_SAMPLES 50

/* Smooth triangle wave parameters for Stress Test (step = 1 per sample, 1 full cycle = 1s for freq >= 4 Hz). */
#define MESH_STRESS_TRIANGLE_STEP 1
#define MESH_STRESS_TRIANGLE_MIN_HALF 2

typedef struct {
  uint32_t seq;
  uint64_t t0_ms;
  uint16_t rate_hz;
  uint16_t scale;
  uint16_t peak;
  uint8_t port;
  uint8_t count;
  bool stress_test;
  mesh_highrate_encoding_t encoding;
  int16_t samples[MESH_HIGHRATE_MAX_BATCH_SAMPLES];
} mesh_highrate_batch_t;

typedef void (*mesh_highrate_wake_fn)(void *context);

esp_err_t mesh_highrate_init(mesh_highrate_wake_fn wake_cb, void *wake_ctx);
void mesh_highrate_deinit(void);

esp_err_t mesh_highrate_configure(uint16_t freq_hz, bool stress_test,
                                  mesh_highrate_encoding_t encoding);
uint16_t mesh_highrate_get_freq_hz(void);
bool mesh_highrate_is_stress_test(void);
bool mesh_highrate_is_batching(void);
uint8_t mesh_highrate_get_batch_size(void);
bool mesh_highrate_is_stream_active(void);
mesh_highrate_encoding_t mesh_highrate_get_encoding(void);

void mesh_highrate_set_sample_source(mesh_highrate_sample_fn fn, void *context);
void mesh_highrate_set_mode_change_cb(mesh_mode_change_cb_t cb, void *context);
void mesh_highrate_update_cached_sensor(uint8_t port, float value, bool valid);

bool mesh_highrate_pop_batch(mesh_highrate_batch_t *out_batch);
void mesh_highrate_clear_queue(void);
uint32_t mesh_highrate_get_dropped_batches(void);

int mesh_highrate_encode_batch(char *buffer, size_t capacity,
                               const mesh_highrate_batch_t *batch);

#endif /* MESH_HIGHRATE_H */
