#ifndef TIME_MANAGER_H
#define TIME_MANAGER_H

#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>
#include <time.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief Runtime state of DS3231 1-PPS (INT/SQW) hardware auto-detection & discipline.
 */
typedef enum {
    TIME_PPS_STATE_DISABLED = 0,    /*!< No DS3231 detected or PIN_RTC_PPS < 0 */
    TIME_PPS_STATE_DETECTING = 1,   /*!< Listening for 1 Hz SQW during startup window (default 10s) */
    TIME_PPS_STATE_ACTIVE = 2,      /*!< Valid 1 Hz PPS locked; GPIO claimed exclusively by TimeManager */
    TIME_PPS_STATE_UNAVAILABLE = 3, /*!< Startup window expired with no 1 Hz pulses; GPIO released */
} time_pps_state_t;

/**
 * @brief Diagnostic snapshot of 1-PPS clock discipline.
 */
typedef struct {
    time_pps_state_t state;
    int pps_gpio;
    bool locked;
    uint32_t pulse_count;
    double dt_avg_us;
    double drift_ppm;
    int32_t last_residual_us;
    uint32_t glitch_count;
} time_calib_info_t;

/**
 * @brief Initialize TimeManager (DS3231 RTC + non-blocking 10s 1-PPS auto-detect).
 */
esp_err_t TimeManager_Init(void);

/**
 * @brief Wait for time to be synchronized to a valid calendar epoch (>= 2024).
 * @param timeout_ms Maximum time to wait in milliseconds.
 * @return ESP_OK if synced, ESP_FAIL if not synced.
 */
esp_err_t TimeManager_WaitForSync(uint32_t timeout_ms);

/**
 * @brief Get the current disciplined time as ISO-8601 string ("YYYY-MM-DDTHH:MM:SS").
 *        Lock-free / Zero-I2C on the hot path once initialized.
 */
esp_err_t TimeManager_GetTimestampStr(char *buf, size_t max_len);

/**
 * @brief Get current disciplined Unix epoch time in seconds (Zero-I2C).
 * @return Epoch time in seconds, or 0 if time is not set.
 */
uint32_t TimeManager_GetEpochTime(void);

/**
 * @brief Get current disciplined Unix epoch time in milliseconds (Zero-I2C).
 * @return Epoch time in milliseconds, or 0 if time is not set.
 */
uint64_t TimeManager_GetEpochTimeMs(void);

/**
 * @brief Get current disciplined Unix epoch time in microseconds (Zero-I2C).
 * @return Epoch time in microseconds, or 0 if time is not set.
 */
uint64_t TimeManager_GetEpochTimeUs(void);

/**
 * @brief Convert a raw esp_timer_get_time() capture (e.g. from ISR) into a
 *        disciplined Unix epoch timestamp in microseconds.
 * @return Epoch time in microseconds, or 0 if calendar epoch is not set yet.
 */
uint64_t TimeManager_EspUsToEpochUs(int64_t esp_us);

/**
 * @brief Get a strictly monotonic, 1-PPS frequency-disciplined uptime in microseconds.
 *        Never jumps backwards when TimeManager_SetDateTime/SetEpochTime is called.
 *        Ideal for SensorManager periodic fixed-phase scheduling.
 */
int64_t TimeManager_GetDisciplinedUptimeUs(void);

/**
 * @brief Get the EMA-filtered length of 1 real second in ESP32 timer microseconds,
 *        encoded in Q10 fixed-point (value = dt_avg_us * 1024).
 *        Atomic 32-bit read; safe from both task and ISR contexts.
 */
uint32_t TimeManager_GetSecondTicksUsQ10(void);

/**
 * @brief Get current time as struct tm (tm_year = full year e.g. 2026 to match DS3231 convention).
 */
esp_err_t TimeManager_GetTime(struct tm *timeinfo);

/**
 * @brief Set time and date into DS3231 RTC, disciplined clock, and POSIX system time.
 */
esp_err_t TimeManager_SetDateTime(int year, int month, int day, int hour, int min, int sec, uint32_t timestamp);

/**
 * @brief Set time from Unix epoch timestamp.
 */
esp_err_t TimeManager_SetEpochTime(uint32_t timestamp);

/**
 * @brief Query current 1-PPS auto-detect / discipline state.
 */
time_pps_state_t TimeManager_GetPpsState(void);

/**
 * @brief True if DS3231 1-PPS signal is actively locking the system clock.
 */
bool TimeManager_IsPpsActive(void);

/**
 * @brief Enable or disable DS3231 1-PPS clock discipline at runtime (persisted in NVS).
 *        Disabling releases PIN_RTC_PPS immediately (allowing DHT on PIN_PULSE_1)
 *        and resets clock scaling to free-running ESP32 XO (1.000000).
 *        Enabling re-runs 10s 1-PPS auto-detection on PIN_RTC_PPS.
 */
esp_err_t TimeManager_SetPpsEnabled(bool enable);

/**
 * @brief True if 1-PPS mode is enabled by user configuration (default true on ESP32).
 */
bool TimeManager_IsPpsEnabled(void);

/**
 * @brief True if TimeManager currently owns or is probing gpio_num for 1-PPS.
 *        Returns false once disabled or once startup auto-detect expires without 1-PPS.
 */
bool TimeManager_IsPpsPinClaimed(int gpio_num);

/**
 * @brief Snapshot 1-PPS calibration diagnostics.
 */
void TimeManager_GetCalibInfo(time_calib_info_t *out_info);

#ifdef __cplusplus
}
#endif

#endif // TIME_MANAGER_H
