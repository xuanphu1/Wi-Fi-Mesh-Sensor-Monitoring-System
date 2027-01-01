#include "MeshManager.h"

#include "esp_log.h"
#include "esp_mesh_lite.h"
#include "freertos/queue.h"
#include "mesh_highrate.h"
#include "mesh_network.h"
#include "mesh_pairing.h"
#include "mesh_standalone.h"
#include "mesh_tcp_transport.h"
#include "mesh_telemetry.h"
#include "sdkconfig.h"
#include <string.h>

#ifndef CONFIG_MESH_ROOT_FALLBACK_IP
#define CONFIG_MESH_ROOT_FALLBACK_IP "192.168.5.1"
#endif

static const char *TAG = "MeshManager";

static portMUX_TYPE s_telemetry_spinlock = portMUX_INITIALIZER_UNLOCKED;
static mesh_telemetry_provider_fn s_telemetry_provider = NULL;
static void *s_telemetry_context = NULL;
static volatile int s_telemetry_active_callers = 0;

#if CONFIG_MSMS_ENABLE_TESTS
static int s_mesh_start_fault = 0;
void MeshManager_TestInjectStartFault(int fault_type) {
  s_mesh_start_fault = fault_type;
}
#endif

esp_err_t MeshManager_SetTelemetryProvider(mesh_telemetry_provider_fn provider, void *context) {
  if (provider == NULL) {
    taskENTER_CRITICAL(&s_telemetry_spinlock);
    s_telemetry_provider = NULL;
    s_telemetry_context = NULL;
    taskEXIT_CRITICAL(&s_telemetry_spinlock);

    int wait_cycles = 0;
    while (s_telemetry_active_callers > 0 && wait_cycles < 30) {
      vTaskDelay(pdMS_TO_TICKS(10));
      wait_cycles++;
    }
    if (s_telemetry_active_callers > 0) {
      ESP_LOGE(TAG, "Timeout unregistering telemetry provider; %d active caller(s)", s_telemetry_active_callers);
      return ESP_ERR_TIMEOUT;
    }
    return ESP_OK;
  }

  taskENTER_CRITICAL(&s_telemetry_spinlock);
  s_telemetry_provider = provider;
  s_telemetry_context = context;
  taskEXIT_CRITICAL(&s_telemetry_spinlock);
  return ESP_OK;
}

bool MeshManager_GetTelemetryEntries(mesh_telemetry_port_entry_t *out_entries,
                                     size_t max_entries,
                                     size_t *out_count) {
  taskENTER_CRITICAL(&s_telemetry_spinlock);
  mesh_telemetry_provider_fn provider = s_telemetry_provider;
  void *context = s_telemetry_context;
  if (provider != NULL) {
    s_telemetry_active_callers++;
  }
  taskEXIT_CRITICAL(&s_telemetry_spinlock);

  if (provider == NULL) {
    if (out_count != NULL) {
      *out_count = 0;
    }
    return false;
  }

  bool ok = provider(out_entries, max_entries, out_count, context);

  taskENTER_CRITICAL(&s_telemetry_spinlock);
  if (s_telemetry_active_callers > 0) {
    s_telemetry_active_callers--;
  }
  taskEXIT_CRITICAL(&s_telemetry_spinlock);
  return ok;
}

typedef struct {
  DataManager_t *data;
  QueueHandle_t gateway_queue;
  mesh_tcp_transport_t transport;
  bool started;
} mesh_manager_context_t;

static mesh_manager_context_t s_manager;

static void push_error(DataManager_t *data, system_err_t error) {
  if (data != NULL && error != MRS_OK) {
    ErrorCodes_PushError(data->error_code, DATA_MANAGER_ERROR_CAPACITY, error);
  }
}

esp_err_t MeshManager_StartMesh(DataManager_t *data, mesh_role_t initial_role) {
  if (data == NULL) {
    return ESP_ERR_INVALID_ARG;
  }
  if (s_manager.started) {
    ESP_LOGI(TAG, "Mesh already started");
    return ESP_OK;
  }

#if CONFIG_MSMS_ENABLE_TESTS
  if (s_mesh_start_fault == 1) {
    s_mesh_start_fault = 0;
    push_error(data, MRS_ERR_CORE_OUT_OF_MEMORY);
    return ESP_ERR_NO_MEM;
  }
#endif

  memset(&s_manager, 0, sizeof(s_manager));
  s_manager.data = data;
  data->meshIo.role = initial_role;
  data->meshIo.link_up = false;
  data->objectInfo.meshInfo.ipRoot = CONFIG_MESH_ROOT_FALLBACK_IP;

  /* Load/generate per-Root unique Mesh credentials & Node binding from NVS */
  (void)mesh_pairing_init(data);

  /* Gateway UART queue (16 * 908 B = 14.5 KB) is only needed on Root.
   * Lazy-allocating it on ROOT reclaims ~14.5 KB of heap on every Child Node. */
  if (initial_role == MESH_ROLE_ROOT) {
    s_manager.gateway_queue =
        xQueueCreate(MESH_GATEWAY_QUEUE_DEPTH, sizeof(mesh_gateway_frame_t));
    if (s_manager.gateway_queue == NULL) {
      push_error(data, MRS_ERR_CORE_OUT_OF_MEMORY);
      ESP_LOGE(TAG, "Create gateway queue failed");
      return ESP_ERR_NO_MEM;
    }
  } else {
    s_manager.gateway_queue = NULL;
  }

#if CONFIG_MSMS_ENABLE_TESTS
  if (s_mesh_start_fault == 2) {
    s_mesh_start_fault = 0;
    if (s_manager.gateway_queue != NULL) {
      vQueueDelete(s_manager.gateway_queue);
    }
    memset(&s_manager, 0, sizeof(s_manager));
    push_error(data, ESP_FAIL);
    return ESP_FAIL;
  }
#endif

  esp_err_t result = mesh_network_start(initial_role);
  if (result != ESP_OK) {
    push_error(data, result);
    ESP_LOGE(TAG, "Start Mesh-Lite network failed: %s",
             esp_err_to_name(result));
    if (s_manager.gateway_queue != NULL) {
      vQueueDelete(s_manager.gateway_queue);
    }
    memset(&s_manager, 0, sizeof(s_manager));
    return result;
  }

#if CONFIG_MSMS_ENABLE_TESTS
  if (s_mesh_start_fault == 3) {
    s_mesh_start_fault = 0;
    mesh_network_stop_runtime();
    if (s_manager.gateway_queue != NULL) {
      vQueueDelete(s_manager.gateway_queue);
    }
    memset(&s_manager, 0, sizeof(s_manager));
    push_error(data, ESP_FAIL);
    return ESP_FAIL;
  }
#endif

  result = mesh_tcp_transport_start(&s_manager.transport, data,
                                    s_manager.gateway_queue, initial_role);
  if (result != ESP_OK) {
    push_error(data, result);
    ESP_LOGE(TAG, "Start TCP transport failed: %s", esp_err_to_name(result));
    mesh_network_stop_runtime();
    if (s_manager.gateway_queue != NULL) {
      vQueueDelete(s_manager.gateway_queue);
    }
    memset(&s_manager, 0, sizeof(s_manager));
    return result;
  }

  s_manager.started = true;
  ESP_LOGI(TAG, "Mesh TCP started as %s",
           initial_role == MESH_ROLE_ROOT ? "root" : "node");
  return ESP_OK;
}

esp_err_t MeshManager_ResetState(void) {
  if (!s_manager.started) {
    return ESP_OK;
  }

  esp_err_t result = mesh_tcp_transport_stop(&s_manager.transport,
                                              pdMS_TO_TICKS(6000));
  if (result != ESP_OK) {
    ESP_LOGE(TAG, "TCP transport stop timed out; preserving its resources");
    return result;
  }

  mesh_network_stop_runtime();

  QueueHandle_t q = s_manager.gateway_queue;
  s_manager.gateway_queue = NULL;

  if (q != NULL) {
    vQueueDelete(q);
  }
  if (s_manager.data != NULL) {
    s_manager.data->meshIo.link_up = false;
  }
  s_manager.started = false;
  memset(&s_manager, 0, sizeof(s_manager));
  ESP_LOGI(TAG, "Mesh runtime stopped");
  return ESP_OK;
}

bool MeshManager_SwitchRole(mesh_role_t role) {
  if (!s_manager.started || s_manager.data == NULL) {
    ESP_LOGW(TAG, "Role switch ignored: mesh is not started");
    return false;
  }
  if (role != MESH_ROLE_ROOT && role != MESH_ROLE_NODE) {
    return false;
  }
  if (s_manager.data->meshIo.role == role) {
    return true;
  }

  if (role == MESH_ROLE_ROOT && s_manager.gateway_queue == NULL) {
    s_manager.gateway_queue =
        xQueueCreate(MESH_GATEWAY_QUEUE_DEPTH, sizeof(mesh_gateway_frame_t));
    if (s_manager.gateway_queue == NULL) {
      push_error(s_manager.data, MRS_ERR_CORE_OUT_OF_MEMORY);
      ESP_LOGE(TAG, "Create gateway queue failed on role switch to ROOT");
      return false;
    }
    mesh_tcp_transport_set_gateway_queue(&s_manager.transport,
                                         s_manager.gateway_queue);
  }

  esp_err_t result = mesh_network_set_role(role);
  if (result != ESP_OK) {
    push_error(s_manager.data, result);
    ESP_LOGE(TAG, "Set Mesh-Lite role failed: %s", esp_err_to_name(result));
    return false;
  }

  s_manager.data->meshIo.role = role;
  mesh_tcp_transport_set_role(&s_manager.transport, role);
  ESP_LOGI(TAG, "Requested role %s",
           role == MESH_ROLE_ROOT ? "root" : "node");
  return true;
}

bool MeshManager_IsStarted(void) { return s_manager.started; }

bool MeshManager_IsConnected(void) {
  return s_manager.started && esp_mesh_lite_get_level() > 0;
}

bool MeshManager_IsTcpConnected(void) {
  return s_manager.started &&
         s_manager.transport.active_role == MESH_ROLE_NODE &&
         s_manager.transport.node_socket >= 0;
}

bool MeshManager_IsRoot(void) {
  if (MeshManager_GetRole() == MESH_ROLE_ROOT) {
    return true;
  }
  if (s_manager.started && esp_mesh_lite_get_level() == 1) {
    return true;
  }
  return false;
}

mesh_role_t MeshManager_GetRole(void) {
  if (s_manager.data == NULL) {
    return MESH_ROLE_NODE;
  }
  return s_manager.data->meshIo.role;
}

uint8_t MeshManager_GetConnectedNodeCount(void) {
  if (!s_manager.started || MeshManager_GetRole() != MESH_ROLE_ROOT) {
    return 0;
  }
  return mesh_tcp_transport_client_count(&s_manager.transport);
}

void MeshManager_GetGatewayStats(mesh_gateway_stats_t *out_stats) {
  mesh_tcp_transport_get_stats(s_manager.started ? &s_manager.transport : NULL,
                               out_stats);
}

void MeshManager_GetGatewayQueueUsage(UBaseType_t *used, UBaseType_t *total) {
  UBaseType_t local_used = 0;
  UBaseType_t local_total = 0;
  if (s_manager.gateway_queue != NULL) {
    local_used = uxQueueMessagesWaiting(s_manager.gateway_queue);
    local_total = local_used + uxQueueSpacesAvailable(s_manager.gateway_queue);
  }
  if (used != NULL) {
    *used = local_used;
  }
  if (total != NULL) {
    *total = local_total;
  }
}

bool MeshManager_ReceiveGatewayFrame(mesh_gateway_frame_t *frame,
                                     TickType_t timeout) {
  if (frame == NULL || !s_manager.started || s_manager.gateway_queue == NULL ||
      MeshManager_GetRole() != MESH_ROLE_ROOT) {
    return false;
  }
  QueueHandle_t q = s_manager.gateway_queue;
  if (q == NULL || !s_manager.started) {
    return false;
  }
  return xQueueReceive(q, frame, timeout) == pdTRUE;
}

esp_err_t MeshManager_BroadcastSyncTime(const char *json_str, size_t len) {
  if (json_str == NULL || len == 0) {
    return ESP_ERR_INVALID_ARG;
  }
  if (!s_manager.started || MeshManager_GetRole() != MESH_ROLE_ROOT) {
    return ESP_ERR_INVALID_STATE;
  }
  return mesh_tcp_transport_broadcast(&s_manager.transport,
                                      (const uint8_t *)json_str, len);
}

esp_err_t MeshManager_BroadcastOtaCommand(const char *json_str, size_t len) {
  if (json_str == NULL || len == 0) {
    return ESP_ERR_INVALID_ARG;
  }
  if (!s_manager.started || MeshManager_GetRole() != MESH_ROLE_ROOT) {
    return ESP_ERR_INVALID_STATE;
  }
  return mesh_tcp_transport_broadcast(&s_manager.transport,
                                      (const uint8_t *)json_str, len);
}

void MeshManager_RegisterDownstreamCallback(mesh_downstream_cb_t cb) {
  mesh_tcp_transport_register_downstream_cb(cb);
}

static volatile bool s_telemetry_paused = false;

void MeshManager_SetTelemetryPaused(bool paused) {
  s_telemetry_paused = paused;
  ESP_LOGI(TAG, "Mesh telemetry paused state set to: %d", (int)paused);
}

bool MeshManager_IsTelemetryPaused(void) {
  return s_telemetry_paused;
}

esp_err_t MeshManager_SendFrameToRoot(const char *json_str, size_t len) {
  if (json_str == NULL || len == 0) {
    return ESP_ERR_INVALID_ARG;
  }
  if (!s_manager.started) {
    return ESP_ERR_INVALID_STATE;
  }
  return mesh_tcp_transport_send_node_frame(&s_manager.transport,
                                            (const uint8_t *)json_str, len);
}

int MeshManager_BuildSensorV4Frame(uint8_t *buffer, size_t capacity,
                                   uint8_t port, SensorType_t sensor_type,
                                   uint8_t field_count, const float *values,
                                   uint16_t rate_hz, uint32_t sequence) {
  return mesh_telemetry_build_sensor_v4_float(
      buffer, capacity, port, (uint8_t)sensor_type, field_count, values,
      rate_hz, sequence);
}

esp_err_t MeshManager_BroadcastCommand(const char *json_str, size_t len) {
  if (json_str == NULL || len == 0) {
    return ESP_ERR_INVALID_ARG;
  }
  if (!s_manager.started || MeshManager_GetRole() != MESH_ROLE_ROOT) {
    return ESP_ERR_INVALID_STATE;
  }
  return mesh_tcp_transport_broadcast(&s_manager.transport,
                                      (const uint8_t *)json_str, len);
}

bool MeshManager_HandleControlCommand(DataManager_t *data, const char *json_str,
                                      size_t len) {
  if (!s_manager.started) {
    return false;
  }
  return mesh_tcp_transport_handle_control_cmd(
      &s_manager.transport, data != NULL ? data : s_manager.data, json_str, len);
}

esp_err_t MeshManager_SetSendFreqHz(uint16_t freq_hz) {
  if (!s_manager.started && !mesh_standalone_is_running()) {
    return ESP_ERR_INVALID_STATE;
  }
  if (s_manager.started && freq_hz > 0 && MeshManager_GetRole() == MESH_ROLE_ROOT) {
    return ESP_ERR_NOT_SUPPORTED;
  }
  esp_err_t err = mesh_highrate_configure(freq_hz, mesh_highrate_is_stress_test(),
                                          mesh_highrate_get_encoding());
  if (err == ESP_OK) {
    if (s_manager.started) {
      mesh_tcp_transport_notify_freq_status(&s_manager.transport);
    } else if (mesh_standalone_is_running()) {
      mesh_standalone_notify_freq_status();
    }
  }
  return err;
}

uint16_t MeshManager_GetSendFreqHz(void) {
  return mesh_highrate_get_freq_hz();
}

esp_err_t MeshManager_SetPortSendFreqHz(uint8_t port, uint16_t freq_hz) {
  if (!s_manager.started && !mesh_standalone_is_running()) {
    return ESP_ERR_INVALID_STATE;
  }
  if (s_manager.started && freq_hz > 0 && MeshManager_GetRole() == MESH_ROLE_ROOT) {
    return ESP_ERR_NOT_SUPPORTED;
  }
  esp_err_t err = mesh_highrate_set_port_freq_hz(port, freq_hz);
  if (err == ESP_OK) {
    if (s_manager.started) {
      mesh_tcp_transport_notify_freq_status(&s_manager.transport);
    } else if (mesh_standalone_is_running()) {
      mesh_standalone_notify_freq_status();
    }
  }
  return err;
}

uint16_t MeshManager_GetPortSendFreqHz(uint8_t port) {
  return mesh_highrate_get_port_freq_hz(port);
}

esp_err_t MeshManager_SetStressTestEnabled(bool enabled) {
  if (!s_manager.started && !mesh_standalone_is_running()) {
    return ESP_ERR_INVALID_STATE;
  }
  if (s_manager.started && enabled && MeshManager_GetRole() == MESH_ROLE_ROOT) {
    return ESP_ERR_NOT_SUPPORTED;
  }
  esp_err_t err = mesh_highrate_configure(mesh_highrate_get_freq_hz(), enabled,
                                          mesh_highrate_get_encoding());
  if (err == ESP_OK) {
    if (s_manager.started) {
      mesh_tcp_transport_notify_freq_status(&s_manager.transport);
    } else if (mesh_standalone_is_running()) {
      mesh_standalone_notify_freq_status();
    }
  }
  return err;
}

bool MeshManager_IsStressTestEnabled(void) {
  return mesh_highrate_is_stress_test();
}

esp_err_t MeshManager_SetStressWave(mesh_stress_wave_t wave) {
  if (!s_manager.started && !mesh_standalone_is_running()) {
    return ESP_ERR_INVALID_STATE;
  }
  if (s_manager.started && wave != MESH_STRESS_WAVE_OFF &&
      MeshManager_GetRole() == MESH_ROLE_ROOT) {
    return ESP_ERR_NOT_SUPPORTED;
  }
  esp_err_t err = mesh_highrate_configure_wave(mesh_highrate_get_freq_hz(), wave,
                                               mesh_highrate_get_encoding());
  if (err == ESP_OK) {
    if (s_manager.started) {
      mesh_tcp_transport_notify_freq_status(&s_manager.transport);
    } else if (mesh_standalone_is_running()) {
      mesh_standalone_notify_freq_status();
    }
  }
  return err;
}

mesh_stress_wave_t MeshManager_GetStressWave(void) {
  return mesh_highrate_get_stress_wave();
}

bool MeshManager_IsBatchingActive(void) {
  return mesh_highrate_is_batching();
}

uint16_t MeshManager_GetBatchSize(void) {
  return mesh_highrate_get_batch_size();
}

esp_err_t MeshManager_SetBatchEncoding(mesh_highrate_encoding_t encoding) {
  if (!s_manager.started && !mesh_standalone_is_running()) {
    return ESP_ERR_INVALID_STATE;
  }
  return mesh_highrate_configure(mesh_highrate_get_freq_hz(),
                                 mesh_highrate_is_stress_test(), encoding);
}

mesh_highrate_encoding_t MeshManager_GetBatchEncoding(void) {
  return mesh_highrate_get_encoding();
}

void MeshManager_SetHighRateSampleSource(mesh_highrate_sample_fn fn,
                                         void *context) {
  mesh_highrate_set_sample_source(fn, context);
}

void MeshManager_PushSensorSample(uint8_t port, float value, bool valid) {
  mesh_highrate_update_cached_sensor(port, value, valid);
}

void MeshManager_PushSensorSampleTyped(uint8_t port, SensorType_t type, float value, bool valid) {
  mesh_highrate_update_cached_sensor_type(port, (uint8_t)type);
  mesh_highrate_update_cached_sensor(port, value, valid);
}

void MeshManager_PushSensorSampleMulti(uint8_t port, SensorType_t type,
                                       uint8_t field_count, const float *values,
                                       bool valid) {
  mesh_highrate_update_cached_sensor_multi(port, (uint8_t)type, field_count,
                                           values, valid);
}

void MeshManager_RegisterModeChangeCallback(mesh_mode_change_cb_t cb,
                                            void *context) {
  mesh_highrate_set_mode_change_cb(cb, context);
}

size_t MeshManager_GetRootStressCount(void) {
  return mesh_tcp_transport_get_root_stress_count();
}

bool MeshManager_GetRootStressNode(size_t active_index,
                                   mesh_root_stress_node_t *out) {
  return mesh_tcp_transport_get_root_stress_node(active_index, out);
}

void MeshManager_ResetRootStressStats(void) {
  mesh_tcp_transport_reset_root_stress();
}

bool MeshManager_IsNodeBound(void) {
  return mesh_pairing_is_node_bound();
}

void MeshManager_GetBoundSsid(char *out_buf, size_t cap) {
  mesh_pairing_get_bound_ssid(out_buf, cap);
}

esp_err_t MeshManager_ScanGateways(mesh_scanned_gw_t *out_list,
                                   size_t max_count,
                                   size_t *out_count) {
  return mesh_pairing_scan_gateways(out_list, max_count, out_count);
}

esp_err_t MeshManager_RequestJoinGateway(const mesh_scanned_gw_t *gw) {
  return mesh_pairing_request_join_gateway(gw);
}

void MeshManager_UnbindAndReboot(uint32_t delay_ms) {
  mesh_pairing_unbind_and_reboot(delay_ms);
}

esp_err_t MeshManager_StartStandalone(DataManager_t *data,
                                      const mesh_standalone_io_t *io) {
  return mesh_standalone_start(data, io);
}

esp_err_t MeshManager_StopStandalone(void) {
  return mesh_standalone_stop();
}

bool MeshManager_IsStandaloneRunning(void) {
  return mesh_standalone_is_running();
}

void MeshManager_StandaloneNotifyLinkState(bool online) {
  mesh_standalone_notify_link_state(online);
}

void MeshManager_StandaloneHandleRx(const char *json_str, size_t len) {
  mesh_standalone_handle_rx(json_str, len);
}

void MeshManager_StandaloneGetGwId(char *out, size_t out_sz) {
  mesh_standalone_get_gw_id(out, out_sz);
}

int mesh_manager_get_throughput(void) { return 167; }


