#include "mesh_highrate.h"

#include "esp_log.h"
#include "esp_mac.h"
#include "esp_mesh_lite.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include <inttypes.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <sys/time.h>

#define HIGHRATE_QUEUE_DEPTH 6

static const char *TAG = "MeshFreq";

static esp_timer_handle_t s_timer = NULL;
static QueueHandle_t s_batch_queue = NULL;
static mesh_highrate_wake_fn s_wake_cb = NULL;
static void *s_wake_ctx = NULL;

static volatile uint16_t s_freq_hz = CONFIG_MESH_SEND_FREQ_HZ;
static volatile bool s_stress_test = false;
static volatile bool s_timer_active = false;
static volatile uint8_t s_batch_size = 1;
static volatile mesh_highrate_encoding_t s_encoding = MESH_HIGHRATE_ENC_BASE64;
static volatile uint32_t s_dropped_batches = 0;

static mesh_highrate_sample_fn s_sample_cb = NULL;
static void *s_sample_ctx = NULL;
static mesh_mode_change_cb_t s_mode_change_cb = NULL;
static void *s_mode_change_ctx = NULL;

static volatile int16_t s_cached_sensor_val = 0;
static volatile uint8_t s_cached_sensor_port = 0;
static volatile bool s_cached_sensor_valid = false;

static mesh_highrate_batch_t s_building_batch;
static uint32_t s_batch_seq = 0;
static uint32_t s_sim_phase = 0;

static uint8_t compute_batch_size(uint16_t freq_hz) {
  if (freq_hz <= MESH_BATCH_THRESHOLD_HZ) {
    return 1;
  }
  uint32_t sz = (uint32_t)(freq_hz + MESH_BATCH_TARGET_PKT_HZ - 1U) /
                MESH_BATCH_TARGET_PKT_HZ;
  if (sz < 2U) {
    sz = 2U;
  }
  if (sz > MESH_HIGHRATE_MAX_BATCH_SAMPLES) {
    sz = MESH_HIGHRATE_MAX_BATCH_SAMPLES;
  }
  return (uint8_t)sz;
}

static uint64_t current_epoch_ms(void) {
  struct timeval tv = {0};
  if (gettimeofday(&tv, NULL) == 0 && tv.tv_sec > 1000000000) {
    return (uint64_t)tv.tv_sec * 1000ULL + (uint64_t)(tv.tv_usec / 1000);
  }
  return (uint64_t)(esp_timer_get_time() / 1000ULL);
}

static size_t base64_encode(const uint8_t *src, size_t src_len, char *dst,
                            size_t dst_cap) {
  static const char k_table[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  size_t needed = ((src_len + 2U) / 3U) * 4U;
  if (dst == NULL || dst_cap <= needed) {
    return 0;
  }
  size_t out = 0;
  for (size_t i = 0; i < src_len; i += 3U) {
    uint32_t octet_a = src[i];
    uint32_t octet_b = (i + 1U < src_len) ? src[i + 1U] : 0U;
    uint32_t octet_c = (i + 2U < src_len) ? src[i + 2U] : 0U;
    uint32_t triple = (octet_a << 16) | (octet_b << 8) | octet_c;

    dst[out++] = k_table[(triple >> 18) & 0x3FU];
    dst[out++] = k_table[(triple >> 12) & 0x3FU];
    dst[out++] = (i + 1U < src_len) ? k_table[(triple >> 6) & 0x3FU] : '=';
    dst[out++] = (i + 2U < src_len) ? k_table[triple & 0x3FU] : '=';
  }
  dst[out] = '\0';
  return out;
}

static uint16_t compute_triangle_half_period(uint16_t freq_hz) {
  uint16_t half = freq_hz / 2U;
  if (half < MESH_STRESS_TRIANGLE_MIN_HALF) {
    half = MESH_STRESS_TRIANGLE_MIN_HALF;
  }
  return half;
}

static int16_t next_triangle_sample(uint16_t freq_hz) {
  uint32_t half = (uint32_t)compute_triangle_half_period(freq_hz);
  uint32_t period = half * 2U;
  uint32_t p = s_sim_phase % period;
  int16_t val = (int16_t)((p <= half) ? p : (period - p));
  s_sim_phase++;
  return val;
}

static void highrate_timer_cb(void *arg) {
  (void)arg;
  if (!s_timer_active || s_batch_queue == NULL) {
    return;
  }

  uint8_t target_count = s_batch_size;
  if (target_count == 0) {
    target_count = 1;
  }

  int16_t sample = 0;
  uint16_t scale = 1;
  uint8_t port = 0;
  bool stress = s_stress_test;

  uint16_t cur_freq = s_freq_hz;
  if (stress) {
    sample = next_triangle_sample(cur_freq);
    scale = 1;
    port = 0;
  } else {
    mesh_highrate_sample_fn cb = s_sample_cb;
    if (cb != NULL && cb(&sample, &scale, &port, s_sample_ctx)) {
      /* Custom fast source supplied value. */
    } else if (s_cached_sensor_valid) {
      sample = s_cached_sensor_val;
      scale = 100;
      port = s_cached_sensor_port;
    } else {
      sample = 0;
      scale = 100;
      port = 0;
    }
  }

  if (s_building_batch.count == 0) {
    s_building_batch.t0_ms = current_epoch_ms();
    s_building_batch.rate_hz = cur_freq;
    s_building_batch.scale = scale;
    s_building_batch.peak = compute_triangle_half_period(cur_freq);
    s_building_batch.port = port;
    s_building_batch.stress_test = stress;
    /* Use JSON directly for small batches if requested; force Base64 > 50 samples to stay < 512 B. */
    if (target_count == 1) {
      s_building_batch.encoding = MESH_HIGHRATE_ENC_JSON;
    } else if (target_count > MESH_HIGHRATE_JSON_MAX_SAMPLES) {
      s_building_batch.encoding = MESH_HIGHRATE_ENC_BASE64;
    } else {
      s_building_batch.encoding = s_encoding;
    }
  }

  if (s_building_batch.count < MESH_HIGHRATE_MAX_BATCH_SAMPLES) {
    s_building_batch.samples[s_building_batch.count++] = sample;
  }

  if (s_building_batch.count >= target_count) {
    s_building_batch.seq = ++s_batch_seq;
    if (xQueueSend(s_batch_queue, &s_building_batch, 0) != pdTRUE) {
      s_dropped_batches++;
    } else if (s_wake_cb != NULL) {
      s_wake_cb(s_wake_ctx);
    }
    s_building_batch.count = 0;
  }
}

esp_err_t mesh_highrate_init(mesh_highrate_wake_fn wake_cb, void *wake_ctx) {
  s_wake_cb = wake_cb;
  s_wake_ctx = wake_ctx;
  s_timer_active = false;
  s_dropped_batches = 0;
  s_batch_seq = 0;
  s_sim_phase = 0;
  memset(&s_building_batch, 0, sizeof(s_building_batch));

  if (s_batch_queue == NULL) {
    s_batch_queue =
        xQueueCreate(HIGHRATE_QUEUE_DEPTH, sizeof(mesh_highrate_batch_t));
    if (s_batch_queue == NULL) {
      return ESP_ERR_NO_MEM;
    }
  } else {
    xQueueReset(s_batch_queue);
  }

  if (s_timer == NULL) {
    const esp_timer_create_args_t args = {
        .callback = highrate_timer_cb,
        .arg = NULL,
        .dispatch_method = ESP_TIMER_TASK,
        .name = "mesh_sampler",
        .skip_unhandled_events = true,
    };
    esp_err_t err = esp_timer_create(&args, &s_timer);
    if (err != ESP_OK) {
      vQueueDelete(s_batch_queue);
      s_batch_queue = NULL;
      return err;
    }
  }
  return ESP_OK;
}

void mesh_highrate_deinit(void) {
  s_timer_active = false;
  if (s_timer != NULL) {
    (void)esp_timer_stop(s_timer);
    (void)esp_timer_delete(s_timer);
    s_timer = NULL;
  }
  if (s_batch_queue != NULL) {
    vQueueDelete(s_batch_queue);
    s_batch_queue = NULL;
  }
  s_wake_cb = NULL;
  s_wake_ctx = NULL;
}

esp_err_t mesh_highrate_configure(uint16_t freq_hz, bool stress_test,
                                  mesh_highrate_encoding_t encoding) {
  if (freq_hz > MESH_SEND_FREQ_MAX_HZ) {
    ESP_LOGE(TAG,
             "Rejected send frequency %u Hz: exceeds hard limit %u Hz!",
             (unsigned)freq_hz, (unsigned)MESH_SEND_FREQ_MAX_HZ);
    return ESP_ERR_INVALID_ARG;
  }
  if (s_timer == NULL || s_batch_queue == NULL) {
    return ESP_ERR_INVALID_STATE;
  }

  (void)esp_timer_stop(s_timer);
  s_timer_active = false;
  xQueueReset(s_batch_queue);
  memset(&s_building_batch, 0, sizeof(s_building_batch));
  s_batch_seq = 0;
  s_sim_phase = 0;

  s_freq_hz = freq_hz;
  s_stress_test = stress_test;
  s_encoding = encoding;
  s_batch_size = compute_batch_size(freq_hz);

  /*
   * Activate high-precision esp_timer stream when:
   *  - freq_hz > MESH_BATCH_THRESHOLD_HZ (11..1000 Hz auto-batching), OR
   *  - stress_test == true and freq_hz >= 1 (emits uniform triangle bursts across 1..1000 Hz).
   * For normal sensor mode at 1..10 Hz, run_node() sends standard JSON directly at 1000/freq ms.
   */
  bool need_timer =
      (freq_hz > MESH_BATCH_THRESHOLD_HZ) || (stress_test && freq_hz > 0);
  if (need_timer) {
    uint64_t period_us = 1000000ULL / (uint64_t)freq_hz;
    if (period_us < 1000ULL) {
      period_us = 1000ULL;
    }
    s_timer_active = true;
    esp_err_t err = esp_timer_start_periodic(s_timer, period_us);
    if (err != ESP_OK) {
      s_timer_active = false;
      ESP_LOGE(TAG, "Start %u Hz sampler timer failed: %s", (unsigned)freq_hz,
               esp_err_to_name(err));
      return err;
    }
  }

  const char *mode_str = (freq_hz == 0)
                             ? "STOP"
                             : (freq_hz <= MESH_BATCH_THRESHOLD_HZ ? "DIRECT"
                                                                   : "AUTO-BATCH");
  ESP_LOGI(TAG,
           "Send config: freq=%u Hz, mode=%s, batch=%u, stress_test=%s",
           (unsigned)freq_hz, mode_str, (unsigned)s_batch_size,
           stress_test ? "ON (triangle)" : "OFF");

  if (s_wake_cb != NULL) {
    s_wake_cb(s_wake_ctx);
  }
  if (s_mode_change_cb != NULL) {
    s_mode_change_cb(freq_hz, stress_test, s_mode_change_ctx);
  }
  return ESP_OK;
}

uint16_t mesh_highrate_get_freq_hz(void) { return s_freq_hz; }

bool mesh_highrate_is_stress_test(void) { return s_stress_test; }

bool mesh_highrate_is_batching(void) {
  return s_freq_hz > MESH_BATCH_THRESHOLD_HZ;
}

uint8_t mesh_highrate_get_batch_size(void) { return s_batch_size; }

bool mesh_highrate_is_stream_active(void) { return s_timer_active; }

mesh_highrate_encoding_t mesh_highrate_get_encoding(void) { return s_encoding; }

void mesh_highrate_set_sample_source(mesh_highrate_sample_fn fn,
                                     void *context) {
  s_sample_cb = fn;
  s_sample_ctx = context;
}

void mesh_highrate_set_mode_change_cb(mesh_mode_change_cb_t cb, void *context) {
  s_mode_change_cb = cb;
  s_mode_change_ctx = context;
}

void mesh_highrate_update_cached_sensor(uint8_t port, float value, bool valid) {
  if (!valid || !isfinite(value)) {
    s_cached_sensor_valid = false;
    return;
  }
  float scaled = value * 100.0f;
  if (scaled > 32767.0f) {
    scaled = 32767.0f;
  } else if (scaled < -32768.0f) {
    scaled = -32768.0f;
  }
  s_cached_sensor_val = (int16_t)scaled;
  s_cached_sensor_port = port;
  s_cached_sensor_valid = true;
}

bool mesh_highrate_pop_batch(mesh_highrate_batch_t *out_batch) {
  if (out_batch == NULL || s_batch_queue == NULL) {
    return false;
  }
  return xQueueReceive(s_batch_queue, out_batch, 0) == pdTRUE;
}

void mesh_highrate_clear_queue(void) {
  if (s_batch_queue != NULL) {
    xQueueReset(s_batch_queue);
  }
}

uint32_t mesh_highrate_get_dropped_batches(void) { return s_dropped_batches; }

int mesh_highrate_encode_batch(char *buffer, size_t capacity,
                               const mesh_highrate_batch_t *batch) {
  if (buffer == NULL || batch == NULL || capacity < 160 || batch->count == 0) {
    return -1;
  }

  char mac_string[18] = "00:00:00:00:00:00";
  uint8_t mac[6];
  if (esp_read_mac(mac, ESP_MAC_WIFI_STA) == ESP_OK) {
    snprintf(mac_string, sizeof(mac_string), "%02X:%02X:%02X:%02X:%02X:%02X",
             mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  }

  int st_flag = batch->stress_test ? 1 : 0;

  if (batch->encoding == MESH_HIGHRATE_ENC_BASE64) {
    uint8_t raw[MESH_HIGHRATE_MAX_BATCH_SAMPLES * 2];
    for (uint8_t i = 0; i < batch->count; i++) {
      uint16_t u = (uint16_t)batch->samples[i];
      raw[i * 2U] = (uint8_t)(u & 0xFFU);
      raw[i * 2U + 1U] = (uint8_t)((u >> 8) & 0xFFU);
    }
    char b64[((MESH_HIGHRATE_MAX_BATCH_SAMPLES * 2 + 2) / 3) * 4 + 1];
    size_t b64_len =
        base64_encode(raw, (size_t)batch->count * 2U, b64, sizeof(b64));
    if (b64_len == 0) {
      return -1;
    }
    int written = snprintf(
        buffer, capacity,
        "{\"v\":%d,\"type\":\"burst\",\"seq\":%" PRIu32
        ",\"n\":%d,\"M\":\"%s\",\"fs\":%u,\"t0\":%" PRIu64
        ",\"p\":%u,\"s\":%u,\"st\":%d,\"pk\":%u,\"enc\":\"i16_b64\",\"cnt\":%u,\"b64\":\"%s\"}",
        MESH_TELEMETRY_JSON_SCHEMA, batch->seq, esp_mesh_lite_get_level(),
        mac_string, (unsigned)batch->rate_hz, batch->t0_ms,
        (unsigned)batch->port, (unsigned)batch->scale, st_flag,
        (unsigned)batch->peak, (unsigned)batch->count, b64);
    if (written < 0 || (size_t)written >= capacity) {
      return -1;
    }
    return written;
  }

  /* JSON integer array encoding ("d":[...]) */
  int header = snprintf(
      buffer, capacity,
      "{\"v\":%d,\"type\":\"burst\",\"seq\":%" PRIu32
      ",\"n\":%d,\"M\":\"%s\",\"fs\":%u,\"t0\":%" PRIu64
      ",\"p\":%u,\"s\":%u,\"st\":%d,\"pk\":%u,\"enc\":\"i16_json\",\"cnt\":%u,\"d\":[",
      MESH_TELEMETRY_JSON_SCHEMA, batch->seq, esp_mesh_lite_get_level(),
      mac_string, (unsigned)batch->rate_hz, batch->t0_ms,
      (unsigned)batch->port, (unsigned)batch->scale, st_flag,
      (unsigned)batch->peak, (unsigned)batch->count);
  if (header < 0 || (size_t)header >= capacity - 4U) {
    return -1;
  }

  size_t offset = (size_t)header;
  for (uint8_t i = 0; i < batch->count; i++) {
    int n = snprintf(buffer + offset, capacity - offset, "%s%d",
                     i == 0 ? "" : ",", (int)batch->samples[i]);
    if (n < 0 || (size_t)n >= (capacity - offset - 3U)) {
      return -1;
    }
    offset += (size_t)n;
  }

  if (offset + 2U >= capacity) {
    return -1;
  }
  buffer[offset++] = ']';
  buffer[offset++] = '}';
  buffer[offset] = '\0';
  return (int)offset;
}
