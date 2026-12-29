#ifndef INTERNET_MANAGER_H
#define INTERNET_MANAGER_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "DataManager.h"
#include "ErrorCodes.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
  INTERNET_MODE_NONE = 0,
  INTERNET_MODE_WIFI_STA = 1,
  INTERNET_MODE_WIFI_DIRECT_AP = 2,
  INTERNET_MODE_MESH = 3,
} internet_mode_t;

/* Backward-compatible alias */
#define INTERNET_MODE_WIFI INTERNET_MODE_WIFI_STA

typedef struct {
  internet_mode_t mode;
  bool transitioning;
  bool mesh_started;
  bool mesh_connected;
  bool ws_connected;
  bool ap_active;
  status wifi_status;
  status mesh_status;
  system_err_t last_error;
} InternetManagerStatus_t;

system_err_t InternetManager_Init(DataManager_t *data, internet_mode_t mode);
system_err_t InternetManager_SwitchMode(DataManager_t *data, internet_mode_t mode);
system_err_t InternetManager_Clean(DataManager_t *data, bool destroy_default_netifs);
system_err_t InternetManager_GetStatus(DataManager_t *data, InternetManagerStatus_t *out);
system_err_t InternetManager_StopTask(DataManager_t *data, int task_id, TickType_t timeout_ticks);

/* NVS persistence for last chosen network mode across reboots */
internet_mode_t InternetManager_LoadSavedMode(void);
esp_err_t InternetManager_SaveMode(internet_mode_t mode);

/* Async mode switch requests (safe to invoke from OLED UI callbacks) */
system_err_t InternetManager_RequestWifiConfiguration(DataManager_t *data);
system_err_t InternetManager_RequestWifiSta(DataManager_t *data);
system_err_t InternetManager_RequestWifiDirectAp(DataManager_t *data);
system_err_t InternetManager_RequestWifiSetupPortal(DataManager_t *data);
system_err_t InternetManager_RequestMeshRole(DataManager_t *data, mesh_role_t role);

/* Unified data-link probe & replay sender across Mesh / Wi-Fi STA / Direct AP */
bool InternetManager_IsDataLinkOnline(void);
bool InternetManager_SendReplayFrame(const uint8_t *frame, size_t len);

internet_mode_t InternetManager_GetMode(void);
bool InternetManager_IsTransitioning(void);
const char *InternetManager_ModeName(internet_mode_t mode);

#ifdef __cplusplus
}
#endif

#endif /* INTERNET_MANAGER_H */
