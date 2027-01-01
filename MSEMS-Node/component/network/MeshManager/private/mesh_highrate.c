#include "mesh_highrate.h"

#include "TimeManager.h"
#include "driver/gptimer.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_mesh_lite.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "nvs.h"
#include "nvs_flash.h"
#include <inttypes.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <sys/time.h>

static const char *TAG = "MeshFreq";

#define HIGHRATE_BATCH_QUEUE_DEPTH 5
/* 10 MHz gptimer resolution (0.1 us/tick, exact divisor of 80 MHz APB & 40 MHz XTAL) */
#define HIGHRATE_GPTIMER_RES_HZ 10000000ULL
#define HIGHRATE_GPTIMER_TICKS_PER_US 10.0
#define HIGHRATE_TRIM_WINDOW_US 100000LL /* Re-evaluate fractional phase trim every 100 ms */

static gptimer_handle_t s_gptimer = NULL;
static QueueHandle_t s_batch_queue = NULL;
static mesh_highrate_wake_fn s_wake_cb = NULL;
static mesh_highrate_wake_isr_fn s_wake_isr_cb = NULL;
static void *s_wake_ctx = NULL;

static volatile uint16_t s_freq_hz = CONFIG_MESH_SEND_FREQ_HZ;
static volatile mesh_stress_wave_t s_stress_wave =
#if defined(CONFIG_MESH_STRESS_TEST_ENABLE) && CONFIG_MESH_STRESS_TEST_ENABLE
    MESH_STRESS_WAVE_TRIANGLE;
#else
    MESH_STRESS_WAVE_OFF;
#endif
static volatile mesh_highrate_encoding_t s_encoding =
#if defined(CONFIG_MESH_BATCH_ENCODING_JSON) && CONFIG_MESH_BATCH_ENCODING_JSON
    MESH_HIGHRATE_ENC_JSON;
#elif defined(CONFIG_MESH_BATCH_ENCODING_BASE64) && CONFIG_MESH_BATCH_ENCODING_BASE64
    MESH_HIGHRATE_ENC_BASE64;
#else
    MESH_HIGHRATE_ENC_BINARY;
#endif

static volatile uint16_t s_batch_size = 1;
static volatile bool s_timer_active = false;
static volatile uint32_t s_batch_seq = 0;
static volatile uint32_t s_dropped_batches = 0;

/* 1-PPS Sample-Rate Discipline state (trim computed in task, applied safely inside ISR) */
static uint64_t s_nominal_alarm_ticks = 10000ULL;
static volatile uint64_t s_current_alarm_ticks = 10000ULL;
static volatile uint32_t s_pending_alarm_ticks = 0U;
static volatile int64_t s_last_isr_esp_us = 0;
static int64_t s_last_trim_esp_us = 0;
static double s_rate_phase_err_ticks = 0.0;

/* Per-port cached latest real sensor values (Port 1..3, ALL fields 1..5, ISR-safe reads) */
#define MESH_HIGHRATE_MAX_PORTS 3U
#define MESH_HIGHRATE_MAX_FIELDS 5U
static volatile int32_t s_port_vals_x100[MESH_HIGHRATE_MAX_PORTS][MESH_HIGHRATE_MAX_FIELDS] = {{0}};
static volatile uint8_t s_port_field_count[MESH_HIGHRATE_MAX_PORTS] = {1U, 1U, 1U};
static volatile uint16_t s_port_scale[MESH_HIGHRATE_MAX_PORTS] = {100U, 100U, 100U};
static volatile uint8_t s_port_sensor_type[MESH_HIGHRATE_MAX_PORTS] = {255U, 255U, 255U};
static volatile bool s_port_valid[MESH_HIGHRATE_MAX_PORTS] = {false, false, false};
static volatile uint16_t s_port_freq_hz[MESH_HIGHRATE_MAX_PORTS] = {
    CONFIG_MESH_SEND_FREQ_HZ, CONFIG_MESH_SEND_FREQ_HZ, CONFIG_MESH_SEND_FREQ_HZ};
static volatile uint16_t s_port_batch_size[MESH_HIGHRATE_MAX_PORTS] = {1U, 1U, 1U};
static volatile uint16_t s_timer_base_hz = CONFIG_MESH_SEND_FREQ_HZ;
/* 0 = auto (all active ports 1..3 independently), 1..3 = locked to specific physical port */
static volatile uint8_t s_target_sensor_port = 0;

#define FREQ_NVS_NAMESPACE "msms_freq"
#define FREQ_NVS_KEY_PORTS "port_hz"
static bool s_nvs_freqs_loaded = false;
static bool s_has_saved_nvs_freqs = false;
static uint16_t s_last_saved_port_freqs[MESH_HIGHRATE_MAX_PORTS] = {0};

static void load_port_freqs_from_nvs_once(void) {
  if (s_nvs_freqs_loaded) {
    return;
  }
  s_nvs_freqs_loaded = true;
  nvs_handle_t h = 0;
  if (nvs_open(FREQ_NVS_NAMESPACE, NVS_READONLY, &h) != ESP_OK) {
    return;
  }
  uint16_t saved[MESH_HIGHRATE_MAX_PORTS] = {0};
  size_t len = sizeof(saved);
  esp_err_t err = nvs_get_blob(h, FREQ_NVS_KEY_PORTS, saved, &len);
  nvs_close(h);
  if (err == ESP_OK && len == sizeof(saved)) {
    bool valid = true;
    uint16_t max_hz = 0;
    for (uint8_t p = 0; p < MESH_HIGHRATE_MAX_PORTS; p++) {
      if (saved[p] > MESH_SEND_FREQ_MAX_HZ) {
        valid = false;
        break;
      }
      if (saved[p] > max_hz) {
        max_hz = saved[p];
      }
    }
    if (valid) {
      for (uint8_t p = 0; p < MESH_HIGHRATE_MAX_PORTS; p++) {
        s_port_freq_hz[p] = saved[p];
        s_last_saved_port_freqs[p] = saved[p];
      }
      s_freq_hz = max_hz;
      s_has_saved_nvs_freqs = true;
      ESP_LOGI(TAG, "Restored saved send freqs from NVS: ports=[%u,%u,%u] Hz",
               (unsigned)saved[0], (unsigned)saved[1], (unsigned)saved[2]);
    }
  }
}

static void save_port_freqs_to_nvs(void) {
  uint16_t cur[MESH_HIGHRATE_MAX_PORTS];
  for (uint8_t p = 0; p < MESH_HIGHRATE_MAX_PORTS; p++) {
    cur[p] = s_port_freq_hz[p];
  }
  if (s_has_saved_nvs_freqs &&
      memcmp(cur, s_last_saved_port_freqs, sizeof(cur)) == 0) {
    return;
  }
  nvs_handle_t h = 0;
  if (nvs_open(FREQ_NVS_NAMESPACE, NVS_READWRITE, &h) != ESP_OK) {
    return;
  }
  esp_err_t err = nvs_set_blob(h, FREQ_NVS_KEY_PORTS, cur, sizeof(cur));
  if (err == ESP_OK) {
    err = nvs_commit(h);
  }
  nvs_close(h);
  if (err == ESP_OK) {
    memcpy(s_last_saved_port_freqs, cur, sizeof(cur));
    s_has_saved_nvs_freqs = true;
  }
}

static mesh_highrate_sample_fn s_sample_cb = NULL;
static void *s_sample_ctx = NULL;
static mesh_mode_change_cb_t s_mode_change_cb = NULL;
static void *s_mode_change_ctx = NULL;

/* Waveform generators state (accessed only inside gptimer ISR when running) */
static uint32_t s_sim_phase = 0;
static uint32_t s_sine_phase_acc = 0;
static volatile uint32_t s_sine_phase_inc = 0;
static mesh_highrate_batch_t s_building_batch;
/* Independent staggered per-port batch builders for multi-port high-rate real sensors */
static mesh_highrate_batch_t s_port_building[MESH_HIGHRATE_MAX_PORTS];
static uint32_t s_port_seq[MESH_HIGHRATE_MAX_PORTS] = {0};
static uint16_t s_port_stagger_rem[MESH_HIGHRATE_MAX_PORTS] = {0};
static uint32_t s_port_dds_acc[MESH_HIGHRATE_MAX_PORTS] = {0};

/* 256-entry IRAM/DRAM-safe Sine LUT: round(500 + 500 * sin(2*pi*i/256)) in [0..1000] */
static DRAM_ATTR const uint16_t k_sine_lut[256] = {
     500,  512,  525,  537,  549,  561,  573,  585,  598,  610,  621,  633,  645,  657,  668,  680,
     691,  703,  714,  725,  736,  746,  757,  767,  778,  788,  798,  808,  817,  827,  836,  845,
     854,  862,  870,  879,  887,  894,  902,  909,  916,  922,  929,  935,  941,  947,  952,  957,
     962,  966,  971,  975,  978,  982,  985,  988,  990,  993,  995,  996,  998,  999,  999, 1000,
    1000, 1000,  999,  999,  998,  996,  995,  993,  990,  988,  985,  982,  978,  975,  971,  966,
     962,  957,  952,  947,  941,  935,  929,  922,  916,  909,  902,  894,  887,  879,  870,  862,
     854,  845,  836,  827,  817,  808,  798,  788,  778,  767,  757,  746,  736,  725,  714,  703,
     691,  680,  668,  657,  645,  633,  621,  610,  598,  585,  573,  561,  549,  537,  525,  512,
     500,  488,  475,  463,  451,  439,  427,  415,  402,  390,  379,  367,  355,  343,  332,  320,
     309,  297,  286,  275,  264,  254,  243,  233,  222,  212,  202,  192,  183,  173,  164,  155,
     146,  138,  130,  121,  113,  106,   98,   91,   84,   78,   71,   65,   59,   53,   48,   43,
      38,   34,   29,   25,   22,   18,   15,   12,   10,    7,    5,    4,    2,    1,    1,    0,
       0,    0,    1,    1,    2,    4,    5,    7,   10,   12,   15,   18,   22,   25,   29,   34,
      38,   43,   48,   53,   59,   65,   71,   78,   84,   91,   98,  106,  113,  121,  130,  138,
     146,  155,  164,  173,  183,  192,  202,  212,  222,  233,  243,  254,  264,  275,  286,  297,
     309,  320,  332,  343,  355,  367,  379,  390,  402,  415,  427,  439,  451,  463,  475,  488,
};

static const char k_b64_table[] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static uint64_t current_epoch_ms(void) {
  struct timeval tv;
  gettimeofday(&tv, NULL);
  return (uint64_t)tv.tv_sec * 1000ULL + (uint64_t)(tv.tv_usec / 1000ULL);
}

static size_t base64_encode(const uint8_t *in, size_t in_len, char *out,
                            size_t out_cap) {
  size_t required = ((in_len + 2U) / 3U) * 4U + 1U;
  if (out == NULL || out_cap < required) {
    return 0;
  }
  size_t i = 0;
  size_t j = 0;
  while (i < in_len) {
    uint32_t octet_a = in[i++];
    uint32_t octet_b = (i < in_len) ? in[i++] : 0U;
    uint32_t octet_c = (i < in_len) ? in[i++] : 0U;
    uint32_t triple = (octet_a << 16) | (octet_b << 8) | octet_c;

    out[j++] = k_b64_table[(triple >> 18) & 0x3FU];
    out[j++] = k_b64_table[(triple >> 12) & 0x3FU];
    out[j++] = k_b64_table[(triple >> 6) & 0x3FU];
    out[j++] = k_b64_table[triple & 0x3FU];
  }
  size_t mod = in_len % 3U;
  if (mod == 1U) {
    out[j - 2U] = '=';
    out[j - 1U] = '=';
  } else if (mod == 2U) {
    out[j - 1U] = '=';
  }
  out[j] = '\0';
  return j;
}

uint16_t mesh_highrate_crc16(const uint8_t *data, size_t len) {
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

static inline void write_u16_le(uint8_t *dst, uint16_t v) {
  dst[0] = (uint8_t)(v & 0xFFU);
  dst[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static inline void write_u32_le(uint8_t *dst, uint32_t v) {
  dst[0] = (uint8_t)(v & 0xFFU);
  dst[1] = (uint8_t)((v >> 8) & 0xFFU);
  dst[2] = (uint8_t)((v >> 16) & 0xFFU);
  dst[3] = (uint8_t)((v >> 24) & 0xFFU);
}

static inline void write_u64_le(uint8_t *dst, uint64_t v) {
  for (int i = 0; i < 8; i++) {
    dst[i] = (uint8_t)((v >> (i * 8)) & 0xFFU);
  }
}

static inline uint16_t read_u16_le(const uint8_t *src) {
  return (uint16_t)src[0] | ((uint16_t)src[1] << 8);
}

static inline uint32_t read_u32_le(const uint8_t *src) {
  return (uint32_t)src[0] | ((uint32_t)src[1] << 8) |
         ((uint32_t)src[2] << 16) | ((uint32_t)src[3] << 24);
}

static inline uint64_t read_u64_le(const uint8_t *src) {
  uint64_t v = 0;
  for (int i = 0; i < 8; i++) {
    v |= ((uint64_t)src[i] << (i * 8));
  }
  return v;
}

/**
 * Adaptive batch sizing keeping packet rate low on Wi-Fi Mesh while fitting 836B max frame:
 *  - 0 Hz         -> 0
 *  - 1..10 Hz     -> 1 sample/pkt  (direct)
 *  - 11..1000 Hz  -> 10 pkt/s      (2..100 samples/pkt)
 *  - 1001..5000Hz -> 20 pkt/s      (51..250 samples/pkt)
 *  - 5001..10000Hz-> 25 pkt/s      (201..400 samples/pkt -> 836 B binary frame, ~20.9 KB/s)
 */
static uint16_t compute_batch_size(uint16_t freq_hz) {
  if (freq_hz == 0) {
    return 0;
  }
  if (freq_hz <= MESH_BATCH_THRESHOLD_HZ) {
    return 1;
  }
  uint16_t target_pkt_hz = 10U;
  if (freq_hz > 5000U) {
    target_pkt_hz = 25U;
  } else if (freq_hz > 1000U) {
    target_pkt_hz = 20U;
  }
  uint16_t batch = (uint16_t)((freq_hz + target_pkt_hz - 1U) / target_pkt_hz);
  if (batch > MESH_HIGHRATE_MAX_BATCH_SAMPLES) {
    batch = MESH_HIGHRATE_MAX_BATCH_SAMPLES;
  }
  return batch;
}

static inline int16_t IRAM_ATTR next_triangle_sample(void) {
  const uint32_t half = MESH_STRESS_TRIANGLE_HALF;
  const uint32_t period = MESH_STRESS_CYCLE_SAMPLES;
  uint32_t p = s_sim_phase;
  int16_t val = (int16_t)((p <= half) ? p : (period - p));
  p++;
  if (p >= period) {
    p = 0;
  }
  s_sim_phase = p;
  return val;
}

/* Zero-division, zero-float 32-bit DDS Sine generator (IRAM-safe up to 10 kHz) */
static inline int16_t IRAM_ATTR next_sine_sample(void) {
  uint32_t phase = s_sine_phase_acc;
  s_sine_phase_acc += s_sine_phase_inc;
  uint32_t idx = phase >> 24;
  uint32_t frac = (phase >> 16) & 0xFFU;
  int32_t v0 = (int32_t)k_sine_lut[idx];
  int32_t v1 = (int32_t)k_sine_lut[(idx + 1U) & 0xFFU];
  return (int16_t)(v0 + (((v1 - v0) * (int32_t)frac) >> 8));
}

/**
 * Hardware gptimer ISR callback (1 MHz timer, zero jitter up to 10,000 Hz / 100 us period).
 */
static bool IRAM_ATTR highrate_gptimer_isr_cb(
    gptimer_handle_t timer, const gptimer_alarm_event_data_t *edata,
    void *user_ctx) {
  (void)timer;
  (void)edata;
  (void)user_ctx;

  if (!s_timer_active || s_batch_queue == NULL) {
    return false;
  }

  /* Apply any pending 1-PPS alarm period trim HERE, immediately after hardware
   * auto-reload to 0 (counter is ~0..3 us, far below alarm_count >= 950 ticks).
   * Updating alarm_count from CPU0 task context risks writing a smaller alarm_count
   * right as the 10 MHz counter passes it, causing ESP32 TIMG to miss the equality
   * match and stall permanently until 64-bit wraparound! */
  s_last_isr_esp_us = esp_timer_get_time();
  uint32_t pending_ticks = s_pending_alarm_ticks;
  if (pending_ticks != 0U) {
    s_pending_alarm_ticks = 0U;
    if ((uint64_t)pending_ticks != s_current_alarm_ticks) {
      gptimer_alarm_config_t trim_cfg = {
          .alarm_count = (uint64_t)pending_ticks,
          .reload_count = 0,
          .flags.auto_reload_on_alarm = true,
      };
      if (gptimer_set_alarm_action(timer, &trim_cfg) == ESP_OK) {
        s_current_alarm_ticks = (uint64_t)pending_ticks;
      }
    }
  }

  uint16_t target_count = s_batch_size;
  if (target_count == 0) {
    target_count = 1;
  }

  int16_t sample = 0;
  uint16_t scale = 1;
  uint8_t port = 0;
  uint8_t sensor_type = 255U;
  mesh_stress_wave_t wave = s_stress_wave;
  bool stress = (wave != MESH_STRESS_WAVE_OFF);
  uint16_t cur_freq = s_freq_hz;
  BaseType_t high_task_awoken = pdFALSE;

  /* Multi-port independent real-sensor high-rate path with per-port DDS frequency divider */
  if (!stress && s_sample_cb == NULL) {
    uint16_t base_hz = s_timer_base_hz;
    if (base_hz == 0U) {
      base_hz = 1U;
    }
    uint8_t sel_port = s_target_sensor_port;

    for (uint8_t idx = 0; idx < MESH_HIGHRATE_MAX_PORTS; idx++) {
      if (sel_port >= 1U && sel_port <= MESH_HIGHRATE_MAX_PORTS &&
          sel_port != (uint8_t)(idx + 1U)) {
        continue;
      }
      uint16_t p_freq = s_port_freq_hz[idx];
      if (!s_port_valid[idx] || p_freq <= MESH_BATCH_THRESHOLD_HZ) {
        continue;
      }

      /* Zero-division Bresenham/DDS divider: fires at exact p_freq Hz from base_hz timer */
      s_port_dds_acc[idx] += (uint32_t)p_freq;
      if (s_port_dds_acc[idx] < (uint32_t)base_hz) {
        continue;
      }
      s_port_dds_acc[idx] -= (uint32_t)base_hz;

      if (s_port_stagger_rem[idx] > 0U) {
        s_port_stagger_rem[idx]--;
        continue;
      }

      uint8_t fc = s_port_field_count[idx];
      if (fc == 0U || fc > MESH_HIGHRATE_MAX_FIELDS) {
        fc = 1U;
      }
      uint16_t max_samples = (uint16_t)(MESH_HIGHRATE_MAX_BATCH_SAMPLES / (uint16_t)fc);
      uint16_t p_target = s_port_batch_size[idx];
      if (p_target == 0U) {
        p_target = 1U;
      }
      if (p_target > max_samples) {
        p_target = max_samples;
      }
      mesh_highrate_encoding_t enc = s_encoding;
      if (fc > 1U || (uint16_t)(p_target * fc) > MESH_HIGHRATE_B64_MAX_SAMPLES) {
        enc = MESH_HIGHRATE_ENC_BINARY;
      } else if (enc == MESH_HIGHRATE_ENC_JSON &&
                 (uint16_t)(p_target * fc) > MESH_HIGHRATE_JSON_MAX_SAMPLES) {
        enc = MESH_HIGHRATE_ENC_BINARY;
      }

      mesh_highrate_batch_t *pb = &s_port_building[idx];
      if (pb->count > 0U && pb->field_count != fc) {
        pb->count = 0U;
      }
      uint16_t p_scale = s_port_scale[idx];
      if (p_scale != 1U && p_scale != 10U && p_scale != 100U) {
        p_scale = 100U;
      }
      uint16_t eff_scale = (pb->count == 0U) ? p_scale : pb->scale;

      if (pb->count == 0U) {
        pb->t0_esp_us = esp_timer_get_time();
        pb->t0_ms = 0;
        pb->rate_hz = p_freq;
        pb->scale = eff_scale;
        pb->peak = 0;
        pb->port = (uint8_t)(idx + 1U);
        pb->sensor_type = s_port_sensor_type[idx];
        pb->field_count = fc;
        pb->stress_test = false;
        pb->wave_type = MESH_STRESS_WAVE_OFF;
        pb->encoding = enc;
      }

      if ((uint32_t)(pb->count + 1U) * (uint32_t)fc <= MESH_HIGHRATE_MAX_BATCH_SAMPLES) {
        uint16_t base_off = (uint16_t)(pb->count * fc);
        for (uint8_t f = 0; f < fc; f++) {
          int32_t v100 = s_port_vals_x100[idx][f];
          int32_t s32 = v100;
          if (eff_scale == 10U) {
            s32 = v100 / 10;
          } else if (eff_scale == 1U) {
            s32 = v100 / 100;
          }
          if (s32 > 32767) {
            s32 = 32767;
          } else if (s32 < -32768) {
            s32 = -32768;
          }
          pb->samples[base_off + f] = (int16_t)s32;
        }
        pb->count++;
      }

      if (pb->count >= p_target) {
        pb->seq = ++s_port_seq[idx];
        if (xQueueSendFromISR(s_batch_queue, pb, &high_task_awoken) != pdTRUE) {
          s_dropped_batches++;
        } else if (s_wake_isr_cb != NULL) {
          s_wake_isr_cb(s_wake_ctx, &high_task_awoken);
        }
        pb->count = 0;
      }
    }
    return high_task_awoken == pdTRUE;
  }

  if (wave == MESH_STRESS_WAVE_SINE) {
    sample = next_sine_sample();
    scale = 1;
    port = 0;
    sensor_type = 255U;
  } else if (wave == MESH_STRESS_WAVE_TRIANGLE) {
    sample = next_triangle_sample();
    scale = 1;
    port = 0;
    sensor_type = 255U;
  } else {
    mesh_highrate_sample_fn cb = s_sample_cb;
    if (cb != NULL && cb(&sample, &scale, &port, s_sample_ctx)) {
      sensor_type = 255U;
    } else {
      uint8_t sel_port = s_target_sensor_port;
      int slot = -1;
      if (sel_port >= 1U && sel_port <= MESH_HIGHRATE_MAX_PORTS) {
        if (s_port_valid[sel_port - 1U]) {
          slot = (int)(sel_port - 1U);
        }
        port = sel_port;
      }

      if (slot >= 0) {
        int32_t v100 = s_port_vals_x100[slot][0];
        uint16_t p_scale = s_port_scale[slot];
        if (p_scale != 1U && p_scale != 10U && p_scale != 100U) {
          p_scale = 100U;
        }
        uint16_t eff_scale =
            (s_building_batch.count == 0) ? p_scale : s_building_batch.scale;
        int32_t s32 = v100;
        if (eff_scale == 10U) {
          s32 = v100 / 10;
        } else if (eff_scale == 1U) {
          s32 = v100 / 100;
        }
        if (s32 > 32767) {
          s32 = 32767;
        } else if (s32 < -32768) {
          s32 = -32768;
        }
        sample = (int16_t)s32;
        scale = eff_scale;
        sensor_type = s_port_sensor_type[slot];
      } else {
        sample = 0;
        scale = 100U;
        sensor_type = 255U;
      }
    }
  }

  if (s_building_batch.count == 0) {
    s_building_batch.t0_esp_us = esp_timer_get_time(); /* Sample[0] exact capture (IRAM-safe) */
    s_building_batch.t0_ms = 0; /* Converted via TimeManager_EspUsToEpochUs on pop */
    s_building_batch.rate_hz = cur_freq;
    s_building_batch.scale = scale;
    s_building_batch.peak = stress ? ((wave == MESH_STRESS_WAVE_SINE)
                                          ? MESH_STRESS_SINE_PEAK
                                          : MESH_STRESS_TRIANGLE_HALF)
                                   : 0U;
    s_building_batch.port = port;
    s_building_batch.sensor_type = sensor_type;
    s_building_batch.field_count = 1U;
    s_building_batch.stress_test = stress;
    s_building_batch.wave_type = wave;

    mesh_highrate_encoding_t enc = s_encoding;
    if (target_count > MESH_HIGHRATE_B64_MAX_SAMPLES) {
      enc = MESH_HIGHRATE_ENC_BINARY;
    } else if (enc == MESH_HIGHRATE_ENC_JSON &&
               target_count > MESH_HIGHRATE_JSON_MAX_SAMPLES) {
      enc = MESH_HIGHRATE_ENC_BINARY;
    }
    s_building_batch.encoding = enc;
  }

  if (s_building_batch.count < MESH_HIGHRATE_MAX_BATCH_SAMPLES) {
    s_building_batch.samples[s_building_batch.count++] = sample;
  }

  if (s_building_batch.count >= target_count) {
    s_building_batch.seq = ++s_batch_seq;
    if (xQueueSendFromISR(s_batch_queue, &s_building_batch,
                          &high_task_awoken) != pdTRUE) {
      s_dropped_batches++;
    } else if (s_wake_isr_cb != NULL) {
      s_wake_isr_cb(s_wake_ctx, &high_task_awoken);
    }
    s_building_batch.count = 0;
  }

  return high_task_awoken == pdTRUE;
}

typedef struct {
  SemaphoreHandle_t done_sem;
  esp_err_t result;
  int allocated_prio;
  int allocated_core;
} gptimer_init_ctx_t;

static esp_err_t init_gptimer_on_current_core(int *out_prio) {
  static const int k_prio_candidates[] = {3, 2, 0};
  esp_err_t err = ESP_FAIL;
  int chosen_prio = 0;

  for (size_t i = 0; i < sizeof(k_prio_candidates) / sizeof(k_prio_candidates[0]);
       i++) {
    int prio = k_prio_candidates[i];
    gptimer_config_t timer_cfg = {
        .clk_src = GPTIMER_CLK_SRC_DEFAULT,
        .direction = GPTIMER_COUNT_UP,
        .resolution_hz = (uint32_t)HIGHRATE_GPTIMER_RES_HZ, /* 10 MHz => 0.1 us tick */
        .intr_priority = prio,
    };
    err = gptimer_new_timer(&timer_cfg, &s_gptimer);
    if (err != ESP_OK) {
      s_gptimer = NULL;
      continue;
    }
    gptimer_event_callbacks_t cbs = {
        .on_alarm = highrate_gptimer_isr_cb,
    };
    err = gptimer_register_event_callbacks(s_gptimer, &cbs, NULL);
    if (err != ESP_OK) {
      gptimer_del_timer(s_gptimer);
      s_gptimer = NULL;
      continue;
    }
    err = gptimer_enable(s_gptimer);
    if (err != ESP_OK) {
      gptimer_del_timer(s_gptimer);
      s_gptimer = NULL;
      continue;
    }
    chosen_prio = prio;
    break;
  }

  if (out_prio != NULL) {
    *out_prio = chosen_prio;
  }
  return err;
}

static void gptimer_core1_init_task(void *arg) {
  gptimer_init_ctx_t *ctx = (gptimer_init_ctx_t *)arg;
  ctx->allocated_core = xPortGetCoreID();
  ctx->result = init_gptimer_on_current_core(&ctx->allocated_prio);
  xSemaphoreGive(ctx->done_sem);
  vTaskDelete(NULL);
}

static esp_err_t apply_timer_config(mesh_stress_wave_t wave,
                                    mesh_highrate_encoding_t encoding);

esp_err_t mesh_highrate_init(mesh_highrate_wake_fn wake_cb,
                             mesh_highrate_wake_isr_fn wake_isr_cb,
                             void *wake_ctx) {
  s_wake_cb = wake_cb;
  s_wake_isr_cb = wake_isr_cb;
  s_wake_ctx = wake_ctx;
  s_timer_active = false;
  s_dropped_batches = 0;
  s_batch_seq = 0;
  s_sim_phase = 0;
  memset(&s_building_batch, 0, sizeof(s_building_batch));

  if (s_batch_queue == NULL) {
    s_batch_queue =
        xQueueCreate(HIGHRATE_BATCH_QUEUE_DEPTH, sizeof(mesh_highrate_batch_t));
    if (s_batch_queue == NULL) {
      ESP_LOGE(TAG, "Failed to allocate high-rate batch queue");
      return ESP_ERR_NO_MEM;
    }
  }

  if (s_gptimer == NULL) {
    esp_err_t err = ESP_FAIL;
    int alloc_prio = 0;
    int alloc_core = xPortGetCoreID();
#if !CONFIG_FREERTOS_UNICORE
    /* Pin high-rate gptimer ISR to CPU1 so CPU0 Wi-Fi/Mesh/I2C/SPI bursts never drop 1 kHz ticks */
    SemaphoreHandle_t done_sem = xSemaphoreCreateBinary();
    if (done_sem != NULL) {
      gptimer_init_ctx_t ctx = {
          .done_sem = done_sem,
          .result = ESP_FAIL,
          .allocated_prio = 0,
          .allocated_core = 1,
      };
      if (xTaskCreatePinnedToCore(gptimer_core1_init_task, "hr_tmr_init", 3072,
                                  &ctx, 6, NULL, 1) == pdPASS) {
        xSemaphoreTake(done_sem, portMAX_DELAY);
        err = ctx.result;
        alloc_prio = ctx.allocated_prio;
        alloc_core = ctx.allocated_core;
      } else {
        err = init_gptimer_on_current_core(&alloc_prio);
      }
      vSemaphoreDelete(done_sem);
    } else {
      err = init_gptimer_on_current_core(&alloc_prio);
    }
#else
    err = init_gptimer_on_current_core(&alloc_prio);
#endif
    if (err != ESP_OK) {
      ESP_LOGE(TAG, "High-rate gptimer init failed: %s", esp_err_to_name(err));
      return err;
    }
    ESP_LOGI(TAG,
             "High-rate gptimer ready on CPU%d (intr_priority=%d, IRAM-safe, 10 MHz)",
             alloc_core, alloc_prio);
  }

  load_port_freqs_from_nvs_once();
  return apply_timer_config(s_stress_wave, s_encoding);
}

void mesh_highrate_deinit(void) {
  if (s_gptimer != NULL) {
    if (s_timer_active) {
      s_timer_active = false;
      (void)gptimer_stop(s_gptimer);
    }
    (void)gptimer_disable(s_gptimer);
    (void)gptimer_del_timer(s_gptimer);
    s_gptimer = NULL;
  }
  if (s_batch_queue != NULL) {
    vQueueDelete(s_batch_queue);
    s_batch_queue = NULL;
  }
  s_wake_cb = NULL;
  s_wake_isr_cb = NULL;
  s_wake_ctx = NULL;
}

esp_err_t mesh_highrate_configure(uint16_t freq_hz, bool stress_test,
                                  mesh_highrate_encoding_t encoding) {
  mesh_stress_wave_t wave = MESH_STRESS_WAVE_OFF;
  if (stress_test) {
    wave = (s_stress_wave != MESH_STRESS_WAVE_OFF) ? s_stress_wave
                                                   : MESH_STRESS_WAVE_TRIANGLE;
  }
  return mesh_highrate_configure_wave(freq_hz, wave, encoding);
}

static esp_err_t apply_timer_config(mesh_stress_wave_t wave,
                                    mesh_highrate_encoding_t encoding) {
  if (s_gptimer == NULL || s_batch_queue == NULL) {
    return ESP_ERR_INVALID_STATE;
  }

  if (s_timer_active) {
    s_timer_active = false;
    (void)gptimer_stop(s_gptimer);
  }
  xQueueReset(s_batch_queue);
  memset(&s_building_batch, 0, sizeof(s_building_batch));
  memset(s_port_building, 0, sizeof(s_port_building));
  memset(s_port_dds_acc, 0, sizeof(s_port_dds_acc));
  s_batch_seq = 0;
  s_sim_phase = 0;
  s_sine_phase_acc = 0;

  /* Fixed 1000 samples/cycle so wave density scales proportionally with freq_hz */
  s_sine_phase_inc =
      (uint32_t)((1ULL << 32) / (uint64_t)MESH_STRESS_CYCLE_SAMPLES);

  bool stress_test = (wave != MESH_STRESS_WAVE_OFF);
  s_stress_wave = wave;
  s_encoding = encoding;

  uint16_t max_hr_hz = 0;
  uint16_t max_any_hz = 0;
  for (uint8_t p = 0; p < MESH_HIGHRATE_MAX_PORTS; p++) {
    uint16_t pf = s_port_freq_hz[p];
    if (pf > max_any_hz) {
      max_any_hz = pf;
    }
    if (pf > MESH_BATCH_THRESHOLD_HZ && pf > max_hr_hz) {
      max_hr_hz = pf;
    }
    s_port_batch_size[p] = compute_batch_size(pf);
    s_port_stagger_rem[p] =
        (uint16_t)(((uint32_t)s_port_batch_size[p] * p) / MESH_HIGHRATE_MAX_PORTS);
  }

  uint16_t base_hz = stress_test ? s_freq_hz : max_hr_hz;
  if (!stress_test) {
    s_freq_hz = max_any_hz;
  }
  s_timer_base_hz = base_hz;
  s_batch_size = compute_batch_size(stress_test ? s_freq_hz : base_hz);

  bool need_timer =
      (!stress_test && max_hr_hz > MESH_BATCH_THRESHOLD_HZ) ||
      (stress_test && s_freq_hz > 0U);
  if (need_timer && base_hz > 0U) {
    uint32_t dt_q10 = TimeManager_GetSecondTicksUsQ10();
    double sec_ticks = ((double)dt_q10 * HIGHRATE_GPTIMER_TICKS_PER_US) / 1024.0;
    uint64_t nominal_ticks = HIGHRATE_GPTIMER_RES_HZ / (uint64_t)base_hz;
    uint64_t period_ticks = (uint64_t)llround(sec_ticks / (double)base_hz);
    if (nominal_ticks < 1000ULL) {
      nominal_ticks = 1000ULL; /* Hard floor: 10,000 Hz (100 us = 1000 ticks @ 10 MHz) */
    }
    if (period_ticks < 950ULL) {
      period_ticks = 950ULL;
    }

    s_nominal_alarm_ticks = nominal_ticks;
    s_current_alarm_ticks = period_ticks;
    s_pending_alarm_ticks = 0U;
    s_last_trim_esp_us = esp_timer_get_time();
    s_last_isr_esp_us = s_last_trim_esp_us;
    s_rate_phase_err_ticks = 0.0;

    gptimer_alarm_config_t alarm_cfg = {
        .alarm_count = period_ticks,
        .reload_count = 0,
        .flags.auto_reload_on_alarm = true,
    };
    esp_err_t err = gptimer_set_raw_count(s_gptimer, 0);
    if (err == ESP_OK) {
      err = gptimer_set_alarm_action(s_gptimer, &alarm_cfg);
    }
    if (err == ESP_OK) {
      s_timer_active = true;
      err = gptimer_start(s_gptimer);
    }
    if (err != ESP_OK) {
      s_timer_active = false;
      ESP_LOGE(TAG, "Start %u Hz gptimer failed: %s", (unsigned)base_hz,
               esp_err_to_name(err));
      return err;
    }
  }

  ESP_LOGI(TAG,
           "Send config: ports=[%u,%u,%u] Hz, timer_base=%u Hz, wave=%d",
           (unsigned)s_port_freq_hz[0], (unsigned)s_port_freq_hz[1],
           (unsigned)s_port_freq_hz[2], (unsigned)base_hz, (int)wave);

  if (s_wake_cb != NULL) {
    s_wake_cb(s_wake_ctx);
  }
  if (s_mode_change_cb != NULL) {
    s_mode_change_cb(s_freq_hz, stress_test, s_mode_change_ctx);
  }
  return ESP_OK;
}

esp_err_t mesh_highrate_configure_wave(uint16_t freq_hz,
                                       mesh_stress_wave_t wave,
                                       mesh_highrate_encoding_t encoding) {
  if (freq_hz > MESH_SEND_FREQ_MAX_HZ) {
    ESP_LOGE(TAG,
             "Rejected send frequency %u Hz: exceeds hard limit %u Hz!",
             (unsigned)freq_hz, (unsigned)MESH_SEND_FREQ_MAX_HZ);
    return ESP_ERR_INVALID_ARG;
  }
  s_freq_hz = freq_hz;
  for (uint8_t p = 0; p < MESH_HIGHRATE_MAX_PORTS; p++) {
    s_port_freq_hz[p] = freq_hz;
  }
  memset(s_port_seq, 0, sizeof(s_port_seq));
  /* Persist real-sensor send frequencies across reboots (never persist stress wave) */
  if (wave == MESH_STRESS_WAVE_OFF) {
    save_port_freqs_to_nvs();
  }
  return apply_timer_config(wave, encoding);
}

esp_err_t mesh_highrate_apply_saved_or_default(mesh_highrate_encoding_t encoding,
                                               bool init_stress) {
  load_port_freqs_from_nvs_once();
  if (!s_has_saved_nvs_freqs) {
    for (uint8_t p = 0; p < MESH_HIGHRATE_MAX_PORTS; p++) {
      s_port_freq_hz[p] = CONFIG_MESH_SEND_FREQ_HZ;
    }
    s_freq_hz = CONFIG_MESH_SEND_FREQ_HZ;
  }
  mesh_stress_wave_t wave =
      init_stress ? MESH_STRESS_WAVE_TRIANGLE : MESH_STRESS_WAVE_OFF;
  memset(s_port_seq, 0, sizeof(s_port_seq));
  return apply_timer_config(wave, encoding);
}

bool mesh_highrate_has_saved_nvs_config(void) {
  return s_has_saved_nvs_freqs;
}

esp_err_t mesh_highrate_set_port_freq_hz(uint8_t port, uint16_t freq_hz) {
  if (port < 1U || port > MESH_HIGHRATE_MAX_PORTS ||
      freq_hz > MESH_SEND_FREQ_MAX_HZ) {
    return ESP_ERR_INVALID_ARG;
  }
  s_port_freq_hz[port - 1U] = freq_hz;
  save_port_freqs_to_nvs();
  return apply_timer_config(s_stress_wave, s_encoding);
}

esp_err_t mesh_highrate_set_all_port_freqs(const uint16_t freqs[3]) {
  if (freqs == NULL) {
    return ESP_ERR_INVALID_ARG;
  }
  for (uint8_t p = 0; p < MESH_HIGHRATE_MAX_PORTS; p++) {
    if (freqs[p] > MESH_SEND_FREQ_MAX_HZ) {
      return ESP_ERR_INVALID_ARG;
    }
  }
  for (uint8_t p = 0; p < MESH_HIGHRATE_MAX_PORTS; p++) {
    s_port_freq_hz[p] = freqs[p];
  }
  save_port_freqs_to_nvs();
  return apply_timer_config(s_stress_wave, s_encoding);
}

uint16_t mesh_highrate_get_port_freq_hz(uint8_t port) {
  if (port < 1U || port > MESH_HIGHRATE_MAX_PORTS) {
    return s_freq_hz;
  }
  return s_port_freq_hz[port - 1U];
}

uint16_t mesh_highrate_get_freq_hz(void) { return s_freq_hz; }

bool mesh_highrate_is_stress_test(void) {
  return s_stress_wave != MESH_STRESS_WAVE_OFF;
}

mesh_stress_wave_t mesh_highrate_get_stress_wave(void) { return s_stress_wave; }

bool mesh_highrate_is_batching(void) {
  return s_freq_hz > MESH_BATCH_THRESHOLD_HZ;
}

uint16_t mesh_highrate_get_batch_size(void) { return s_batch_size; }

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

void mesh_highrate_set_sensor_port(uint8_t port) {
  if (port > MESH_HIGHRATE_MAX_PORTS) {
    port = 0;
  }
  s_target_sensor_port = port;
}

uint8_t mesh_highrate_get_sensor_port(void) { return s_target_sensor_port; }

void mesh_highrate_update_cached_sensor_type(uint8_t port, uint8_t sensor_type) {
  if (port < 1U || port > MESH_HIGHRATE_MAX_PORTS) {
    return;
  }
  s_port_sensor_type[port - 1U] = sensor_type;
}

void mesh_highrate_update_cached_sensor_multi(uint8_t port, uint8_t sensor_type,
                                              uint8_t field_count,
                                              const float *values, bool valid) {
  if (port == 0U) {
    if (!valid) {
      for (uint8_t i = 0; i < MESH_HIGHRATE_MAX_PORTS; i++) {
        s_port_valid[i] = false;
      }
    }
    return;
  }
  if (port > MESH_HIGHRATE_MAX_PORTS) {
    return;
  }
  uint8_t idx = (uint8_t)(port - 1U);
  if (!valid || values == NULL || field_count == 0U) {
    s_port_valid[idx] = false;
    return;
  }
  if (field_count > MESH_HIGHRATE_MAX_FIELDS) {
    field_count = MESH_HIGHRATE_MAX_FIELDS;
  }

  float max_abs = 0.0f;
  int32_t tmp_x100[MESH_HIGHRATE_MAX_FIELDS] = {0};
  for (uint8_t f = 0; f < field_count; f++) {
    float v = values[f];
    if (!isfinite(v)) {
      v = 0.0f;
    }
    float av = v < 0.0f ? -v : v;
    if (av > max_abs) {
      max_abs = av;
    }
    double scaled100 = (double)v * 100.0;
    if (scaled100 > 2147483000.0) {
      scaled100 = 2147483000.0;
    } else if (scaled100 < -2147483000.0) {
      scaled100 = -2147483000.0;
    }
    tmp_x100[f] = (int32_t)(scaled100 >= 0.0 ? (scaled100 + 0.5) : (scaled100 - 0.5));
  }

  uint16_t scale = 100U;
  if (max_abs > 3000.0f) {
    scale = 1U;
  } else if (max_abs > 300.0f) {
    scale = 10U;
  }

  for (uint8_t f = 0; f < field_count; f++) {
    s_port_vals_x100[idx][f] = tmp_x100[f];
  }
  s_port_field_count[idx] = field_count;
  s_port_sensor_type[idx] = sensor_type;
  s_port_scale[idx] = scale;
  s_port_valid[idx] = true;
}

void mesh_highrate_update_cached_sensor(uint8_t port, float value, bool valid) {
  if (port == 0U || !valid) {
    mesh_highrate_update_cached_sensor_multi(port, 255U, 0U, NULL, false);
    return;
  }
  if (port > MESH_HIGHRATE_MAX_PORTS) {
    return;
  }
  uint8_t st = s_port_sensor_type[port - 1U];
  mesh_highrate_update_cached_sensor_multi(port, st, 1U, &value, valid);
}

/**
 * @brief First-order fractional phase-accumulator rate trim (task context).
 *        Adjusts 10 MHz gptimer alarm_count by +/-1 tick (0.1 us) only when
 *        accumulated crystal drift reaches one trim window, eliminating
 *        long-term sample-count slip with zero ISR overhead.
 */
static void highrate_disciplined_rate_trim(void) {
  if (!s_timer_active || s_gptimer == NULL || s_timer_base_hz == 0U ||
      !TimeManager_IsPpsActive()) {
    return;
  }

  int64_t now_us = esp_timer_get_time();
  int64_t elapsed_us = now_us - s_last_trim_esp_us;
  if (elapsed_us < HIGHRATE_TRIM_WINDOW_US) {
    return;
  }
  s_last_trim_esp_us = now_us;

  if (elapsed_us > 5000000LL) {
    /* Reset accumulator after long pause */
    s_rate_phase_err_ticks = 0.0;
    return;
  }

  uint32_t dt_q10 = TimeManager_GetSecondTicksUsQ10();
  double ideal_ticks =
      (((double)dt_q10 * HIGHRATE_GPTIMER_TICKS_PER_US) / 1024.0) /
      (double)s_timer_base_hz;
  double cycles_in_win =
      ((double)elapsed_us * HIGHRATE_GPTIMER_TICKS_PER_US) /
      (double)s_current_alarm_ticks;
  s_rate_phase_err_ticks +=
      (ideal_ticks - (double)s_current_alarm_ticks) * cycles_in_win;

  int64_t base_rounded = (int64_t)llround(ideal_ticks);
  int64_t target_ticks = base_rounded;
  double next_win_cycles =
      ((double)HIGHRATE_TRIM_WINDOW_US * HIGHRATE_GPTIMER_TICKS_PER_US) /
      (double)base_rounded;
  if (next_win_cycles < 1.0) {
    next_win_cycles = 1.0;
  }

  if (s_rate_phase_err_ticks >= next_win_cycles) {
    target_ticks = base_rounded + 1;
  } else if (s_rate_phase_err_ticks <= -next_win_cycles) {
    target_ticks = base_rounded - 1;
  }

  /* Safety clamp within +/-0.2% of nominal period */
  int64_t margin = (int64_t)(s_nominal_alarm_ticks / 500ULL) + 2;
  int64_t min_t = (int64_t)s_nominal_alarm_ticks - margin;
  int64_t max_t = (int64_t)s_nominal_alarm_ticks + margin;
  if (min_t < 950) {
    min_t = 950;
  }
  if (target_ticks < min_t) {
    target_ticks = min_t;
  } else if (target_ticks > max_t) {
    target_ticks = max_t;
  }

  if ((uint64_t)target_ticks != s_current_alarm_ticks) {
    /* Hand off to highrate_gptimer_isr_cb() so alarm_count is updated safely
     * right after counter auto-reload to 0 (zero risk of missed equality match). */
    s_pending_alarm_ticks = (uint32_t)target_ticks;
  }
}

void mesh_highrate_check_health(void) {
  if (!s_timer_active || s_gptimer == NULL) {
    return;
  }
  int64_t now_us = esp_timer_get_time();
  int64_t last_us = s_last_isr_esp_us;
  if (last_us > 0 && (now_us - last_us) > 500000LL) {
    uint64_t reload_alarm = s_current_alarm_ticks;
    if (reload_alarm < 950ULL) {
      reload_alarm = (s_nominal_alarm_ticks >= 950ULL) ? s_nominal_alarm_ticks : 10000ULL;
    }
    ESP_LOGW(TAG, "High-rate gptimer stalled (%lld ms), auto-recovering (alarm=%" PRIu64 ")",
             (long long)((now_us - last_us) / 1000LL), reload_alarm);
    s_pending_alarm_ticks = 0U;
    (void)gptimer_stop(s_gptimer);
    (void)gptimer_set_raw_count(s_gptimer, 0);
    gptimer_alarm_config_t alarm_cfg = {
        .alarm_count = reload_alarm,
        .reload_count = 0,
        .flags.auto_reload_on_alarm = true,
    };
    (void)gptimer_set_alarm_action(s_gptimer, &alarm_cfg);
    s_last_isr_esp_us = esp_timer_get_time();
    (void)gptimer_start(s_gptimer);
  }
}

bool mesh_highrate_pop_batch(mesh_highrate_batch_t *out_batch) {
  if (out_batch == NULL || s_batch_queue == NULL) {
    return false;
  }
  if (xQueueReceive(s_batch_queue, out_batch, 0) != pdTRUE) {
    return false;
  }
  highrate_disciplined_rate_trim();
  if (out_batch->t0_ms == 0) {
    if (out_batch->t0_esp_us > 0) {
      uint64_t ep_us = TimeManager_EspUsToEpochUs(out_batch->t0_esp_us);
      if (ep_us >= 1577836800000000ULL) {
        out_batch->t0_ms = (ep_us + 500ULL) / 1000ULL;
      }
    }
    if (out_batch->t0_ms == 0) {
      out_batch->t0_ms = TimeManager_GetEpochTimeMs();
    }
    if (out_batch->t0_ms == 0) {
      out_batch->t0_ms = current_epoch_ms();
    }
  }
  return true;
}

void mesh_highrate_clear_queue(void) {
  if (s_batch_queue != NULL) {
    xQueueReset(s_batch_queue);
  }
}

uint32_t mesh_highrate_get_dropped_batches(void) { return s_dropped_batches; }

bool mesh_highrate_is_binary_frame(const uint8_t *frame, size_t len) {
  return frame != NULL && len >= MESH_BIN_MIN_FRAME_LEN &&
         frame[0] == MESH_BIN_SYNC0 && frame[1] == MESH_BIN_SYNC1;
}

bool mesh_highrate_parse_binary_origin(const uint8_t *frame, size_t len,
                                       uint8_t *out_ver, char *mac_out,
                                       size_t mac_cap, uint32_t *out_seq,
                                       int *out_level) {
  if (!mesh_highrate_is_binary_frame(frame, len)) {
    return false;
  }
  uint16_t payload_len = read_u16_le(frame + 2);
  if ((size_t)payload_len + 6U != len ||
      payload_len < MESH_BIN_MIN_PAYLOAD_LEN ||
      payload_len > MESH_BIN_MAX_PAYLOAD_LEN) {
    return false;
  }

  uint16_t rx_crc = read_u16_le(frame + 4 + payload_len);
  uint16_t calc_crc = mesh_highrate_crc16(frame, (size_t)payload_len + 4U);
  if (rx_crc != calc_crc) {
    return false;
  }

  const uint8_t *p = frame + 4;
  uint8_t ver = p[0];
  if (ver != MESH_BIN_VER_BURST && ver != MESH_BIN_VER_TELEMETRY &&
      ver != MESH_BIN_VER_ROOT_STATUS && ver != MESH_BIN_VER_SENSOR &&
      ver != MESH_BIN_VER_NODE_STATUS) {
    return false;
  }

  if (out_ver != NULL) {
    *out_ver = ver;
  }
  if (mac_out != NULL && mac_cap >= 18U) {
    snprintf(mac_out, mac_cap, "%02X:%02X:%02X:%02X:%02X:%02X",
             p[4], p[5], p[6], p[7], p[8], p[9]);
  }
  if (out_seq != NULL) {
    if (ver == MESH_BIN_VER_BURST && payload_len >= MESH_BIN_PAYLOAD_HDR_LEN) {
      *out_seq = read_u32_le(p + 18);
    } else if (ver == MESH_BIN_VER_SENSOR &&
               payload_len >= MESH_BIN_V4_HDR_LEN) {
      *out_seq = read_u32_le(p + 18);
    } else if (ver == MESH_BIN_VER_TELEMETRY &&
               payload_len >= MESH_BIN_V2_HDR_LEN) {
      *out_seq = read_u32_le(p + 14);
    } else if (ver == MESH_BIN_VER_NODE_STATUS &&
               payload_len >= MESH_BIN_V5_HDR_LEN) {
      *out_seq = read_u32_le(p + 16);
    } else {
      *out_seq = 0;
    }
  }
  if (out_level != NULL) {
    if (ver == MESH_BIN_VER_ROOT_STATUS) {
      *out_level = 1;
    } else {
      *out_level = (int)p[2];
    }
  }
  return true;
}

bool mesh_highrate_parse_binary_header(const uint8_t *frame, size_t len,
                                       mesh_bin_header_t *out_hdr) {
  if (!mesh_highrate_is_binary_frame(frame, len) ||
      len < MESH_BIN_FRAME_OVERHEAD || out_hdr == NULL) {
    return false;
  }
  uint16_t payload_len = read_u16_le(frame + 2);
  if ((size_t)payload_len + 6U != len ||
      payload_len < MESH_BIN_PAYLOAD_HDR_LEN ||
      payload_len > MESH_BIN_MAX_PAYLOAD_LEN) {
    return false;
  }

  uint16_t rx_crc = read_u16_le(frame + 4 + payload_len);
  uint16_t calc_crc = mesh_highrate_crc16(frame, (size_t)payload_len + 4U);
  if (rx_crc != calc_crc) {
    return false;
  }

  const uint8_t *p = frame + 4;
  uint8_t ver = p[0];
  out_hdr->version = ver;
  out_hdr->flags = p[1];
  out_hdr->mesh_level = p[2];
  out_hdr->port = p[3];
  memcpy(out_hdr->mac_raw, p + 4, 6);
  snprintf(out_hdr->mac_str, sizeof(out_hdr->mac_str),
           "%02X:%02X:%02X:%02X:%02X:%02X", p[4], p[5], p[6], p[7], p[8], p[9]);

  if (ver == MESH_BIN_VER_BURST) {
    out_hdr->sensor_type = 255U;
    out_hdr->field_count = 1U;
    out_hdr->rate_hz = read_u16_le(p + 10);
    out_hdr->scale = read_u16_le(p + 12);
    out_hdr->peak = read_u16_le(p + 14);
    out_hdr->sample_count = read_u16_le(p + 16);
    out_hdr->seq = read_u32_le(p + 18);
    out_hdr->t0_ms = read_u64_le(p + 22);
    if ((size_t)out_hdr->sample_count * 2U + MESH_BIN_PAYLOAD_HDR_LEN !=
        (size_t)payload_len) {
      return false;
    }
    return true;
  }

  if (ver == MESH_BIN_VER_SENSOR && payload_len >= MESH_BIN_V4_HDR_LEN) {
    out_hdr->sensor_type = p[10];
    out_hdr->field_count = p[11];
    out_hdr->rate_hz = read_u16_le(p + 12);
    out_hdr->scale = read_u16_le(p + 14);
    out_hdr->sample_count = read_u16_le(p + 16);
    out_hdr->seq = read_u32_le(p + 18);
    out_hdr->t0_ms = read_u64_le(p + 22);
    out_hdr->peak = read_u16_le(p + 30);
    size_t elem_size = (out_hdr->flags & MESH_V4_FLAG_FMT_FLOAT32) ? 4U : 2U;
    size_t expected = MESH_BIN_V4_HDR_LEN +
                      (size_t)out_hdr->sample_count *
                          (size_t)out_hdr->field_count * elem_size;
    return expected == (size_t)payload_len;
  }

  return false;
}

int mesh_highrate_encode_batch(uint8_t *buffer, size_t capacity,
                               const mesh_highrate_batch_t *batch,
                               bool *out_is_binary) {
  if (buffer == NULL || batch == NULL || batch->count == 0) {
    return -1;
  }
  if (out_is_binary != NULL) {
    *out_is_binary = false;
  }

  uint8_t mac[6] = {0};
  (void)esp_read_mac(mac, ESP_MAC_WIFI_STA);

  /* Unified MSBIN v4 binary encoding (default & mandatory for multi-field or >100 samples) */
  uint8_t fc = (batch->field_count > 0U && batch->field_count <= MESH_HIGHRATE_MAX_FIELDS)
                   ? batch->field_count
                   : 1U;
  uint16_t total_vals = (uint16_t)(batch->count * (uint16_t)fc);
  if (total_vals == 0U || total_vals > MESH_HIGHRATE_MAX_BATCH_SAMPLES) {
    return -1;
  }

  if (batch->encoding == MESH_HIGHRATE_ENC_BINARY ||
      fc > 1U ||
      total_vals > MESH_HIGHRATE_B64_MAX_SAMPLES) {
    uint16_t payload_len =
        (uint16_t)(MESH_BIN_V4_HDR_LEN + total_vals * 2U);
    size_t total_len = (size_t)payload_len + 6U;
    if (total_len > capacity) {
      return -1;
    }

    buffer[0] = MESH_BIN_SYNC0;
    buffer[1] = MESH_BIN_SYNC1;
    write_u16_le(buffer + 2, payload_len);

    uint8_t *p = buffer + 4;
    p[0] = MESH_BIN_VER_SENSOR;
    uint8_t flags = batch->stress_test ? MESH_V4_FLAG_STRESS : 0U;
    if (batch->wave_type == MESH_STRESS_WAVE_SINE) {
      flags |= MESH_V4_FLAG_WAVE_SINE;
    }
    if (batch->t0_ms >= 1577836800000ULL) {
      flags |= MESH_V4_FLAG_RTC_VALID;
    }
    p[1] = flags;
    p[2] = MeshManager_IsStandaloneRunning() ? 255U
                                             : (uint8_t)esp_mesh_lite_get_level();
    p[3] = batch->port;
    memcpy(p + 4, mac, 6);
    p[10] = batch->stress_test ? 255U : batch->sensor_type;
    p[11] = fc;
    write_u16_le(p + 12, batch->rate_hz);
    write_u16_le(p + 14, batch->scale > 0U ? batch->scale : 1U);
    write_u16_le(p + 16, batch->count);
    write_u32_le(p + 18, batch->seq);
    write_u64_le(p + 22, batch->t0_ms);
    write_u16_le(p + 30, batch->peak);

    uint8_t *s_dst = p + MESH_BIN_V4_HDR_LEN;
    for (uint16_t i = 0; i < total_vals; i++) {
      write_u16_le(s_dst + i * 2U, (uint16_t)batch->samples[i]);
    }

    uint16_t crc = mesh_highrate_crc16(buffer, (size_t)payload_len + 4U);
    write_u16_le(buffer + 4 + payload_len, crc);

    if (out_is_binary != NULL) {
      *out_is_binary = true;
    }
    return (int)total_len;
  }

  /* Legacy JSON / Base64 paths (kept for backward compatibility when explicitly chosen) */
  if (capacity < 160) {
    return -1;
  }
  char mac_string[18];
  snprintf(mac_string, sizeof(mac_string), "%02X:%02X:%02X:%02X:%02X:%02X",
           mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  int st_flag = batch->stress_test ? 1 : 0;
  int wt_flag = (int)batch->wave_type;

  if (batch->encoding == MESH_HIGHRATE_ENC_BASE64) {
    uint8_t raw[MESH_HIGHRATE_B64_MAX_SAMPLES * 2];
    for (uint16_t i = 0; i < batch->count; i++) {
      write_u16_le(raw + i * 2U, (uint16_t)batch->samples[i]);
    }
    char b64[((MESH_HIGHRATE_B64_MAX_SAMPLES * 2 + 2) / 3) * 4 + 1];
    size_t b64_len =
        base64_encode(raw, (size_t)batch->count * 2U, b64, sizeof(b64));
    if (b64_len == 0) {
      return -1;
    }
    int written = snprintf(
        (char *)buffer, capacity,
        "{\"v\":%d,\"type\":\"burst\",\"seq\":%" PRIu32
        ",\"n\":%d,\"M\":\"%s\",\"fs\":%u,\"t0\":%" PRIu64
        ",\"p\":%u,\"s\":%u,\"st\":%d,\"wt\":%d,\"pk\":%u,\"enc\":\"i16_b64\",\"cnt\":%u,\"b64\":\"%s\"}",
        MESH_TELEMETRY_JSON_SCHEMA, batch->seq,
        MeshManager_IsStandaloneRunning() ? 255 : esp_mesh_lite_get_level(),
        mac_string, (unsigned)batch->rate_hz, batch->t0_ms,
        (unsigned)batch->port, (unsigned)batch->scale, st_flag, wt_flag,
        (unsigned)batch->peak, (unsigned)batch->count, b64);
    if (written < 0 || (size_t)written >= capacity) {
      return -1;
    }
    return written;
  }

  /* JSON integer array ("d":[...]) */
  int header = snprintf(
      (char *)buffer, capacity,
      "{\"v\":%d,\"type\":\"burst\",\"seq\":%" PRIu32
      ",\"n\":%d,\"M\":\"%s\",\"fs\":%u,\"t0\":%" PRIu64
      ",\"p\":%u,\"s\":%u,\"st\":%d,\"wt\":%d,\"pk\":%u,\"enc\":\"i16_json\",\"cnt\":%u,\"d\":[",
      MESH_TELEMETRY_JSON_SCHEMA, batch->seq,
      MeshManager_IsStandaloneRunning() ? 255 : esp_mesh_lite_get_level(),
      mac_string, (unsigned)batch->rate_hz, batch->t0_ms,
      (unsigned)batch->port, (unsigned)batch->scale, st_flag, wt_flag,
      (unsigned)batch->peak, (unsigned)batch->count);
  if (header < 0 || (size_t)header >= capacity - 4U) {
    return -1;
  }

  size_t offset = (size_t)header;
  for (uint16_t i = 0; i < batch->count; i++) {
    int n = snprintf((char *)buffer + offset, capacity - offset, "%s%d",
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
