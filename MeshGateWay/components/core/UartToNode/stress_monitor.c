#include "stress_monitor.h"

#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

#include <ctype.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
  bool in_use;
  char mac[18];
  uint8_t mesh_level;
  uint8_t batch_size;
  uint16_t target_hz;
  uint16_t actual_hz;
  uint16_t peak;

  bool has_seq;
  uint32_t last_seq;
  bool has_sample;
  int16_t last_sample;

  uint32_t rx_batches;
  uint32_t lost_batches;
  uint32_t glitch_count;
  uint32_t total_samples;

  /* Rolling ~1s actual Hz estimator (excludes boundary batch to avoid +5% bias) */
  int64_t rate_win_start_us;
  uint32_t rate_win_samples;
  int64_t last_seen_us;

  /* Waveform circular buffer: 220 columns, bit7=glitch, bits0..6=amplitude 0..127 */
  uint8_t wave_ring[STRESS_WAVE_POINTS];
  uint16_t wave_head;
  uint16_t wave_count;
  uint8_t decimate_acc;
  bool pending_glitch;
} stress_node_slot_t;

static stress_node_slot_t s_nodes[STRESS_MAX_NODES];
static uint32_t s_uart_ovf_count = 0;
static SemaphoreHandle_t s_stress_mutex = NULL;

static int8_t b64_val(unsigned char c) {
  if (c >= 'A' && c <= 'Z') return (int8_t)(c - 'A');
  if (c >= 'a' && c <= 'z') return (int8_t)(c - 'a' + 26);
  if (c >= '0' && c <= '9') return (int8_t)(c - '0' + 52);
  if (c == '+') return 62;
  if (c == '/') return 63;
  return -1;
}

static size_t decode_b64_i16(const char *b64, size_t b64_len, int16_t *out,
                             size_t max_samples) {
  uint8_t raw[204];
  size_t raw_cap = max_samples * 2U;
  if (raw_cap > sizeof(raw)) {
    raw_cap = sizeof(raw);
  }
  size_t raw_len = 0;
  uint32_t acc = 0;
  int bits = 0;

  for (size_t i = 0; i < b64_len && raw_len < raw_cap; i++) {
    unsigned char ch = (unsigned char)b64[i];
    if (ch == '=' || ch == '"') {
      break;
    }
    int8_t v = b64_val(ch);
    if (v < 0) {
      continue;
    }
    acc = (acc << 6) | (uint32_t)v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      raw[raw_len++] = (uint8_t)((acc >> bits) & 0xFFU);
    }
  }

  size_t count = raw_len / 2U;
  if (count > max_samples) {
    count = max_samples;
  }
  for (size_t i = 0; i < count; i++) {
    uint16_t u = (uint16_t)raw[i * 2U] | ((uint16_t)raw[i * 2U + 1U] << 8);
    out[i] = (int16_t)u;
  }
  return count;
}

static size_t decode_json_i16_array(const char *p, int16_t *out,
                                    size_t max_samples) {
  size_t count = 0;
  while (*p && *p != ']' && count < max_samples) {
    while (*p == ' ' || *p == ',' || *p == '\t') {
      p++;
    }
    if (*p == ']' || *p == '\0') {
      break;
    }
    char *endptr = NULL;
    long v = strtol(p, &endptr, 10);
    if (endptr == p) {
      break;
    }
    if (v > 32767) v = 32767;
    if (v < -32768) v = -32768;
    out[count++] = (int16_t)v;
    p = endptr;
  }
  return count;
}

static bool extract_u32_field(const char *json, const char *key,
                              uint32_t *out) {
  const char *p = strstr(json, key);
  if (p == NULL) {
    return false;
  }
  p += strlen(key);
  while (*p == ' ' || *p == '\t') {
    p++;
  }
  if (!isdigit((unsigned char)*p)) {
    return false;
  }
  *out = (uint32_t)strtoul(p, NULL, 10);
  return true;
}

static bool extract_str_field(const char *json, const char *key, char *out,
                              size_t out_sz) {
  const char *p = strstr(json, key);
  if (p == NULL) {
    return false;
  }
  p += strlen(key);
  const char *end = strchr(p, '"');
  if (end == NULL || end == p) {
    return false;
  }
  size_t n = (size_t)(end - p);
  if (n >= out_sz) {
    n = out_sz - 1U;
  }
  memcpy(out, p, n);
  out[n] = '\0';
  return true;
}

static void prune_expired_locked(int64_t now_us) {
  const int64_t timeout_us = (int64_t)STRESS_NODE_TIMEOUT_MS * 1000LL;
  for (size_t i = 0; i < STRESS_MAX_NODES; i++) {
    if (s_nodes[i].in_use && (now_us - s_nodes[i].last_seen_us) > timeout_us) {
      s_nodes[i].in_use = false;
    }
  }
}

static void reset_slot_counters_locked(stress_node_slot_t *slot,
                                       uint16_t new_hz, int64_t now_us) {
  slot->target_hz = new_hz;
  slot->actual_hz = new_hz;
  slot->has_seq = false;
  slot->last_seq = 0;
  slot->has_sample = false;
  slot->last_sample = 0;
  slot->rx_batches = 0;
  slot->lost_batches = 0;
  slot->glitch_count = 0;
  slot->total_samples = 0;
  slot->rate_win_start_us = now_us;
  slot->rate_win_samples = 0;
  slot->wave_head = 0;
  slot->wave_count = 0;
  slot->decimate_acc = 0;
  slot->pending_glitch = false;
}

static stress_node_slot_t *find_or_alloc_slot_locked(const char *mac,
                                                     int64_t now_us) {
  int free_idx = -1;
  int oldest_idx = 0;
  int64_t oldest_us = INT64_MAX;

  for (int i = 0; i < STRESS_MAX_NODES; i++) {
    if (s_nodes[i].in_use) {
      if (strcmp(s_nodes[i].mac, mac) == 0) {
        return &s_nodes[i];
      }
      if (s_nodes[i].last_seen_us < oldest_us) {
        oldest_us = s_nodes[i].last_seen_us;
        oldest_idx = i;
      }
    } else if (free_idx < 0) {
      free_idx = i;
    }
  }

  int chosen = (free_idx >= 0) ? free_idx : oldest_idx;
  memset(&s_nodes[chosen], 0, sizeof(s_nodes[chosen]));
  s_nodes[chosen].in_use = true;
  strncpy(s_nodes[chosen].mac, mac, sizeof(s_nodes[chosen].mac) - 1U);
  s_nodes[chosen].mac[sizeof(s_nodes[chosen].mac) - 1U] = '\0';
  s_nodes[chosen].rate_win_start_us = now_us;
  s_nodes[chosen].last_seen_us = now_us;
  return &s_nodes[chosen];
}

static void push_wave_point(stress_node_slot_t *slot, int16_t val,
                            uint16_t peak, bool glitch) {
  int32_t clamped = val;
  if (clamped < 0) clamped = 0;
  uint16_t denom = (peak > 0) ? peak : 100U;
  uint32_t scaled = ((uint32_t)clamped * 127U + (denom / 2U)) / denom;
  if (scaled > 127U) {
    scaled = 127U;
  }
  uint8_t entry = (uint8_t)(scaled & STRESS_WAVE_AMP_MASK);
  if (glitch) {
    entry |= STRESS_WAVE_GLITCH_BIT;
  }
  slot->wave_ring[slot->wave_head] = entry;
  slot->wave_head = (uint16_t)((slot->wave_head + 1U) % STRESS_WAVE_POINTS);
  if (slot->wave_count < STRESS_WAVE_POINTS) {
    slot->wave_count++;
  }
}

void stress_monitor_init(void) {
  if (s_stress_mutex == NULL) {
    s_stress_mutex = xSemaphoreCreateMutex();
  }
}

void stress_monitor_record_uart_overflow(void) {
  if (s_stress_mutex == NULL) {
    s_uart_ovf_count++;
    return;
  }
  if (xSemaphoreTake(s_stress_mutex, pdMS_TO_TICKS(5)) == pdTRUE) {
    s_uart_ovf_count++;
    xSemaphoreGive(s_stress_mutex);
  }
}

void stress_monitor_ingest_burst_line(const char *line, size_t len) {
  if (line == NULL || len < 20) {
    return;
  }
  /* Only track Stress Test bursts ("st":1) */
  if (strstr(line, "\"st\":1") == NULL) {
    return;
  }

  if (s_stress_mutex == NULL) {
    stress_monitor_init();
    if (s_stress_mutex == NULL) {
      return;
    }
  }

  char mac[18] = {0};
  if (!extract_str_field(line, "\"M\":\"", mac, sizeof(mac))) {
    return;
  }

  uint32_t fs_u32 = 0;
  uint32_t seq_u32 = 0;
  uint32_t level_u32 = 0;
  uint32_t peak_u32 = 0;
  uint32_t cnt_u32 = 0;

  (void)extract_u32_field(line, "\"fs\":", &fs_u32);
  (void)extract_u32_field(line, "\"seq\":", &seq_u32);
  (void)extract_u32_field(line, "\"n\":", &level_u32);
  (void)extract_u32_field(line, "\"pk\":", &peak_u32);
  (void)extract_u32_field(line, "\"cnt\":", &cnt_u32);

  /* Decode samples into small stack buffer (max 100 samples = 200 bytes) */
  int16_t samples[100];
  size_t sample_count = 0;

  const char *b64_key = strstr(line, "\"b64\":\"");
  if (b64_key != NULL) {
    const char *b64_start = b64_key + 7;
    const char *b64_end = strchr(b64_start, '"');
    if (b64_end != NULL && b64_end > b64_start) {
      sample_count = decode_b64_i16(b64_start, (size_t)(b64_end - b64_start),
                                    samples, 100);
    }
  } else {
    const char *arr_key = strstr(line, "\"d\":[");
    if (arr_key != NULL) {
      sample_count = decode_json_i16_array(arr_key + 5, samples, 100);
    }
  }

  if (sample_count == 0 && cnt_u32 > 0) {
    sample_count = (cnt_u32 > 100U) ? 100U : (size_t)cnt_u32;
    memset(samples, 0, sample_count * sizeof(int16_t));
  }

  uint16_t freq_hz = (fs_u32 > 1000U) ? 1000U : (uint16_t)fs_u32;
  uint16_t peak = (uint16_t)peak_u32;
  if (peak == 0) {
    peak = (freq_hz / 2U >= 2U) ? (uint16_t)(freq_hz / 2U) : 2U;
  }

  int64_t now_us = esp_timer_get_time();

  if (xSemaphoreTake(s_stress_mutex, pdMS_TO_TICKS(10)) != pdTRUE) {
    return;
  }

  prune_expired_locked(now_us);
  stress_node_slot_t *slot = find_or_alloc_slot_locked(mac, now_us);

  if (freq_hz > 0 && slot->target_hz != 0 && slot->target_hz != freq_hz) {
    reset_slot_counters_locked(slot, freq_hz, now_us);
  } else if (slot->has_seq && seq_u32 == 1U && slot->last_seq > 1U) {
    /* Node restarted its stress sequence */
    reset_slot_counters_locked(slot, freq_hz, now_us);
  }

  slot->target_hz = freq_hz;
  slot->mesh_level = (uint8_t)level_u32;
  slot->peak = peak;
  slot->batch_size =
      (cnt_u32 > 0) ? (uint8_t)cnt_u32 : (uint8_t)sample_count;
  slot->last_seen_us = now_us;

  bool seq_gap_occurred = false;
  if (slot->has_seq && seq_u32 > slot->last_seq + 1U) {
    slot->lost_batches += (seq_u32 - slot->last_seq - 1U);
    seq_gap_occurred = true;
  }
  slot->last_seq = seq_u32;
  slot->has_seq = true;
  slot->rx_batches++;
  slot->total_samples += (uint32_t)sample_count;

  /* Rolling ~1s actual Hz calculation (start window on first batch) */
  if (slot->rx_batches == 1U) {
    slot->rate_win_start_us = now_us;
    slot->rate_win_samples = 0;
    slot->actual_hz = freq_hz;
  } else {
    slot->rate_win_samples += (uint32_t)sample_count;
    int64_t dt_us = now_us - slot->rate_win_start_us;
    if (dt_us >= 1000000LL) {
      uint32_t hz = (uint32_t)(((uint64_t)slot->rate_win_samples * 1000000ULL +
                                (uint64_t)(dt_us / 2LL)) /
                               (uint64_t)dt_us);
      slot->actual_hz = (hz > 9999U) ? 9999U : (uint16_t)hz;
      slot->rate_win_start_us = now_us;
      slot->rate_win_samples = 0;
    }
  }

  /* Stride so 1000Hz renders ~200 px/s (~1.1 full cycles across 220px box) */
  uint8_t stride = (freq_hz > 200U) ? (uint8_t)(freq_hz / 200U) : 1U;
  if (stride < 1U) stride = 1U;

  if (seq_gap_occurred) {
    slot->pending_glitch = true;
  }

  for (size_t i = 0; i < sample_count; i++) {
    int16_t val = samples[i];
    if (slot->has_sample) {
      int32_t diff = (int32_t)val - (int32_t)slot->last_sample;
      if (diff < 0) diff = -diff;
      if (diff != 1) {
        slot->glitch_count++;
        slot->pending_glitch = true;
      }
    }
    slot->last_sample = val;
    slot->has_sample = true;

    slot->decimate_acc++;
    if (slot->decimate_acc >= stride) {
      slot->decimate_acc = 0;
      push_wave_point(slot, val, peak, slot->pending_glitch);
      slot->pending_glitch = false;
    }
  }

  xSemaphoreGive(s_stress_mutex);
}

static void compute_pcts(uint32_t rx, uint32_t lost, uint16_t *ok_x10,
                         uint16_t *loss_x10) {
  uint64_t expected = (uint64_t)rx + (uint64_t)lost;
  if (expected == 0) {
    *ok_x10 = 1000U;
    *loss_x10 = 0U;
    return;
  }
  uint32_t ok = (uint32_t)(((uint64_t)rx * 1000ULL + expected / 2ULL) / expected);
  if (ok > 1000U) ok = 1000U;
  *ok_x10 = (uint16_t)ok;
  *loss_x10 = (uint16_t)(1000U - ok);
}

size_t stress_monitor_get_active_count(void) {
  if (s_stress_mutex == NULL) {
    return 0;
  }
  size_t count = 0;
  int64_t now_us = esp_timer_get_time();
  if (xSemaphoreTake(s_stress_mutex, pdMS_TO_TICKS(10)) == pdTRUE) {
    prune_expired_locked(now_us);
    for (size_t i = 0; i < STRESS_MAX_NODES; i++) {
      if (s_nodes[i].in_use) {
        count++;
      }
    }
    xSemaphoreGive(s_stress_mutex);
  }
  return count;
}

bool stress_monitor_get_node_snapshot(size_t active_index,
                                      stress_node_snapshot_t *out,
                                      uint32_t *uart_ovf_out) {
  if (out == NULL || s_stress_mutex == NULL) {
    return false;
  }
  bool found = false;
  int64_t now_us = esp_timer_get_time();

  if (xSemaphoreTake(s_stress_mutex, pdMS_TO_TICKS(15)) == pdTRUE) {
    prune_expired_locked(now_us);
    if (uart_ovf_out != NULL) {
      *uart_ovf_out = s_uart_ovf_count;
    }
    size_t cur = 0;
    for (size_t i = 0; i < STRESS_MAX_NODES; i++) {
      if (!s_nodes[i].in_use) {
        continue;
      }
      if (cur == active_index) {
        const stress_node_slot_t *s = &s_nodes[i];
        memset(out, 0, sizeof(*out));
        strncpy(out->mac, s->mac, sizeof(out->mac) - 1U);
        out->mesh_level = s->mesh_level;
        out->batch_size = s->batch_size;
        out->target_hz = s->target_hz;
        out->actual_hz = s->actual_hz;
        out->peak = s->peak;
        out->last_seq = s->last_seq;
        out->rx_batches = s->rx_batches;
        out->lost_batches = s->lost_batches;
        out->glitch_count = s->glitch_count;
        out->total_samples = s->total_samples;
        compute_pcts(s->rx_batches, s->lost_batches, &out->ok_pct_x10,
                     &out->loss_pct_x10);

        out->wave_count = s->wave_count;
        if (s->wave_count > 0) {
          uint16_t start =
              (s->wave_count < STRESS_WAVE_POINTS)
                  ? 0U
                  : s->wave_head;
          for (uint16_t k = 0; k < s->wave_count; k++) {
            out->wave[k] =
                s->wave_ring[(start + k) % STRESS_WAVE_POINTS];
          }
        }
        found = true;
        break;
      }
      cur++;
    }
    xSemaphoreGive(s_stress_mutex);
  }
  return found;
}

size_t stress_monitor_get_summary(stress_node_summary_t *out_arr,
                                  size_t max_items) {
  if (out_arr == NULL || max_items == 0 || s_stress_mutex == NULL) {
    return 0;
  }
  size_t count = 0;
  int64_t now_us = esp_timer_get_time();

  if (xSemaphoreTake(s_stress_mutex, pdMS_TO_TICKS(10)) == pdTRUE) {
    prune_expired_locked(now_us);
    for (size_t i = 0; i < STRESS_MAX_NODES && count < max_items; i++) {
      if (!s_nodes[i].in_use) {
        continue;
      }
      const stress_node_slot_t *s = &s_nodes[i];
      size_t mlen = strlen(s->mac);
      if (mlen >= 8U) {
        memcpy(out_arr[count].mac_tail, s->mac + (mlen - 8U), 8U);
        out_arr[count].mac_tail[8] = '\0';
      } else {
        strncpy(out_arr[count].mac_tail, s->mac,
                sizeof(out_arr[count].mac_tail) - 1U);
        out_arr[count].mac_tail[sizeof(out_arr[count].mac_tail) - 1U] = '\0';
      }
      out_arr[count].target_hz = s->target_hz;
      uint16_t loss_tmp = 0;
      compute_pcts(s->rx_batches, s->lost_batches, &out_arr[count].ok_pct_x10,
                   &loss_tmp);
      out_arr[count].lost_batches = s->lost_batches;
      count++;
    }
    xSemaphoreGive(s_stress_mutex);
  }
  return count;
}

void stress_monitor_reset_stats(int active_index) {
  if (s_stress_mutex == NULL) {
    return;
  }
  int64_t now_us = esp_timer_get_time();
  if (xSemaphoreTake(s_stress_mutex, pdMS_TO_TICKS(20)) == pdTRUE) {
    prune_expired_locked(now_us);
    s_uart_ovf_count = 0;
    size_t cur = 0;
    for (size_t i = 0; i < STRESS_MAX_NODES; i++) {
      if (!s_nodes[i].in_use) {
        continue;
      }
      if (active_index < 0 || (int)cur == active_index) {
        reset_slot_counters_locked(&s_nodes[i], s_nodes[i].target_hz, now_us);
      }
      cur++;
    }
    xSemaphoreGive(s_stress_mutex);
  }
}
