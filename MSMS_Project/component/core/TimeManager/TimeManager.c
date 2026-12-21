#include "TimeManager.h"
#include "esp_log.h"
#include "ds3231.h"
#include "PinManager.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include <stdlib.h>
#include <string.h>
#include <sys/time.h>

static const char *TAG_TIME = "TIME_MANAGER";
static i2c_dev_t rtc;
static bool is_rtc_initialized = false;

static bool rtc_tm_to_epoch(const struct tm *rtc_tm, time_t *out_epoch) {
    if (rtc_tm == NULL || out_epoch == NULL) {
        return false;
    }
    int full_year = (rtc_tm->tm_year >= 1900) ? rtc_tm->tm_year : (rtc_tm->tm_year + 1900);
    if (full_year < 2024 || full_year > 2099) {
        return false;
    }
    struct tm std_tm = *rtc_tm;
    std_tm.tm_year = full_year - 1900;
    std_tm.tm_isdst = 0;
    time_t ep = mktime(&std_tm);
    if (ep < 1704067200) {
        return false;
    }
    *out_epoch = ep;
    return true;
}

esp_err_t TimeManager_Init(void) {
    // Thiết lập múi giờ Việt Nam (UTC+7)
    setenv("TZ", "ICT-7", 1);
    tzset();

    memset(&rtc, 0, sizeof(rtc));
    
    esp_err_t ret = ds3231_init_desc(&rtc, PIN_I2C_PORT_NUM, PIN_I2C_SDA, PIN_I2C_SCL);
    if (ret == ESP_OK) {
        struct tm timeinfo = {0};
        esp_err_t read_ret = ESP_FAIL;
        for (int attempt = 0; attempt < 3; attempt++) {
            read_ret = ds3231_get_time(&rtc, &timeinfo);
            if (read_ret == ESP_OK) {
                break;
            }
            vTaskDelay(pdMS_TO_TICKS(50));
        }
        if (read_ret == ESP_OK) {
            is_rtc_initialized = true;
            time_t rtc_sec = 0;
            if (rtc_tm_to_epoch(&timeinfo, &rtc_sec)) {
                struct timeval tv = {.tv_sec = rtc_sec, .tv_usec = 0};
                settimeofday(&tv, NULL);
                ESP_LOGI(TAG_TIME, "DS3231 RTC initialized & system time set: %04d-%02d-%02d %02d:%02d:%02d",
                         timeinfo.tm_year, timeinfo.tm_mon + 1, timeinfo.tm_mday,
                         timeinfo.tm_hour, timeinfo.tm_min, timeinfo.tm_sec);
            } else {
                ESP_LOGW(TAG_TIME, "DS3231 RTC found but time not set yet (%04d-%02d-%02d), waiting for sync",
                         timeinfo.tm_year, timeinfo.tm_mon + 1, timeinfo.tm_mday);
            }
        } else {
            ESP_LOGE(TAG_TIME, "DS3231 RTC not found or not responding (%s)", esp_err_to_name(read_ret));
            ret = ESP_FAIL;
        }
    } else {
        ESP_LOGE(TAG_TIME, "DS3231 RTC initialization failed: %s", esp_err_to_name(ret));
    }
    return ret;
}

esp_err_t TimeManager_WaitForSync(uint32_t timeout_ms) {
    (void)timeout_ms;
    return (TimeManager_GetEpochTime() >= 1704067200U) ? ESP_OK : ESP_FAIL;
}

esp_err_t TimeManager_GetTimestampStr(char *buf, size_t max_len) {
    if (buf == NULL || max_len == 0) return ESP_ERR_INVALID_ARG;
    
    if (is_rtc_initialized) {
        struct tm now = {0};
        time_t rtc_sec = 0;
        if (ds3231_get_time(&rtc, &now) == ESP_OK && rtc_tm_to_epoch(&now, &rtc_sec)) {
            ds3231_get_time_str(&now, buf, max_len);
            return ESP_OK;
        }
    }
    
    // Fallback to ESP32 system time
    time_t now = time(NULL);
    if (now >= 1704067200) {
        struct tm local_time = {0};
        if (localtime_r(&now, &local_time) != NULL &&
            (local_time.tm_year + 1900) >= 2024 &&
            (local_time.tm_year + 1900) <= 2099) {
            if (strftime(buf, max_len, "%Y-%m-%dT%H:%M:%S", &local_time) > 0) {
                return ESP_OK;
            }
        }
    }
    
    snprintf(buf, max_len, "NO_TIME");
    return ESP_FAIL;
}

uint32_t TimeManager_GetEpochTime(void) {
    if (is_rtc_initialized) {
        struct tm now = {0};
        time_t rtc_sec = 0;
        if (ds3231_get_time(&rtc, &now) == ESP_OK && rtc_tm_to_epoch(&now, &rtc_sec)) {
            return (uint32_t)rtc_sec;
        }
    }
    
    // Fallback to ESP32 system time
    time_t now = time(NULL);
    if (now >= 1704067200) {
        return (uint32_t)now;
    }
    return 0;
}

esp_err_t TimeManager_GetTime(struct tm *timeinfo) {
    if (timeinfo == NULL) return ESP_FAIL;
    
    if (is_rtc_initialized) {
        struct tm rtc_now = {0};
        if (ds3231_get_time(&rtc, &rtc_now) == ESP_OK) {
            if (rtc_now.tm_year >= 2024 && rtc_now.tm_year <= 2099) {
                *timeinfo = rtc_now;
                return ESP_OK;
            }
        }
    }
    
    // Fallback to ESP32 system time
    time_t now = time(NULL);
    if (now >= 1704067200) {
        if (localtime_r(&now, timeinfo) != NULL) {
            timeinfo->tm_year += 1900; // Match DS3231 full year convention (tm_mon stays 0..11)
            return ESP_OK;
        }
    }

    // If neither is synced to >= 2024, still return raw RTC reading for UI clock if available
    if (is_rtc_initialized && ds3231_get_time(&rtc, timeinfo) == ESP_OK) {
        return ESP_OK;
    }
    return ESP_FAIL;
}

esp_err_t TimeManager_SetDateTime(int year, int month, int day, int hour, int min, int sec, uint32_t timestamp) {
    struct tm timeinfo = {0};
    timeinfo.tm_year = year; // DS3231 driver expects full year (e.g. 2026)
    timeinfo.tm_mon = month - 1; // 0-11
    timeinfo.tm_mday = day; // 1-31
    timeinfo.tm_hour = hour;
    timeinfo.tm_min = min;
    timeinfo.tm_sec = sec;
    timeinfo.tm_isdst = 0;

    // Calculate weekday using standard struct tm (tm_year - 1900)
    struct tm std_tm = timeinfo;
    std_tm.tm_year = (year >= 1900) ? (year - 1900) : year;
    time_t epoch = mktime(&std_tm);
    if (epoch != (time_t)-1) {
        timeinfo.tm_wday = std_tm.tm_wday;
    }

    // 1. Cập nhật phần cứng DS3231 RTC (nếu có phát hiện)
    if (is_rtc_initialized) {
        esp_err_t rtc_err = ds3231_set_time(&rtc, &timeinfo);
        if (rtc_err == ESP_OK) {
            ESP_LOGI(TAG_TIME, "DS3231 RTC time updated: %04d-%02d-%02d %02d:%02d:%02d",
                     year, month, day, hour, min, sec);
        } else {
            ESP_LOGW(TAG_TIME, "Failed to set DS3231 time: %s", esp_err_to_name(rtc_err));
        }
    }

    // 2. Luôn cập nhật thời gian hệ thống ESP32
    time_t sec_to_set = (timestamp > 0) ? (time_t)timestamp : epoch;
    if (sec_to_set > 0) {
        struct timeval tv = {
            .tv_sec = sec_to_set,
            .tv_usec = 0
        };
        settimeofday(&tv, NULL);
        ESP_LOGI(TAG_TIME, "ESP32 system time updated: %04d-%02d-%02d %02d:%02d:%02d (ts: %lld)",
                 year, month, day, hour, min, sec, (long long)sec_to_set);
    }

    return ESP_OK;
}

esp_err_t TimeManager_SetEpochTime(uint32_t timestamp) {
    if (timestamp == 0) return ESP_ERR_INVALID_ARG;

    time_t raw_time = (time_t)timestamp;
    struct tm timeinfo;
    if (localtime_r(&raw_time, &timeinfo) != NULL) {
        int year = timeinfo.tm_year + 1900;
        int month = timeinfo.tm_mon + 1;
        int day = timeinfo.tm_mday;
        int hour = timeinfo.tm_hour;
        int min = timeinfo.tm_min;
        int sec = timeinfo.tm_sec;
        return TimeManager_SetDateTime(year, month, day, hour, min, sec, timestamp);
    }
    return ESP_FAIL;
}

