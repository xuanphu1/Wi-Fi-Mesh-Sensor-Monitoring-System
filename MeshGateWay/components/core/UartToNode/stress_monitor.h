#ifndef STRESS_MONITOR_H
#define STRESS_MONITOR_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define STRESS_MAX_NODES 8
#define STRESS_WAVE_POINTS 220
#define STRESS_NODE_TIMEOUT_MS 4000U
#define STRESS_WAVE_GLITCH_BIT 0x80U
#define STRESS_WAVE_AMP_MASK 0x7FU

typedef struct {
  char mac[18];
  uint8_t mesh_level;
  uint8_t wave_type;     /* 1 = Triangle, 2 = Sine */
  uint16_t batch_size;
  uint16_t target_hz;
  uint16_t actual_hz;
  uint16_t peak;
  uint32_t last_seq;
  uint32_t rx_batches;
  uint32_t lost_batches;
  uint32_t glitch_count;
  uint32_t total_samples;
  uint16_t ok_pct_x10;   /* 0..1000 => 0.0% .. 100.0% */
  uint16_t loss_pct_x10; /* 0..1000 => 0.0% .. 100.0% */
  uint16_t wave_count;   /* 0..STRESS_WAVE_POINTS */
  uint8_t wave[STRESS_WAVE_POINTS]; /* oldest -> newest; bit7=glitch, bits0..6=0..127 */
} stress_node_snapshot_t;

typedef struct {
  char mac_tail[9]; /* last 8 chars "XX:XX:XX" */
  uint16_t target_hz;
  uint16_t ok_pct_x10;
  uint32_t lost_batches;
} stress_node_summary_t;

/** Initialize mutex/state (safe to call multiple times). */
void stress_monitor_init(void);

/** Fast zero-malloc parser for incoming UART burst JSON lines ("type":"burst"). */
void stress_monitor_ingest_burst_line(const char *line, size_t len);

/** Fast zero-malloc parser + CRC16 validator for MSBIN v1 binary frames (0xAA 0x55 ...). */
bool stress_monitor_ingest_binary_frame(const uint8_t *frame, size_t len);

/** CRC16-CCITT helper (poly 0x1021, init 0xFFFF) matching MSBIN v1 wire frames. */
uint16_t stress_monitor_crc16(const uint8_t *data, size_t len);

/** Increment Gateway UART RX FIFO overflow counter (shown on Stress UI). */
void stress_monitor_record_uart_overflow(void);

/** Return number of currently active stress-testing nodes (auto-expires stale nodes). */
size_t stress_monitor_get_active_count(void);

/** True if any high-rate binary/burst stream was received within the last 4s (used to pause heavy SystemMonitor locks). */
bool stress_monitor_is_highrate_active(void);

/** Copy snapshot of active stress node at logical index [0..active_count-1]. */
bool stress_monitor_get_node_snapshot(size_t active_index,
                                      stress_node_snapshot_t *out,
                                      uint32_t *uart_ovf_out);

/** Copy compact summary of active stress nodes for the multi-node footer bar. */
size_t stress_monitor_get_summary(stress_node_summary_t *out_arr,
                                  size_t max_items);

/** Reset counters for one active node (active_index >= 0) or all nodes (< 0). */
void stress_monitor_reset_stats(int active_index);

/** Toggle oscilloscope TIME/DIV scale between 1.2s (1..10kHz) and 12s (100..1000Hz). */
void stress_monitor_toggle_timebase(void);

/** Return current oscilloscope window label ("1.2s" or "12s"). */
const char *stress_monitor_get_timebase_label(void);

#ifdef __cplusplus
}
#endif

#endif // STRESS_MONITOR_H
