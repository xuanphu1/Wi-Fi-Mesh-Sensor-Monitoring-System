#include "InternetManager.h"

#include "MeshManager.h"
#include "WSHandle.h"
#include "WifiManager.h"
#include "esp_bridge_internal.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "nvs.h"
#include "nvs_flash.h"
#include <stdlib.h>

static const char *TAG = "InternetManager";

#define NET_CFG_NVS_NS "net_cfg"
#define NET_CFG_NVS_KEY_MODE "mode"

static internet_mode_t s_mode = INTERNET_MODE_NONE;
static bool s_transitioning = false;
static system_err_t s_last_error = MRS_OK;

static volatile bool s_wifi_config_stop_req = false;
static SemaphoreHandle_t s_wifi_config_exit_sem = NULL;

static volatile bool s_mesh_join_stop_req = false;
static SemaphoreHandle_t s_mesh_join_exit_sem = NULL;

static TaskHandle_t s_ws_sup_task = NULL;
static volatile bool s_ws_sup_stop_req = false;
static SemaphoreHandle_t s_ws_sup_exit_sem = NULL;

typedef enum {
  WIFI_REQ_STA = 0,
  WIFI_REQ_DIRECT_AP = 1,
  WIFI_REQ_SETUP_PORTAL = 2,
} wifi_req_kind_t;

typedef struct {
  DataManager_t *data;
  wifi_req_kind_t kind;
} internet_wifi_req_arg_t;

typedef struct {
  DataManager_t *data;
  mesh_role_t role;
} internet_mesh_role_arg_t;

static void InternetManager_PushError(DataManager_t *data, system_err_t err) {
  if (data != NULL && err != MRS_OK) {
    ErrorCodes_PushError(data->error_code, DATA_MANAGER_ERROR_CAPACITY, err);
  }
  s_last_error = err;
}

/* ---------------- NVS Mode Persistence ---------------- */

internet_mode_t InternetManager_LoadSavedMode(void) {
  nvs_handle_t h;
  if (nvs_open(NET_CFG_NVS_NS, NVS_READONLY, &h) != ESP_OK) {
    return INTERNET_MODE_MESH;
  }
  uint8_t val = (uint8_t)INTERNET_MODE_MESH;
  esp_err_t err = nvs_get_u8(h, NET_CFG_NVS_KEY_MODE, &val);
  nvs_close(h);
  if (err != ESP_OK) {
    return INTERNET_MODE_MESH;
  }
  if (val == (uint8_t)INTERNET_MODE_WIFI_STA ||
      val == (uint8_t)INTERNET_MODE_WIFI_DIRECT_AP ||
      val == (uint8_t)INTERNET_MODE_MESH) {
    ESP_LOGI(TAG, "Loaded saved boot network mode from NVS: %s",
             InternetManager_ModeName((internet_mode_t)val));
    return (internet_mode_t)val;
  }
  return INTERNET_MODE_MESH;
}

esp_err_t InternetManager_SaveMode(internet_mode_t mode) {
  if (mode != INTERNET_MODE_WIFI_STA &&
      mode != INTERNET_MODE_WIFI_DIRECT_AP &&
      mode != INTERNET_MODE_MESH) {
    return ESP_ERR_INVALID_ARG;
  }
  nvs_handle_t h;
  esp_err_t err = nvs_open(NET_CFG_NVS_NS, NVS_READWRITE, &h);
  if (err != ESP_OK) {
    return err;
  }
  err = nvs_set_u8(h, NET_CFG_NVS_KEY_MODE, (uint8_t)mode);
  if (err == ESP_OK) {
    err = nvs_commit(h);
  }
  nvs_close(h);
  if (err == ESP_OK) {
    ESP_LOGI(TAG, "Saved network mode to NVS: %s",
             InternetManager_ModeName(mode));
  }
  return err;
}

/* ---------------- Standalone Transport Callbacks ---------------- */

static void standalone_local_ws_state_cb(bool connected) {
  MeshManager_StandaloneNotifyLinkState(connected);
}

static void standalone_local_ws_rx_cb(const char *data, size_t len) {
  MeshManager_StandaloneHandleRx(data, len);
}

static void standalone_sta_ws_event_cb(const ws_handle_event_data_t *event,
                                       void *user_ctx) {
  (void)user_ctx;
  if (event == NULL) {
    return;
  }
  if (event->event == WS_HANDLE_EVENT_CONNECTED) {
    MeshManager_StandaloneNotifyLinkState(true);
  } else if (event->event == WS_HANDLE_EVENT_DISCONNECTED ||
             event->event == WS_HANDLE_EVENT_ERROR) {
    MeshManager_StandaloneNotifyLinkState(wifi_manager_local_ws_is_connected());
  }
}

static void standalone_sta_ws_rx_cb(const uint8_t *data, size_t len,
                                    bool is_binary, void *user_ctx) {
  (void)user_ctx;
  if (!is_binary && data != NULL && len > 0) {
    MeshManager_StandaloneHandleRx((const char *)data, len);
  }
}

static bool sta_tx_bin_cb(const uint8_t *data, size_t len, void *ctx) {
  (void)ctx;
  if (WSHandle_IsConnected()) {
    return WSHandle_SendBinary(data, len, pdMS_TO_TICKS(1500)) == ESP_OK;
  }
  if (wifi_manager_local_ws_is_connected()) {
    return wifi_manager_local_ws_send_bin(data, len) >= 0;
  }
  return false;
}

static bool sta_tx_text_cb(const char *text, size_t len, void *ctx) {
  (void)ctx;
  if (WSHandle_IsConnected()) {
    return WSHandle_SendText(text, pdMS_TO_TICKS(1500)) == ESP_OK;
  }
  if (wifi_manager_local_ws_is_connected()) {
    return wifi_manager_local_ws_send_text(text, len) >= 0;
  }
  return false;
}

static bool sta_is_online_cb(void *ctx) {
  (void)ctx;
  return WSHandle_IsConnected() || wifi_manager_local_ws_is_connected();
}

static bool direct_ap_tx_bin_cb(const uint8_t *data, size_t len, void *ctx) {
  (void)ctx;
  return wifi_manager_local_ws_send_bin(data, len) >= 0;
}

static bool direct_ap_tx_text_cb(const char *text, size_t len, void *ctx) {
  (void)ctx;
  return wifi_manager_local_ws_send_text(text, len) >= 0;
}

static bool direct_ap_is_online_cb(void *ctx) {
  (void)ctx;
  return wifi_manager_local_ws_is_connected();
}

/* ---------------- STA WebSocket Supervisor Task ---------------- */

static void ws_sta_supervisor_task(void *param) {
  DataManager_t *data = (DataManager_t *)param;
  TickType_t last_start_try = 0;

  while (!s_ws_sup_stop_req) {
    bool wifi_up = is_wifi_connected();
    if (data != NULL) {
      data->objectInfo.wifiInfo.wifiStatus = wifi_up ? CONNECTED : DISCONNECTED;
    }

    if (WSHandle_TakeRestartRequest()) {
      ESP_LOGI(TAG, "Restarting WSHandle client to apply new URL/target");
      (void)WSHandle_Stop();
      last_start_try = 0;
    }

    if (wifi_up) {
      if (!WSHandle_IsStarted()) {
        TickType_t now = xTaskGetTickCount();
        if (last_start_try == 0 ||
            (now - last_start_try) >= pdMS_TO_TICKS(3000)) {
          last_start_try = now;
          esp_err_t err = WSHandle_Start();
          if (err != ESP_OK) {
            ESP_LOGW(TAG, "WSHandle_Start deferred (%s) — retrying in 3s",
                     esp_err_to_name(err));
          }
        }
      }
    } else {
      if (WSHandle_IsStarted()) {
        (void)WSHandle_Stop();
        last_start_try = 0;
      }
    }

    for (int i = 0; i < 5 && !s_ws_sup_stop_req; i++) {
      vTaskDelay(pdMS_TO_TICKS(100));
    }
  }

  (void)WSHandle_Stop();
  s_ws_sup_task = NULL;
  if (s_ws_sup_exit_sem != NULL) {
    xSemaphoreGive(s_ws_sup_exit_sem);
  }
  vTaskDelete(NULL);
}

static system_err_t start_ws_supervisor(DataManager_t *data) {
  if (s_ws_sup_task != NULL) {
    return MRS_OK;
  }
  if (s_ws_sup_exit_sem == NULL) {
    s_ws_sup_exit_sem = xSemaphoreCreateBinary();
    if (s_ws_sup_exit_sem == NULL) {
      return MRS_ERR_CORE_OUT_OF_MEMORY;
    }
  } else {
    (void)xSemaphoreTake(s_ws_sup_exit_sem, 0);
  }
  s_ws_sup_stop_req = false;
  if (xTaskCreatePinnedToCore(ws_sta_supervisor_task, "ws_sta_sup", 4096, data,
                              4, &s_ws_sup_task, 0) != pdPASS) {
    return MRS_ERR_FUNCTIONMANAGER_TASK_FAILED;
  }
  return MRS_OK;
}

static void stop_ws_supervisor(void) {
  if (s_ws_sup_task == NULL) {
    return;
  }
  s_ws_sup_stop_req = true;
  if (s_ws_sup_exit_sem != NULL) {
    (void)xSemaphoreTake(s_ws_sup_exit_sem, pdMS_TO_TICKS(3000));
  }
  s_ws_sup_task = NULL;
  s_ws_sup_stop_req = false;
}

/* ---------------- Async Request Tasks ---------------- */

static system_err_t InternetManager_StartSetupPortal(DataManager_t *data);

static void wifi_request_task(void *parameter) {
  internet_wifi_req_arg_t *arg = (internet_wifi_req_arg_t *)parameter;
  DataManager_t *data = arg->data;
  wifi_req_kind_t kind = arg->kind;
  free(arg);

  system_err_t result = MRS_OK;
  if (kind == WIFI_REQ_DIRECT_AP) {
    result = InternetManager_SwitchMode(data, INTERNET_MODE_WIFI_DIRECT_AP);
    if (result == MRS_OK) {
      (void)InternetManager_SaveMode(INTERNET_MODE_WIFI_DIRECT_AP);
    }
  } else if (kind == WIFI_REQ_SETUP_PORTAL) {
    result = InternetManager_StartSetupPortal(data);
    if (result == MRS_OK) {
      (void)InternetManager_SaveMode(INTERNET_MODE_WIFI_STA);
    }
  } else {
    result = InternetManager_SwitchMode(data, INTERNET_MODE_WIFI_STA);
    if (result == MRS_OK) {
      (void)InternetManager_SaveMode(INTERNET_MODE_WIFI_STA);
    }
  }

  if (result != MRS_OK) {
    InternetManager_PushError(data, result);
    ESP_LOGE(TAG, "Wi-Fi mode switch failed: %s", system_err_to_name(result));
  }

  if (data != NULL) {
    data->TaskHandle_Array[TASK_WIFI_CONFIG] = NULL;
  }
  SemaphoreHandle_t sem = s_wifi_config_exit_sem;
  if (sem != NULL) {
    xSemaphoreGive(sem);
  }
  vTaskDelete(NULL);
}

static void mesh_role_task(void *parameter) {
  internet_mesh_role_arg_t *arg = (internet_mesh_role_arg_t *)parameter;
  DataManager_t *data = arg->data;
  mesh_role_t role = arg->role;
  free(arg);

  system_err_t result = InternetManager_SwitchMode(data, INTERNET_MODE_MESH);
  if (result == MRS_OK) {
    (void)InternetManager_SaveMode(INTERNET_MODE_MESH);
    if (!MeshManager_SwitchRole(role)) {
      result = MRS_ERR_MESHMANAGER_INIT_FAILED;
    }
  }
  if (result != MRS_OK) {
    InternetManager_PushError(data, result);
    ESP_LOGE(TAG, "Mesh role request failed: %s", system_err_to_name(result));
  }

  if (data != NULL) {
    data->TaskHandle_Array[TASK_WIFI_MESH_JOIN] = NULL;
  }
  SemaphoreHandle_t sem = s_mesh_join_exit_sem;
  if (sem != NULL) {
    xSemaphoreGive(sem);
  }
  vTaskDelete(NULL);
}

system_err_t InternetManager_StopTask(DataManager_t *data, int task_id,
                                      TickType_t timeout_ticks) {
  if (data == NULL || task_id < 0 || task_id >= TASK_NONE) {
    return MRS_ERR_CORE_INVALID_PARAM;
  }

  TaskHandle_t handle = data->TaskHandle_Array[task_id];
  if (handle == NULL) {
    return MRS_OK;
  }
  if (xTaskGetCurrentTaskHandle() == handle) {
    return MRS_OK;
  }

  if (task_id == TASK_WIFI_CONFIG) {
    s_wifi_config_stop_req = true;
    if (s_wifi_config_exit_sem != NULL) {
      if (xSemaphoreTake(s_wifi_config_exit_sem, timeout_ticks) != pdTRUE) {
        ESP_LOGE(TAG, "Timeout waiting for TASK_WIFI_CONFIG to exit");
        return MRS_ERR_CORE_TIMEOUT;
      }
    }
    data->TaskHandle_Array[task_id] = NULL;
    s_wifi_config_stop_req = false;
  } else if (task_id == TASK_WIFI_MESH_JOIN) {
    s_mesh_join_stop_req = true;
    if (s_mesh_join_exit_sem != NULL) {
      if (xSemaphoreTake(s_mesh_join_exit_sem, timeout_ticks) != pdTRUE) {
        ESP_LOGE(TAG, "Timeout waiting for TASK_WIFI_MESH_JOIN to exit");
        return MRS_ERR_CORE_TIMEOUT;
      }
    }
    data->TaskHandle_Array[task_id] = NULL;
    s_mesh_join_stop_req = false;
  }

  return MRS_OK;
}

static void InternetManager_LogIgnoredEspError(const char *op, esp_err_t err) {
  if (err != ESP_OK && err != ESP_ERR_WIFI_NOT_INIT) {
    ESP_LOGW(TAG, "%s failed: %s", op, esp_err_to_name(err));
  }
}

const char *InternetManager_ModeName(internet_mode_t mode) {
  switch (mode) {
  case INTERNET_MODE_NONE:
    return "none";
  case INTERNET_MODE_WIFI_STA:
    return "wifi_sta";
  case INTERNET_MODE_WIFI_DIRECT_AP:
    return "direct_ap";
  case INTERNET_MODE_MESH:
    return "mesh";
  default:
    return "unknown";
  }
}

internet_mode_t InternetManager_GetMode(void) { return s_mode; }

bool InternetManager_IsTransitioning(void) { return s_transitioning; }

static system_err_t InternetManager_CleanCore(DataManager_t *data,
                                              bool destroy_default_netifs) {
  ESP_LOGI(TAG, "Cleaning network stack, destroy_default_netifs=%d",
           destroy_default_netifs);

  s_mode = INTERNET_MODE_NONE;

  system_err_t stop_err =
      InternetManager_StopTask(data, TASK_WIFI_CONFIG, pdMS_TO_TICKS(3000));
  if (stop_err != MRS_OK) {
    return stop_err;
  }

  stop_err =
      InternetManager_StopTask(data, TASK_WIFI_MESH_JOIN, pdMS_TO_TICKS(3000));
  if (stop_err != MRS_OK) {
    return stop_err;
  }

  stop_ws_supervisor();
  (void)MeshManager_StopStandalone();
  (void)WSHandle_Stop();
  wifi_manager_register_local_ws_callbacks(NULL, NULL);

  if (!wifi_manager_stop_tasks()) {
    ESP_LOGE(TAG, "wifi_manager_stop_tasks timed out");
    return MRS_ERR_CORE_TIMEOUT;
  }

  esp_err_t mesh_err = MeshManager_ResetState();
  if (mesh_err != ESP_OK) {
    ESP_LOGE(TAG, "MeshManager_ResetState failed: %s",
             esp_err_to_name(mesh_err));
    s_last_error = (system_err_t)mesh_err;
    return (system_err_t)mesh_err;
  }

  InternetManager_LogIgnoredEspError("esp_wifi_stop", esp_wifi_stop());
  InternetManager_LogIgnoredEspError("esp_wifi_disconnect",
                                     esp_wifi_disconnect());

  if (data != NULL) {
    data->objectInfo.wifiInfo.wifiStatus = DISCONNECTED;
    data->objectInfo.meshInfo.meshStatus = DISCONNECTED;
  }

  if (destroy_default_netifs) {
    esp_netif_t *sta_netif = esp_netif_get_handle_from_ifkey("WIFI_STA_DEF");
    if (sta_netif != NULL) {
      esp_bridge_netif_list_remove(sta_netif);
      esp_netif_destroy_default_wifi(sta_netif);
      ESP_LOGI(TAG, "Destroyed STA default netif");
    }

    esp_netif_t *ap_netif = esp_netif_get_handle_from_ifkey("WIFI_AP_DEF");
    if (ap_netif != NULL) {
      esp_bridge_netif_list_remove(ap_netif);
      esp_netif_destroy_default_wifi(ap_netif);
      ESP_LOGI(TAG, "Destroyed AP default netif");
    }
  }

  s_last_error = MRS_OK;
  ESP_LOGI(TAG, "Network stack is clean");
  return MRS_OK;
}

system_err_t InternetManager_Clean(DataManager_t *data,
                                   bool destroy_default_netifs) {
  if (s_transitioning) {
    ESP_LOGW(TAG, "Clean requested while transition is running");
    return MRS_ERR_CORE_INVALID_STATE;
  }

  s_transitioning = true;
  system_err_t ret = InternetManager_CleanCore(data, destroy_default_netifs);
  s_transitioning = false;
  return ret;
}

static system_err_t InternetManager_StartWifiStaCore(DataManager_t *data,
                                                     bool force_portal) {
  system_err_t ret = InternetManager_CleanCore(data, true);
  if (ret != MRS_OK) {
    return ret;
  }

  wifi_manager_register_local_ws_callbacks(standalone_local_ws_state_cb,
                                           standalone_local_ws_rx_cb);

  ws_handle_config_t ws_cfg = {
      .uri = NULL, /* Load NVS target / systemmsems.local default */
      .network_timeout_ms = 10000,
      .reconnect_timeout_ms = 5000,
      .ping_interval_sec = 10,
      .auto_start = false,
      .event_cb = standalone_sta_ws_event_cb,
      .rx_cb = standalone_sta_ws_rx_cb,
      .user_ctx = data,
  };
  (void)WSHandle_Init(&ws_cfg);

  if (force_portal) {
    wifi_init_setup_portal();
  } else {
    wifi_init_sta();
  }

  mesh_standalone_io_t io = {
      .tx_bin = sta_tx_bin_cb,
      .tx_text = sta_tx_text_cb,
      .is_online = sta_is_online_cb,
      .user_ctx = data,
      .is_direct_ap = false,
      .ap_ssid = wifi_manager_get_ap_ssid(),
  };
  esp_err_t st_err = MeshManager_StartStandalone(data, &io);
  if (st_err != ESP_OK) {
    ESP_LOGE(TAG, "MeshManager_StartStandalone (STA) failed: %s",
             esp_err_to_name(st_err));
    s_last_error = (system_err_t)st_err;
    return (system_err_t)st_err;
  }

  ret = start_ws_supervisor(data);
  if (ret != MRS_OK) {
    (void)MeshManager_StopStandalone();
    return ret;
  }

  s_mode = INTERNET_MODE_WIFI_STA;
  s_last_error = MRS_OK;
  ESP_LOGI(TAG, "Standalone Wi-Fi STA mode active (WS target: %s)",
           get_ws_url());
  return MRS_OK;
}

static system_err_t InternetManager_StartSetupPortal(DataManager_t *data) {
  if (s_transitioning) {
    return MRS_ERR_CORE_INVALID_STATE;
  }
  s_transitioning = true;
  system_err_t ret = InternetManager_StartWifiStaCore(data, true);
  if (ret != MRS_OK) {
    InternetManager_PushError(data, ret);
  }
  s_transitioning = false;
  return ret;
}

static system_err_t InternetManager_StartWifiDirectAp(DataManager_t *data) {
  system_err_t ret = InternetManager_CleanCore(data, true);
  if (ret != MRS_OK) {
    return ret;
  }

  wifi_manager_register_local_ws_callbacks(standalone_local_ws_state_cb,
                                           standalone_local_ws_rx_cb);
  wifi_init_direct_ap();

  mesh_standalone_io_t io = {
      .tx_bin = direct_ap_tx_bin_cb,
      .tx_text = direct_ap_tx_text_cb,
      .is_online = direct_ap_is_online_cb,
      .user_ctx = data,
      .is_direct_ap = true,
      .ap_ssid = wifi_manager_get_ap_ssid(),
  };
  esp_err_t st_err = MeshManager_StartStandalone(data, &io);
  if (st_err != ESP_OK) {
    ESP_LOGE(TAG, "MeshManager_StartStandalone (Direct AP) failed: %s",
             esp_err_to_name(st_err));
    s_last_error = (system_err_t)st_err;
    return (system_err_t)st_err;
  }

  s_mode = INTERNET_MODE_WIFI_DIRECT_AP;
  s_last_error = MRS_OK;
  ESP_LOGI(TAG, "Standalone Direct AP mode active (SSID=%s, ws://%s/ws)",
           wifi_manager_get_ap_ssid(), wifi_manager_get_ap_ip());
  return MRS_OK;
}

static system_err_t InternetManager_StartMesh(DataManager_t *data) {
  if (data == NULL) {
    return MRS_ERR_CORE_INVALID_PARAM;
  }

  if (MeshManager_IsStarted() && s_mode == INTERNET_MODE_MESH) {
    ESP_LOGI(TAG, "Mesh already running");
    s_last_error = MRS_OK;
    return MRS_OK;
  }

  system_err_t ret = InternetManager_CleanCore(data, true);
  if (ret != MRS_OK) {
    return ret;
  }

  esp_err_t mesh_err = MeshManager_StartMesh(data, MESH_ROLE_NODE);
  if (mesh_err != ESP_OK) {
    ESP_LOGE(TAG, "MeshManager_StartMesh failed: %s",
             esp_err_to_name(mesh_err));
    s_mode = INTERNET_MODE_NONE;
    s_last_error = (system_err_t)mesh_err;
    return (system_err_t)mesh_err;
  }

  s_mode = INTERNET_MODE_MESH;
  s_last_error = MRS_OK;
  return MRS_OK;
}

system_err_t InternetManager_Init(DataManager_t *data, internet_mode_t mode) {
  return InternetManager_SwitchMode(data, mode);
}

system_err_t InternetManager_SwitchMode(DataManager_t *data,
                                        internet_mode_t mode) {
  if (s_transitioning) {
    ESP_LOGW(TAG, "Switch requested while transition is running");
    return MRS_ERR_CORE_INVALID_STATE;
  }

  ESP_LOGI(TAG, "Switch mode: %s -> %s", InternetManager_ModeName(s_mode),
           InternetManager_ModeName(mode));
  s_transitioning = true;

  system_err_t ret = MRS_OK;
  switch (mode) {
  case INTERNET_MODE_NONE:
    ret = InternetManager_CleanCore(data, true);
    break;
  case INTERNET_MODE_WIFI_STA:
    ret = InternetManager_StartWifiStaCore(data, false);
    break;
  case INTERNET_MODE_WIFI_DIRECT_AP:
    ret = InternetManager_StartWifiDirectAp(data);
    break;
  case INTERNET_MODE_MESH:
    ret = InternetManager_StartMesh(data);
    break;
  default:
    ret = MRS_ERR_CORE_INVALID_PARAM;
    break;
  }

  if (ret != MRS_OK) {
    InternetManager_PushError(data, ret);
  }
  s_transitioning = false;
  return ret;
}

static system_err_t enqueue_wifi_request(DataManager_t *data,
                                         wifi_req_kind_t kind) {
  if (data == NULL) {
    return MRS_ERR_CORE_INVALID_PARAM;
  }
  if (data->TaskHandle_Array[TASK_WIFI_CONFIG] != NULL) {
    return MRS_ERR_CORE_INVALID_STATE;
  }
  internet_wifi_req_arg_t *arg = malloc(sizeof(*arg));
  if (arg == NULL) {
    return MRS_ERR_CORE_OUT_OF_MEMORY;
  }
  arg->data = data;
  arg->kind = kind;

  if (s_wifi_config_exit_sem == NULL) {
    s_wifi_config_exit_sem = xSemaphoreCreateBinary();
    if (s_wifi_config_exit_sem == NULL) {
      free(arg);
      return MRS_ERR_CORE_OUT_OF_MEMORY;
    }
  } else {
    (void)xSemaphoreTake(s_wifi_config_exit_sem, 0);
  }

  s_wifi_config_stop_req = false;
  if (xTaskCreatePinnedToCore(wifi_request_task, "wifi_req", 4096, arg, 5,
                              &data->TaskHandle_Array[TASK_WIFI_CONFIG],
                              0) != pdPASS) {
    free(arg);
    return MRS_ERR_FUNCTIONMANAGER_TASK_FAILED;
  }
  return MRS_OK;
}

system_err_t InternetManager_RequestWifiConfiguration(DataManager_t *data) {
  return enqueue_wifi_request(data, WIFI_REQ_STA);
}

system_err_t InternetManager_RequestWifiSta(DataManager_t *data) {
  return enqueue_wifi_request(data, WIFI_REQ_STA);
}

system_err_t InternetManager_RequestWifiDirectAp(DataManager_t *data) {
  return enqueue_wifi_request(data, WIFI_REQ_DIRECT_AP);
}

system_err_t InternetManager_RequestWifiSetupPortal(DataManager_t *data) {
  return enqueue_wifi_request(data, WIFI_REQ_SETUP_PORTAL);
}

system_err_t InternetManager_RequestMeshRole(DataManager_t *data,
                                             mesh_role_t role) {
  if (data == NULL) {
    return MRS_ERR_CORE_INVALID_PARAM;
  }
  if (role != MESH_ROLE_ROOT && role != MESH_ROLE_NODE) {
    return MRS_ERR_CORE_INVALID_PARAM;
  }
  if (data->TaskHandle_Array[TASK_WIFI_MESH_JOIN] != NULL) {
    return MRS_ERR_CORE_INVALID_STATE;
  }

  internet_mesh_role_arg_t *argument = malloc(sizeof(*argument));
  if (argument == NULL) {
    return MRS_ERR_CORE_OUT_OF_MEMORY;
  }
  argument->data = data;
  argument->role = role;

  if (s_mesh_join_exit_sem == NULL) {
    s_mesh_join_exit_sem = xSemaphoreCreateBinary();
    if (s_mesh_join_exit_sem == NULL) {
      free(argument);
      return MRS_ERR_CORE_OUT_OF_MEMORY;
    }
  } else {
    (void)xSemaphoreTake(s_mesh_join_exit_sem, 0);
  }

  s_mesh_join_stop_req = false;
  if (xTaskCreatePinnedToCore(mesh_role_task, "mesh_role", 4096, argument, 5,
                              &data->TaskHandle_Array[TASK_WIFI_MESH_JOIN],
                              0) != pdPASS) {
    free(argument);
    return MRS_ERR_FUNCTIONMANAGER_TASK_FAILED;
  }
  return MRS_OK;
}

bool InternetManager_IsDataLinkOnline(void) {
  if (s_mode == INTERNET_MODE_MESH) {
    return MeshManager_IsTcpConnected();
  }
  if (s_mode == INTERNET_MODE_WIFI_STA) {
    return WSHandle_IsConnected() || wifi_manager_local_ws_is_connected();
  }
  if (s_mode == INTERNET_MODE_WIFI_DIRECT_AP) {
    return wifi_manager_local_ws_is_connected();
  }
  return false;
}

bool InternetManager_SendReplayFrame(const uint8_t *frame, size_t len) {
  if (frame == NULL || len == 0) {
    return false;
  }
  if (s_mode == INTERNET_MODE_MESH) {
    if (!MeshManager_IsTcpConnected()) {
      return false;
    }
    return MeshManager_SendFrameToRoot((const char *)frame, len) == ESP_OK;
  }
  if (s_mode == INTERNET_MODE_WIFI_STA) {
    return sta_tx_bin_cb(frame, len, NULL);
  }
  if (s_mode == INTERNET_MODE_WIFI_DIRECT_AP) {
    return direct_ap_tx_bin_cb(frame, len, NULL);
  }
  return false;
}

system_err_t InternetManager_GetStatus(DataManager_t *data,
                                       InternetManagerStatus_t *out) {
  if (out == NULL) {
    return MRS_ERR_CORE_INVALID_PARAM;
  }

  out->mode = s_mode;
  out->transitioning = s_transitioning;
  out->mesh_started = MeshManager_IsStarted();
  out->mesh_connected = MeshManager_IsConnected();
  out->ws_connected = InternetManager_IsDataLinkOnline();
  out->ap_active = wifi_manager_is_ap_active();
  out->last_error = s_last_error;
  out->wifi_status = DISCONNECTED;
  out->mesh_status = DISCONNECTED;

  if (data != NULL) {
    out->wifi_status = data->objectInfo.wifiInfo.wifiStatus;
    out->mesh_status = data->objectInfo.meshInfo.meshStatus;
  }

  return MRS_OK;
}
