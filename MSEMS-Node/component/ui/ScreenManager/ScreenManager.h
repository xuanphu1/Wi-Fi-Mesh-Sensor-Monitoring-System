#ifndef __MENU_RENDER_H__
#define __MENU_RENDER_H__

#include "BitManager.h"
#include "DataManager.h"
#include "ErrorCodes.h"
#include "esp_log.h"
typedef void *ssd1306_handle_t;
#include "string.h"

#define TAG_SCREEN_MANAGER "SCREEN_MANAGER"

/**
 * @file ScreenManager.h
 * @brief SSD1306 menu rendering, dialogs, and sensor value display.
 */

/**
 * @brief Take ownership of the SSD1306 handle, create OLED mutex, show splash.
 *
 * @param _oled Pointer to global display handle (non-NULL after creation).
 *
 * @return MRS_OK or MRS_ERR_SCREENMANAGER_* .
 */
typedef enum {
  SCREEN_STATE_UNINITIALIZED = 0,
  SCREEN_STATE_INITIALIZING,
  SCREEN_STATE_READY,
  SCREEN_STATE_STOPPING
} screen_lifecycle_state_t;

screen_lifecycle_state_t ScreenManager_GetState(void);
system_err_t ScreenManager_Init(void);
system_err_t ScreenManager_Deinit(void);
bool ScreenManager_IsReady(void);
system_err_t ScreenManagerInit(ssd1306_handle_t *_oled);

/**
 * @brief Draw the current menu page (icons, title text, paginated items) with mutex protection.
 *
 * @param menu Current menu_list_t.
 * @param selected In/out highlighted item index.
 * @param objectInfo Wi‑Fi / battery / mesh state for header widgets.
 *
 * @return MRS_OK or display error code.
 */

void ScreenDashboard(DataManager_t *data);
void ScreenMeshTopology(DataManager_t *data);
void MenuRender_Task(void *pvParameters);

/**
 * @brief Reserved single-port sensor screen; current implementation is a no-op stub.
 *
 * @param port Logical port id (unused).
 * @param data Last SensorData_t sample (unused).
 *
 * @return MRS_OK
 */
system_err_t SensorRender(PortId_t port, SensorData_t *data);

/**
 * @brief Animated “Connecting to WiFi…” line while STA is disconnected.
 *
 * @param data App context with wifiInfo.
 *
 * @return MRS_OK while animating; error if OLED or state invalid.
 */
system_err_t ScreenWifiConnecting(DataManager_t *data);

/**
 * @brief Show a short user message (validation / errors) full-screen one line.
 *
 * @param message Enum index into MessageText[].
 *
 * @return MRS_OK or UI error.
 */
system_err_t ScreenShowMessage(Message_t message);

/**
 * @brief Draw several lines on the OLED (e.g. Information screen), 12 px per line.
 *
 * @param lines Array of UTF-8 / ASCII C strings.
 * @param n_lines Number of entries in lines.
 *
 * @return MRS_OK or display error.
 */
system_err_t ScreenShowInformation(const char **lines, size_t n_lines);

/**
 * @brief Cycle up to three sensor fields with large numeric font and units.
 *
 * @param field_names Driver description[] labels.
 * @param values data_fl[] values.
 * @param units Driver unit[] strings.
 * @param count Number of fields.
 *
 * @return MRS_OK or display error.
 */
system_err_t ScreenShowDataSensor(const char *const *field_names,
                                  const float *values,
                                  const char *const *units, size_t count);

/**
 * @brief Move to the next data field when displaying sensor data.
 */
void ScreenSensorNextField(void);

/**
 * @brief Reset the data field index.
 */
void ScreenSensorResetField(void);

/**
 * @brief Status line while mesh child attempts to reach root IP.
 *
 * @param data App context with meshInfo.
 *
 * @return MRS_OK while showing progress; error if OLED invalid.
 */

system_err_t ScreenMeshRoot(DataManager_t *data);

/** Root OLED Stress Monitor navigation helpers (UP/DOWN node switch, SEL reset). */
bool ScreenManager_IsRootStressActive(void);
void ScreenManager_RootStressPrev(void);
void ScreenManager_RootStressNext(void);
void ScreenManager_RootStressReset(void);

system_err_t ScreenShowMeshInformation(DataManager_t *data);

/**
 * @brief Render OTA progress screen with progress bar and status on SSD1306 OLED.
 */
system_err_t ScreenShowOtaProgress(const char *status, uint8_t percent,
                                   uint32_t bytes_read, uint32_t total_bytes,
                                   const char *version);

/**
 * @brief Render interactive Send Frequency (0..1000 Hz) editor screen on OLED.
 */
system_err_t ScreenShowFreqConfig(uint16_t freq_hz, uint16_t step_hz,
                                  bool stress_test);

/**
 * @brief Render SD Safe Eject / Unmount / Remount confirmation modal on SSD1306 OLED.
 * @param stage 0=Confirm Unmount, 1=Flushing/Busy, 2=Unmounted (Safe to Remove), 3=Status Info
 */
system_err_t ScreenShowSdEjectModal(uint8_t stage, const char *detail_line);

/**
 * @brief Suspend or resume background menu/dashboard rendering.
 *        Used during OTA to give full exclusive access to the display.
 */
void ScreenManager_SetSuspended(bool suspended);
bool ScreenManager_IsSuspended(void);
bool ScreenManager_Lock(TickType_t timeout_ticks);
void ScreenManager_Unlock(void);

#ifdef __cplusplus
}
#endif

#endif
