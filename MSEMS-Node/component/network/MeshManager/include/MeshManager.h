#ifndef MESH_MANAGER_H
#define MESH_MANAGER_H

#include "DataManager.h"
#include "ErrorCodes.h"
#include "freertos/FreeRTOS.h"
#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/** A complete JSON telemetry frame. The TCP newline delimiter is removed. */
typedef struct {
  uint32_t src_ip;
  uint16_t len;
  uint8_t data[MESH_TELEMETRY_FRAME_SIZE];
} mesh_gateway_frame_t;

typedef struct {
  PortId_t port;
  SensorType_t type;
  bool valid;
  uint8_t field_count;
  float values[5];
} mesh_telemetry_port_entry_t;

typedef bool (*mesh_telemetry_provider_fn)(mesh_telemetry_port_entry_t *out_entries,
                                           size_t max_entries,
                                           size_t *out_count,
                                           void *context);

esp_err_t MeshManager_SetTelemetryProvider(mesh_telemetry_provider_fn provider, void *context);
bool MeshManager_GetTelemetryEntries(mesh_telemetry_port_entry_t *out_entries,
                                     size_t max_entries,
                                     size_t *out_count);

typedef struct {
  uint32_t rx_frames;
  uint32_t queued_frames;
  uint32_t dropped_frames;
  uint32_t tx_frames;
  uint32_t reconnects;
} mesh_gateway_stats_t;

esp_err_t MeshManager_StartMesh(DataManager_t *data, mesh_role_t initial_role);
esp_err_t MeshManager_ResetState(void);
bool MeshManager_SwitchRole(mesh_role_t role);

bool MeshManager_IsStarted(void);
bool MeshManager_IsConnected(void);
bool MeshManager_IsTcpConnected(void);
bool MeshManager_IsRoot(void);
mesh_role_t MeshManager_GetRole(void);
uint8_t MeshManager_GetConnectedNodeCount(void);

void MeshManager_GetGatewayStats(mesh_gateway_stats_t *out_stats);
void MeshManager_GetGatewayQueueUsage(UBaseType_t *used, UBaseType_t *total);
bool MeshManager_ReceiveGatewayFrame(mesh_gateway_frame_t *frame,
                                     TickType_t timeout);

/** Callback for downstream frames received on Node from Root */
typedef void (*mesh_downstream_cb_t)(DataManager_t *data, const char *json_str, size_t len);

/** Wire encoding for high-rate (11..10000 Hz) batched telemetry frames. */
typedef enum {
  MESH_HIGHRATE_ENC_BASE64 = 0,
  MESH_HIGHRATE_ENC_JSON = 1,
  MESH_HIGHRATE_ENC_BINARY = 2,
} mesh_highrate_encoding_t;

/** Optional custom lock-free sample source for 1000 Hz mode (no internal ADC required). */
typedef bool (*mesh_highrate_sample_fn)(int16_t *out_sample, uint16_t *out_scale,
                                        uint8_t *out_port, void *context);

/** Callback invoked whenever Node send frequency or Stress Test mode changes. */
typedef void (*mesh_mode_change_cb_t)(uint16_t freq_hz, bool stress_test,
                                      void *context);

void MeshManager_RegisterDownstreamCallback(mesh_downstream_cb_t cb);

/**
 * @brief Broadcast a JSON sync_time frame from Root to all connected TCP Nodes.
 * @param json_str JSON string payload (without trailing newline).
 * @param len Length of the JSON string.
 * @return ESP_OK on success.
 */
esp_err_t MeshManager_BroadcastSyncTime(const char *json_str, size_t len);

/**
 * @brief Broadcast a JSON OTA command (ota_start) from Root to all connected TCP Nodes.
 * @param json_str JSON string payload.
 * @param len Length of the JSON string.
 * @return ESP_OK on success.
 */
esp_err_t MeshManager_BroadcastOtaCommand(const char *json_str, size_t len);

int mesh_manager_get_throughput(void);

/**
 * @brief Pause or resume sensor telemetry transmissions over Mesh TCP.
 *        Used during FOTA/LAN OTA to reserve 100% bandwidth and CPU for OTA transfer.
 */
void MeshManager_SetTelemetryPaused(bool paused);
bool MeshManager_IsTelemetryPaused(void);

/**
 * @brief Send a raw JSON frame from a Child Node to Root over Mesh TCP.
 * @param json_str JSON string payload.
 * @param len Length of the JSON string.
 * @return ESP_OK on success.
 */
esp_err_t MeshManager_SendFrameToRoot(const char *json_str, size_t len);
int MeshManager_BuildSensorV4Frame(uint8_t *buffer, size_t capacity,
                                   uint8_t port, SensorType_t sensor_type,
                                   uint8_t field_count, const float *values,
                                   uint16_t rate_hz, uint32_t sequence);

/** Broadcast an arbitrary JSON control command from Root to all connected Nodes. */
esp_err_t MeshManager_BroadcastCommand(const char *json_str, size_t len);

/** Handle local node_power_cmd / node_actuator_cmd JSON targeting this node (or "all"). */
bool MeshManager_HandleControlCommand(DataManager_t *data, const char *json_str, size_t len);

/** Stress-test synthetic waveform selection (OFF = real sensor mode). */
typedef enum {
  MESH_STRESS_WAVE_OFF = 0,
  MESH_STRESS_WAVE_TRIANGLE = 1,
  MESH_STRESS_WAVE_SINE = 2,
} mesh_stress_wave_t;

/** Unified Node send frequency control (0=stop, 1..10=direct, 11..10000=auto-batch). */
esp_err_t MeshManager_SetSendFreqHz(uint16_t freq_hz);
uint16_t MeshManager_GetSendFreqHz(void);
esp_err_t MeshManager_SetPortSendFreqHz(uint8_t port, uint16_t freq_hz);
uint16_t MeshManager_GetPortSendFreqHz(uint8_t port);
esp_err_t MeshManager_SetStressTestEnabled(bool enabled);
bool MeshManager_IsStressTestEnabled(void);
esp_err_t MeshManager_SetStressWave(mesh_stress_wave_t wave);
mesh_stress_wave_t MeshManager_GetStressWave(void);
bool MeshManager_IsBatchingActive(void);
uint16_t MeshManager_GetBatchSize(void);
esp_err_t MeshManager_SetBatchEncoding(mesh_highrate_encoding_t encoding);
mesh_highrate_encoding_t MeshManager_GetBatchEncoding(void);
void MeshManager_SetHighRateSampleSource(mesh_highrate_sample_fn fn, void *context);
void MeshManager_PushSensorSample(uint8_t port, float value, bool valid);
void MeshManager_PushSensorSampleTyped(uint8_t port, SensorType_t type, float value, bool valid);
void MeshManager_PushSensorSampleMulti(uint8_t port, SensorType_t type,
                                       uint8_t field_count, const float *values,
                                       bool valid);
void MeshManager_RegisterModeChangeCallback(mesh_mode_change_cb_t cb, void *context);

#define MESH_ROOT_STRESS_MAX_NODES 8

typedef struct {
  char mac[18];
  uint8_t mesh_level;
  uint16_t target_hz;
  uint16_t actual_hz;
  uint32_t rx_batches;
  uint32_t lost_batches;
  uint32_t last_seq;
  uint16_t ok_pct_x10; /* 0..1000 => 0.0% .. 100.0% */
} mesh_root_stress_node_t;

/** Root-side Stress Test telemetry stats (Node -> Root Wi-Fi Mesh hop). */
size_t MeshManager_GetRootStressCount(void);
bool MeshManager_GetRootStressNode(size_t active_index,
                                   mesh_root_stress_node_t *out);
void MeshManager_ResetRootStressStats(void);

#define MESH_PAIR_MAX_SCANNED_GWS 6

typedef struct {
  char ssid[33];
  uint8_t bssid[6];
  uint8_t channel;
  int8_t rssi;
  uint8_t mesh_id;
} mesh_scanned_gw_t;

/** 2-Way Mesh Pairing & Gateway Binding public APIs (for OLED Menu & diagnostics). */
bool MeshManager_IsNodeBound(void);
void MeshManager_GetBoundSsid(char *out_buf, size_t cap);
esp_err_t MeshManager_ScanGateways(mesh_scanned_gw_t *out_list,
                                   size_t max_count,
                                   size_t *out_count);
esp_err_t MeshManager_RequestJoinGateway(const mesh_scanned_gw_t *gw);
void MeshManager_UnbindAndReboot(uint32_t delay_ms);

/** Standalone Wi-Fi (STA / Direct AP) telemetry & command engine (no Mesh-Lite needed). */
typedef bool (*mesh_standalone_tx_bin_fn)(const uint8_t *data, size_t len, void *ctx);
typedef bool (*mesh_standalone_tx_text_fn)(const char *text, size_t len, void *ctx);
typedef bool (*mesh_standalone_link_fn)(void *ctx);

typedef struct {
  mesh_standalone_tx_bin_fn tx_bin;
  mesh_standalone_tx_text_fn tx_text;
  mesh_standalone_link_fn is_online;
  void *user_ctx;
  bool is_direct_ap;
  const char *ap_ssid;
} mesh_standalone_io_t;

esp_err_t MeshManager_StartStandalone(DataManager_t *data,
                                      const mesh_standalone_io_t *io);
esp_err_t MeshManager_StopStandalone(void);
bool MeshManager_IsStandaloneRunning(void);
void MeshManager_StandaloneNotifyLinkState(bool online);
void MeshManager_StandaloneHandleRx(const char *json_str, size_t len);
void MeshManager_StandaloneGetGwId(char *out, size_t out_sz);

#if CONFIG_MSMS_ENABLE_TESTS
void MeshManager_TestInjectStartFault(int fault_type);
#endif

#ifdef __cplusplus
}
#endif

#endif /* MESH_MANAGER_H */
