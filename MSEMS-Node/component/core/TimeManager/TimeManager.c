#include "TimeManager.h"

#include "PinManager.h"
#include "driver/gpio.h"
#include "ds3231.h"
#include "esp_attr.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs.h"
#include <inttypes.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/time.h>

static const char *TAG_TIME = "TIME_MANAGER";

/* Minimum valid calendar epoch: 2024-01-01T00:00:00 UTC */
#define TIME_MIN_VALID_EPOCH_S  1704067200ULL
#define ONE_SEC_US              1000000LL
#define ONE_SEC_US_U64          1000000ULL
#define ONE_SEC_US_D            1000000.0
#define ONE_SEC_Q10             (1000000U << 10) /* 1,024,000,000 (fits in uint32_t) */

/* 1-PPS ISR sanity & detection thresholds */
#define PPS_GLITCH_MIN_US       500000LL   /* Ignore spurious edges < 500 ms */
#define PPS_DETECT_MIN_US       950000LL   /* Accept 1 Hz pulse within +/-5% during detect */
#define PPS_DETECT_MAX_US       1050000LL
#define PPS_TRACK_MIN_US        900000LL   /* Accept 1 Hz pulse within +/-10% while tracking */
#define PPS_TRACK_MAX_US        1100000LL
#define PPS_EMA_SHIFT           3          /* Fixed-point EMA alpha = 1/8 = 0.125 */

/* Maintenance timer intervals */
#define PPS_MAINT_PERIOD_US     (60LL * 1000000LL) /* Periodic POSIX adjtime() slew every 60s */
#define PPS_PHASE_SYNC_DELAY_US (40000LL)          /* Read DS3231 40 ms after PPS lock edge */

static i2c_dev_t s_rtc;
static bool s_rtc_initialized = false;

static portMUX_TYPE s_time_lock = portMUX_INITIALIZER_UNLOCKED;

/* Auto-detect & ISR state */
#define TIME_NVS_NAMESPACE      "time_cfg"
#define TIME_NVS_KEY_PPS_EN     "pps_en"

static volatile bool s_pps_enabled = true;
static volatile time_pps_state_t s_pps_state = TIME_PPS_STATE_DISABLED;
static int s_pps_gpio = -1;
static volatile bool s_pps_locked = false;
static volatile bool s_need_rtc_phase_sync = false;
static volatile int64_t s_last_isr_us = 0;
static volatile int64_t s_detect_prev_us = 0;
static volatile uint32_t s_pps_pulse_count = 0;
static volatile uint32_t s_pps_glitch_count = 0;
static volatile int32_t s_last_residual_us = 0;

/* Disciplined clock anchors (protected by s_time_lock; s_dt_avg_q10 also read atomically) */
static volatile uint32_t s_dt_avg_q10 = ONE_SEC_Q10;
static bool s_epoch_valid = false;
static uint64_t s_anchor_epoch_s = 0;
static int64_t s_anchor_esp_us = 0;

/* Strictly monotonic disciplined uptime anchor (never jumps on SetDateTime) */
static uint64_t s_mono_sec = 0;
static int64_t s_mono_esp_us = 0;

/* Timers (run on existing esp_timer task — zero extra FreeRTOS task stack) */
static esp_timer_handle_t s_detect_timer = NULL;
static esp_timer_handle_t s_maint_timer = NULL;
static int64_t s_detect_start_us = 0;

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
    if (ep < (time_t)TIME_MIN_VALID_EPOCH_S) {
        return false;
    }
    *out_epoch = ep;
    return true;
}

/**
 * @brief IRAM-safe 1-PPS GPIO falling-edge ISR.
 *        Zero floating-point math, zero heap, zero I2C, zero extra task.
 */
static void IRAM_ATTR pps_gpio_isr_handler(void *arg) {
    (void)arg;
    int64_t now_us = esp_timer_get_time();

    int64_t prev_isr = s_last_isr_us;
    if (prev_isr != 0 && (now_us - prev_isr) < PPS_GLITCH_MIN_US) {
        s_pps_glitch_count++;
        return;
    }
    s_last_isr_us = now_us;

    time_pps_state_t st = s_pps_state;

    if (st == TIME_PPS_STATE_DETECTING) {
        int64_t d_prev = s_detect_prev_us;
        s_detect_prev_us = now_us;
        if (d_prev == 0) {
            return;
        }
        int64_t dt = now_us - d_prev;
        if (dt >= PPS_DETECT_MIN_US && dt <= PPS_DETECT_MAX_US) {
            /* Confirmed genuine 1 Hz square wave from DS3231 -> claim GPIO & lock! */
            uint32_t dt_q10 = (uint32_t)((uint64_t)dt << 10);
            portENTER_CRITICAL_ISR(&s_time_lock);
            s_dt_avg_q10 = dt_q10;
            s_pps_state = TIME_PPS_STATE_ACTIVE;
            s_pps_locked = true;
            s_pps_pulse_count = 1;
            s_last_residual_us = 0;
            /* Advance monotonic anchor seamlessly to this exact PPS edge */
            if (s_mono_esp_us > 0) {
                int64_t el = now_us - s_mono_esp_us;
                if (el > 0) {
                    s_mono_sec += (uint64_t)((el + 500000LL) / ONE_SEC_US);
                }
            }
            s_mono_esp_us = now_us;
            if (s_epoch_valid) {
                int64_t el_ep = now_us - s_anchor_esp_us;
                if (el_ep > 0) {
                    s_anchor_epoch_s += (uint64_t)((el_ep + 500000LL) / ONE_SEC_US);
                }
                s_anchor_esp_us = now_us;
            }
            s_need_rtc_phase_sync = true;
            portEXIT_CRITICAL_ISR(&s_time_lock);
        }
        return;
    }

    if (st != TIME_PPS_STATE_ACTIVE) {
        return;
    }

    portENTER_CRITICAL_ISR(&s_time_lock);
    int64_t dt = now_us - s_mono_esp_us;
    if (dt >= PPS_TRACK_MIN_US && dt <= PPS_TRACK_MAX_US) {
        uint32_t cur_q10 = s_dt_avg_q10;
        int64_t dt_q10 = (int64_t)((uint64_t)dt << 10);
        int64_t err_q10 = dt_q10 - (int64_t)cur_q10;
        s_last_residual_us = (int32_t)(err_q10 >> 10);
        s_dt_avg_q10 = (uint32_t)((int64_t)cur_q10 + (err_q10 >> PPS_EMA_SHIFT));

        s_mono_sec++;
        s_mono_esp_us = now_us;
        if (s_epoch_valid) {
            s_anchor_epoch_s++;
            s_anchor_esp_us = now_us;
        }
        s_pps_pulse_count++;
    } else if (dt > PPS_TRACK_MAX_US) {
        /* Missed 1 or more PPS edges: advance integer seconds without corrupting EMA */
        uint64_t missed_s = (uint64_t)((dt + 500000LL) / ONE_SEC_US);
        if (missed_s == 0) {
            missed_s = 1;
        }
        s_mono_sec += missed_s;
        s_mono_esp_us = now_us;
        if (s_epoch_valid) {
            s_anchor_epoch_s += missed_s;
            s_anchor_esp_us = now_us;
        }
        s_pps_pulse_count++;
    }
    portEXIT_CRITICAL_ISR(&s_time_lock);
}

static void load_pps_enabled_from_nvs(void) {
    s_pps_enabled = true; /* Default ON */
    nvs_handle_t h = 0;
    if (nvs_open(TIME_NVS_NAMESPACE, NVS_READONLY, &h) == ESP_OK) {
        uint8_t val = 1;
        if (nvs_get_u8(h, TIME_NVS_KEY_PPS_EN, &val) == ESP_OK) {
            s_pps_enabled = (val != 0U);
        }
        nvs_close(h);
    }
}

static void save_pps_enabled_to_nvs(bool enable) {
    nvs_handle_t h = 0;
    if (nvs_open(TIME_NVS_NAMESPACE, NVS_READWRITE, &h) == ESP_OK) {
        (void)nvs_set_u8(h, TIME_NVS_KEY_PPS_EN, enable ? 1U : 0U);
        (void)nvs_commit(h);
        nvs_close(h);
    }
}

static void release_pps_gpio_internal(void) {
    if (s_pps_gpio >= 0) {
        gpio_num_t pin = (gpio_num_t)s_pps_gpio;
        (void)gpio_set_intr_type(pin, GPIO_INTR_DISABLE);
        (void)gpio_isr_handler_remove(pin);
        (void)gpio_reset_pin(pin);
    }
}

/**
 * @brief Slew POSIX gettimeofday() smoothly toward our disciplined clock using adjtime().
 */
static void slew_posix_clock_to_disciplined(void) {
    uint64_t disc_us = TimeManager_GetEpochTimeUs();
    if (disc_us < TIME_MIN_VALID_EPOCH_S * ONE_SEC_US_U64) {
        return;
    }

    struct timeval tv_now = {0};
    if (gettimeofday(&tv_now, NULL) != 0) {
        return;
    }
    int64_t posix_us = (int64_t)tv_now.tv_sec * ONE_SEC_US + (int64_t)tv_now.tv_usec;
    int64_t diff_us = (int64_t)disc_us - posix_us;

    if (llabs(diff_us) > 500000LL) {
        /* Large step (> 500 ms, e.g. first sync): step directly */
        struct timeval tv_set = {
            .tv_sec = (time_t)(disc_us / ONE_SEC_US_U64),
            .tv_usec = (suseconds_t)(disc_us % ONE_SEC_US_U64),
        };
        settimeofday(&tv_set, NULL);
    } else if (llabs(diff_us) >= 500LL) {
        /* Small drift (0.5 ms .. 500 ms): slew smoothly without backward jumps */
        struct timeval delta = {
            .tv_sec = (time_t)(diff_us / ONE_SEC_US),
            .tv_usec = (suseconds_t)(diff_us % ONE_SEC_US),
        };
        (void)adjtime(&delta, NULL);
    }
}

/**
 * @brief Read DS3231 once right after a PPS edge (within 40..400 ms) to align
 *        s_anchor_epoch_s to the exact DS3231 register second boundary.
 */
static void sync_epoch_anchor_from_rtc_once(void) {
    if (!s_rtc_initialized) {
        return;
    }

    int64_t snap_pps_us = 0;
    portENTER_CRITICAL(&s_time_lock);
    snap_pps_us = s_mono_esp_us;
    portEXIT_CRITICAL(&s_time_lock);

    /* Avoid reading near the 1-second rollover boundary */
    int64_t since_pps = esp_timer_get_time() - snap_pps_us;
    if (s_pps_state == TIME_PPS_STATE_ACTIVE && (since_pps < 0 || since_pps > 600000LL)) {
        return;
    }

    struct tm rtc_tm = {0};
    time_t rtc_sec = 0;
    if (ds3231_get_time(&s_rtc, &rtc_tm) == ESP_OK && rtc_tm_to_epoch(&rtc_tm, &rtc_sec)) {
        portENTER_CRITICAL(&s_time_lock);
        /* Only commit if no new PPS edge arrived during the I2C read */
        if (s_pps_state != TIME_PPS_STATE_ACTIVE || s_mono_esp_us == snap_pps_us) {
            s_anchor_epoch_s = (uint64_t)rtc_sec;
            s_anchor_esp_us = (s_pps_state == TIME_PPS_STATE_ACTIVE) ? snap_pps_us : esp_timer_get_time();
            s_epoch_valid = true;
            s_need_rtc_phase_sync = false;
        }
        portEXIT_CRITICAL(&s_time_lock);
        slew_posix_clock_to_disciplined();
    }
}

static void pps_detect_poll_cb(void *arg) {
    (void)arg;
    time_pps_state_t st = s_pps_state;

    if (st == TIME_PPS_STATE_ACTIVE) {
        if (s_detect_timer != NULL) {
            (void)esp_timer_stop(s_detect_timer);
        }
        sync_epoch_anchor_from_rtc_once();
        double dt_avg = (double)s_dt_avg_q10 / 1024.0;
        ESP_LOGI(TAG_TIME,
                 "DS3231 1-PPS LOCKED on GPIO %d! (dt_init=%.2f us, drift=%+.2f ppm). GPIO %d claimed.",
                 s_pps_gpio, dt_avg, dt_avg - ONE_SEC_US_D, s_pps_gpio);
        return;
    }

    if (st != TIME_PPS_STATE_DETECTING) {
        if (s_detect_timer != NULL) {
            (void)esp_timer_stop(s_detect_timer);
        }
        return;
    }

    int64_t elapsed_us = esp_timer_get_time() - s_detect_start_us;
    if (elapsed_us >= (int64_t)PIN_RTC_PPS_DETECT_TIMEOUT_MS * 1000LL) {
        bool expired = false;
        portENTER_CRITICAL(&s_time_lock);
        if (s_pps_state == TIME_PPS_STATE_DETECTING) {
            s_pps_state = TIME_PPS_STATE_UNAVAILABLE;
            s_pps_locked = false;
            expired = true;
        }
        portEXIT_CRITICAL(&s_time_lock);

        if (s_detect_timer != NULL) {
            (void)esp_timer_stop(s_detect_timer);
        }
        if (expired) {
            release_pps_gpio_internal();
            ESP_LOGI(TAG_TIME,
                     "No DS3231 1-PPS detected on GPIO %d within %d ms -> GPIO %d released (available for PIN_PULSE_1/DHT).",
                     s_pps_gpio, (int)PIN_RTC_PPS_DETECT_TIMEOUT_MS, s_pps_gpio);
        }
    }
}

static void pps_maint_timer_cb(void *arg) {
    (void)arg;
    if (s_pps_state == TIME_PPS_STATE_ACTIVE) {
        if (s_need_rtc_phase_sync) {
            sync_epoch_anchor_from_rtc_once();
        } else {
            slew_posix_clock_to_disciplined();
        }
    } else if (s_rtc_initialized && s_pps_state == TIME_PPS_STATE_UNAVAILABLE) {
        /* Fallback when board has DS3231 over I2C but no 1-PPS wire: resync once per minute */
        sync_epoch_anchor_from_rtc_once();
    }
}

static void start_pps_auto_detect(void) {
    if (!s_rtc_initialized || (int)PIN_RTC_PPS < 0) {
        s_pps_state = TIME_PPS_STATE_DISABLED;
        s_pps_gpio = -1;
        return;
    }

    s_pps_gpio = (int)PIN_RTC_PPS;

    /* Enable 1 Hz square wave on DS3231 INT/SQW pin */
    esp_err_t sqw_err = ds3231_set_squarewave_freq(&s_rtc, DS3231_SQWAVE_1HZ);
    if (sqw_err == ESP_OK) {
        sqw_err = ds3231_enable_squarewave(&s_rtc);
    }
    if (sqw_err != ESP_OK) {
        ESP_LOGW(TAG_TIME, "Failed to enable DS3231 1 Hz SQW (%s); disabling 1-PPS",
                 esp_err_to_name(sqw_err));
        s_pps_state = TIME_PPS_STATE_UNAVAILABLE;
        return;
    }

    /* Create timers on existing esp_timer task (zero extra FreeRTOS task) */
    if (s_detect_timer == NULL) {
        const esp_timer_create_args_t det_args = {
            .callback = pps_detect_poll_cb,
            .name = "pps_detect_poll",
        };
        (void)esp_timer_create(&det_args, &s_detect_timer);
    }
    if (s_maint_timer == NULL) {
        const esp_timer_create_args_t maint_args = {
            .callback = pps_maint_timer_cb,
            .name = "pps_maint",
        };
        if (esp_timer_create(&maint_args, &s_maint_timer) == ESP_OK) {
            (void)esp_timer_start_periodic(s_maint_timer, PPS_MAINT_PERIOD_US);
        }
    }

    /* Arm falling-edge interrupt with internal pull-up (DS3231 INT/SQW is open-drain) */
    gpio_config_t io_conf = {
        .pin_bit_mask = (1ULL << s_pps_gpio),
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_NEGEDGE,
    };
    esp_err_t err = gpio_config(&io_conf);
    if (err != ESP_OK) {
        ESP_LOGW(TAG_TIME, "PPS GPIO %d config failed: %s", s_pps_gpio, esp_err_to_name(err));
        s_pps_state = TIME_PPS_STATE_UNAVAILABLE;
        return;
    }

    err = gpio_install_isr_service(ESP_INTR_FLAG_IRAM);
    if (err != ESP_OK && err != ESP_ERR_INVALID_STATE) {
        ESP_LOGW(TAG_TIME, "gpio_install_isr_service failed: %s", esp_err_to_name(err));
        release_pps_gpio_internal();
        s_pps_state = TIME_PPS_STATE_UNAVAILABLE;
        return;
    }

    portENTER_CRITICAL(&s_time_lock);
    s_pps_state = TIME_PPS_STATE_DETECTING;
    s_pps_locked = false;
    s_last_isr_us = 0;
    s_detect_prev_us = 0;
    s_pps_pulse_count = 0;
    s_pps_glitch_count = 0;
    portEXIT_CRITICAL(&s_time_lock);

    err = gpio_isr_handler_add((gpio_num_t)s_pps_gpio, pps_gpio_isr_handler, NULL);
    if (err != ESP_OK) {
        ESP_LOGW(TAG_TIME, "gpio_isr_handler_add failed on GPIO %d: %s",
                 s_pps_gpio, esp_err_to_name(err));
        release_pps_gpio_internal();
        s_pps_state = TIME_PPS_STATE_UNAVAILABLE;
        return;
    }

    s_detect_start_us = esp_timer_get_time();
    if (s_detect_timer != NULL) {
        (void)esp_timer_start_periodic(s_detect_timer, 250000LL); /* Poll every 250 ms during detect window */
    }

    ESP_LOGI(TAG_TIME,
             "Auto-detecting DS3231 1-PPS on GPIO %d (timeout=%d ms)...",
             s_pps_gpio, (int)PIN_RTC_PPS_DETECT_TIMEOUT_MS);
}

esp_err_t TimeManager_Init(void) {
    /* Vietnam timezone (UTC+7) */
    setenv("TZ", "ICT-7", 1);
    tzset();

    /* Initialize monotonic disciplined uptime baseline immediately */
    int64_t boot_us = esp_timer_get_time();
    portENTER_CRITICAL(&s_time_lock);
    s_dt_avg_q10 = ONE_SEC_Q10;
    s_mono_sec = (uint64_t)(boot_us / ONE_SEC_US);
    s_mono_esp_us = boot_us - (boot_us % ONE_SEC_US);
    portEXIT_CRITICAL(&s_time_lock);

    memset(&s_rtc, 0, sizeof(s_rtc));

    esp_err_t ret = ds3231_init_desc(&s_rtc, PIN_I2C_PORT_NUM, PIN_I2C_SDA, PIN_I2C_SCL);
    if (ret == ESP_OK) {
        struct tm timeinfo = {0};
        esp_err_t read_ret = ESP_FAIL;
        for (int attempt = 0; attempt < 3; attempt++) {
            read_ret = ds3231_get_time(&s_rtc, &timeinfo);
            if (read_ret == ESP_OK) {
                break;
            }
            vTaskDelay(pdMS_TO_TICKS(50));
        }
        if (read_ret == ESP_OK) {
            s_rtc_initialized = true;
            time_t rtc_sec = 0;
            if (rtc_tm_to_epoch(&timeinfo, &rtc_sec)) {
                int64_t now_us = esp_timer_get_time();
                portENTER_CRITICAL(&s_time_lock);
                s_anchor_epoch_s = (uint64_t)rtc_sec;
                s_anchor_esp_us = now_us;
                s_epoch_valid = true;
                portEXIT_CRITICAL(&s_time_lock);

                struct timeval tv = {.tv_sec = rtc_sec, .tv_usec = 0};
                settimeofday(&tv, NULL);
                ESP_LOGI(TAG_TIME, "DS3231 RTC initialized & system time set: %04d-%02d-%02d %02d:%02d:%02d",
                         timeinfo.tm_year, timeinfo.tm_mon + 1, timeinfo.tm_mday,
                         timeinfo.tm_hour, timeinfo.tm_min, timeinfo.tm_sec);
            } else {
                ESP_LOGW(TAG_TIME, "DS3231 RTC found but time not set yet (%04d-%02d-%02d), waiting for sync",
                         timeinfo.tm_year, timeinfo.tm_mon + 1, timeinfo.tm_mday);
            }

            /* Load persisted 1-PPS mode preference from NVS (default ON) */
            load_pps_enabled_from_nvs();
            if (s_pps_enabled) {
                /* Launch non-blocking 10-second 1-PPS auto-detect on PIN_RTC_PPS */
                start_pps_auto_detect();
            } else {
                s_pps_state = TIME_PPS_STATE_DISABLED;
                s_pps_gpio = (int)PIN_RTC_PPS;
                ESP_LOGI(TAG_TIME, "DS3231 1-PPS mode disabled by config (GPIO %d free for PIN_PULSE_1/DHT)",
                         s_pps_gpio);
            }
        } else {
            ESP_LOGE(TAG_TIME, "DS3231 RTC not found or not responding (%s)", esp_err_to_name(read_ret));
            s_pps_state = TIME_PPS_STATE_DISABLED;
            ret = ESP_FAIL;
        }
    } else {
        ESP_LOGE(TAG_TIME, "DS3231 RTC initialization failed: %s", esp_err_to_name(ret));
        s_pps_state = TIME_PPS_STATE_DISABLED;
    }
    return ret;
}

uint64_t TimeManager_EspUsToEpochUs(int64_t esp_us) {
    bool valid = false;
    uint64_t base_s = 0;
    int64_t base_esp_us = 0;
    uint32_t dt_q10 = ONE_SEC_Q10;

    portENTER_CRITICAL(&s_time_lock);
    valid = s_epoch_valid;
    base_s = s_anchor_epoch_s;
    base_esp_us = s_anchor_esp_us;
    dt_q10 = s_dt_avg_q10;
    portEXIT_CRITICAL(&s_time_lock);

    if (valid && base_s >= TIME_MIN_VALID_EPOCH_S) {
        double dt_avg_us = (dt_q10 > 0U) ? ((double)dt_q10 / 1024.0) : ONE_SEC_US_D;
        double delta_us = ((double)(esp_us - base_esp_us) / dt_avg_us) * ONE_SEC_US_D;
        double total_us = (double)base_s * ONE_SEC_US_D + delta_us;
        if (total_us > 0.0) {
            return (uint64_t)llround(total_us);
        }
    }

    /* Fallback to POSIX system clock if calendar epoch was set externally */
    struct timeval tv = {0};
    if (gettimeofday(&tv, NULL) == 0 && (uint64_t)tv.tv_sec >= TIME_MIN_VALID_EPOCH_S) {
        int64_t now_esp = esp_timer_get_time();
        int64_t posix_us = (int64_t)tv.tv_sec * ONE_SEC_US + (int64_t)tv.tv_usec;
        int64_t adjusted = posix_us + (esp_us - now_esp);
        return (adjusted > 0) ? (uint64_t)adjusted : 0ULL;
    }

    return 0ULL;
}

uint64_t TimeManager_GetEpochTimeUs(void) {
    return TimeManager_EspUsToEpochUs(esp_timer_get_time());
}

uint64_t TimeManager_GetEpochTimeMs(void) {
    return TimeManager_GetEpochTimeUs() / 1000ULL;
}

uint32_t TimeManager_GetEpochTime(void) {
    uint64_t us = TimeManager_GetEpochTimeUs();
    if (us >= TIME_MIN_VALID_EPOCH_S * ONE_SEC_US_U64) {
        return (uint32_t)(us / ONE_SEC_US_U64);
    }
    return 0U;
}

int64_t TimeManager_GetDisciplinedUptimeUs(void) {
    uint64_t mono_s = 0;
    int64_t mono_esp = 0;
    uint32_t dt_q10 = ONE_SEC_Q10;

    portENTER_CRITICAL(&s_time_lock);
    mono_s = s_mono_sec;
    mono_esp = s_mono_esp_us;
    dt_q10 = s_dt_avg_q10;
    portEXIT_CRITICAL(&s_time_lock);

    int64_t now_us = esp_timer_get_time();
    if (mono_esp == 0) {
        return now_us;
    }

    double dt_avg_us = (dt_q10 > 0U) ? ((double)dt_q10 / 1024.0) : ONE_SEC_US_D;
    double elapsed_us = ((double)(now_us - mono_esp) / dt_avg_us) * ONE_SEC_US_D;
    double total_us = (double)mono_s * ONE_SEC_US_D + elapsed_us;
    return (total_us > 0.0) ? (int64_t)llround(total_us) : now_us;
}

uint32_t TimeManager_GetSecondTicksUsQ10(void) {
    return s_dt_avg_q10;
}

esp_err_t TimeManager_WaitForSync(uint32_t timeout_ms) {
    (void)timeout_ms;
    return (TimeManager_GetEpochTime() >= TIME_MIN_VALID_EPOCH_S) ? ESP_OK : ESP_FAIL;
}

esp_err_t TimeManager_GetTimestampStr(char *buf, size_t max_len) {
    if (buf == NULL || max_len == 0) {
        return ESP_ERR_INVALID_ARG;
    }

    uint32_t ep = TimeManager_GetEpochTime();
    if (ep >= TIME_MIN_VALID_EPOCH_S) {
        time_t now = (time_t)ep;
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

esp_err_t TimeManager_GetTime(struct tm *timeinfo) {
    if (timeinfo == NULL) {
        return ESP_FAIL;
    }

    /* Fast Zero-I2C path from disciplined clock */
    uint32_t ep = TimeManager_GetEpochTime();
    if (ep >= TIME_MIN_VALID_EPOCH_S) {
        time_t now = (time_t)ep;
        if (localtime_r(&now, timeinfo) != NULL) {
            timeinfo->tm_year += 1900; /* Match DS3231 full-year convention */
            return ESP_OK;
        }
    }

    /* If epoch not synced to >= 2024 yet, return raw RTC reading for UI clock if available */
    if (s_rtc_initialized && ds3231_get_time(&s_rtc, timeinfo) == ESP_OK) {
        return ESP_OK;
    }
    return ESP_FAIL;
}

esp_err_t TimeManager_SetDateTime(int year, int month, int day, int hour, int min, int sec, uint32_t timestamp) {
    struct tm timeinfo = {0};
    timeinfo.tm_year = year;      /* DS3231 driver expects full year (e.g. 2026) */
    timeinfo.tm_mon = month - 1;  /* 0-11 */
    timeinfo.tm_mday = day;       /* 1-31 */
    timeinfo.tm_hour = hour;
    timeinfo.tm_min = min;
    timeinfo.tm_sec = sec;
    timeinfo.tm_isdst = 0;

    /* Calculate weekday using standard struct tm (tm_year - 1900) */
    struct tm std_tm = timeinfo;
    std_tm.tm_year = (year >= 1900) ? (year - 1900) : year;
    time_t epoch = mktime(&std_tm);
    if (epoch != (time_t)-1) {
        timeinfo.tm_wday = std_tm.tm_wday;
    }

    /* 1. Update DS3231 RTC hardware (writing seconds resets DS3231 divider chain) */
    if (s_rtc_initialized) {
        esp_err_t rtc_err = ds3231_set_time(&s_rtc, &timeinfo);
        if (rtc_err == ESP_OK) {
            ESP_LOGI(TAG_TIME, "DS3231 RTC time updated: %04d-%02d-%02d %02d:%02d:%02d",
                     year, month, day, hour, min, sec);
        } else {
            ESP_LOGW(TAG_TIME, "Failed to set DS3231 time: %s", esp_err_to_name(rtc_err));
        }
    }

    /* 2. Update disciplined RAM anchor (preserving learned s_dt_avg_q10!) and POSIX time */
    time_t sec_to_set = (timestamp > 0) ? (time_t)timestamp : epoch;
    if (sec_to_set > 0) {
        int64_t now_us = esp_timer_get_time();
        portENTER_CRITICAL(&s_time_lock);
        s_anchor_epoch_s = (uint64_t)sec_to_set;
        s_anchor_esp_us = now_us;
        s_epoch_valid = ((uint64_t)sec_to_set >= TIME_MIN_VALID_EPOCH_S);
        /* Re-align phase on next PPS edge if 1-PPS is active */
        if (s_pps_state == TIME_PPS_STATE_ACTIVE) {
            s_need_rtc_phase_sync = true;
        }
        portEXIT_CRITICAL(&s_time_lock);

        struct timeval tv = {
            .tv_sec = sec_to_set,
            .tv_usec = 0,
        };
        settimeofday(&tv, NULL);
        ESP_LOGI(TAG_TIME, "System time updated: %04d-%02d-%02d %02d:%02d:%02d (ts: %lld, pps=%d)",
                 year, month, day, hour, min, sec, (long long)sec_to_set, (int)s_pps_state);
    }

    return ESP_OK;
}

esp_err_t TimeManager_SetEpochTime(uint32_t timestamp) {
    if (timestamp == 0) {
        return ESP_ERR_INVALID_ARG;
    }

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

time_pps_state_t TimeManager_GetPpsState(void) {
    return s_pps_state;
}

bool TimeManager_IsPpsActive(void) {
    return s_pps_state == TIME_PPS_STATE_ACTIVE;
}

bool TimeManager_IsPpsEnabled(void) {
    return s_pps_enabled;
}

esp_err_t TimeManager_SetPpsEnabled(bool enable) {
    s_pps_enabled = enable;
    save_pps_enabled_to_nvs(enable);

    if (!enable) {
        if (s_detect_timer != NULL) {
            (void)esp_timer_stop(s_detect_timer);
        }
        release_pps_gpio_internal();

        int64_t now_us = esp_timer_get_time();
        uint64_t cur_mono_s = 0;
        int64_t cur_mono_esp = 0;
        bool cur_ep_valid = false;
        uint64_t cur_ep_s = 0;
        int64_t cur_ep_esp = 0;
        uint32_t cur_dt_q10 = ONE_SEC_Q10;

        portENTER_CRITICAL(&s_time_lock);
        cur_mono_s = s_mono_sec;
        cur_mono_esp = s_mono_esp_us;
        cur_ep_valid = s_epoch_valid;
        cur_ep_s = s_anchor_epoch_s;
        cur_ep_esp = s_anchor_esp_us;
        cur_dt_q10 = s_dt_avg_q10;
        portEXIT_CRITICAL(&s_time_lock);

        double dt_avg = (cur_dt_q10 > 0U) ? ((double)cur_dt_q10 / 1024.0) : ONE_SEC_US_D;
        int64_t disc_total = (cur_mono_esp > 0)
            ? (int64_t)llround((double)cur_mono_s * ONE_SEC_US_D +
                               ((double)(now_us - cur_mono_esp) / dt_avg) * ONE_SEC_US_D)
            : 0;
        int64_t ep_total = cur_ep_valid
            ? (int64_t)llround((double)cur_ep_s * ONE_SEC_US_D +
                               ((double)(now_us - cur_ep_esp) / dt_avg) * ONE_SEC_US_D)
            : 0;

        portENTER_CRITICAL(&s_time_lock);
        if (disc_total > 0) {
            s_mono_sec = (uint64_t)(disc_total / ONE_SEC_US);
            s_mono_esp_us = now_us - (disc_total % ONE_SEC_US);
        }
        if (cur_ep_valid && ep_total > 0) {
            s_anchor_epoch_s = (uint64_t)(ep_total / ONE_SEC_US);
            s_anchor_esp_us = now_us - (ep_total % ONE_SEC_US);
        }
        s_pps_state = TIME_PPS_STATE_DISABLED;
        s_pps_locked = false;
        s_dt_avg_q10 = ONE_SEC_Q10;
        s_last_residual_us = 0;
        s_need_rtc_phase_sync = false;
        portEXIT_CRITICAL(&s_time_lock);

        ESP_LOGI(TAG_TIME, "DS3231 1-PPS mode DISABLED by user -> free-running ESP32 clock, GPIO %d released",
                 s_pps_gpio);
        return ESP_OK;
    }

    /* Enable 1-PPS */
    if (!s_rtc_initialized || (int)PIN_RTC_PPS < 0) {
        s_pps_state = TIME_PPS_STATE_DISABLED;
        ESP_LOGW(TAG_TIME, "Cannot enable 1-PPS: DS3231 not initialized or PIN_RTC_PPS < 0");
        return ESP_ERR_INVALID_STATE;
    }

    if (s_pps_state == TIME_PPS_STATE_ACTIVE || s_pps_state == TIME_PPS_STATE_DETECTING) {
        return ESP_OK;
    }

    start_pps_auto_detect();
    ESP_LOGI(TAG_TIME, "DS3231 1-PPS mode ENABLED by user -> auto-detecting on GPIO %d", s_pps_gpio);
    return ESP_OK;
}

bool TimeManager_IsPpsPinClaimed(int gpio_num) {
    if (gpio_num < 0 || s_pps_gpio < 0 || gpio_num != s_pps_gpio) {
        return false;
    }
    time_pps_state_t st = s_pps_state;
    return (st == TIME_PPS_STATE_DETECTING || st == TIME_PPS_STATE_ACTIVE);
}

void TimeManager_GetCalibInfo(time_calib_info_t *out_info) {
    if (out_info == NULL) {
        return;
    }
    memset(out_info, 0, sizeof(*out_info));

    uint32_t dt_q10 = ONE_SEC_Q10;
    portENTER_CRITICAL(&s_time_lock);
    out_info->state = s_pps_state;
    out_info->pps_gpio = s_pps_gpio;
    out_info->locked = s_pps_locked;
    out_info->pulse_count = s_pps_pulse_count;
    out_info->last_residual_us = s_last_residual_us;
    out_info->glitch_count = s_pps_glitch_count;
    dt_q10 = s_dt_avg_q10;
    portEXIT_CRITICAL(&s_time_lock);

    out_info->dt_avg_us = (double)dt_q10 / 1024.0;
    out_info->drift_ppm = out_info->dt_avg_us - ONE_SEC_US_D;
}
