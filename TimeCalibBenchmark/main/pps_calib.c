#include "pps_calib.h"
#include "scope_probe.h"
#include "sdkconfig.h"

#include <float.h>
#include <math.h>
#include <string.h>

#include "esp_attr.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"

#define TAG "PPS_CALIB"

#define PPS_QUEUE_DEPTH      8
#define PPS_MIN_SPACING_US   500000LL /* Reject spurious glitches < 500 ms */
#define ONE_SEC_US           1000000LL
#define ONE_SEC_US_D         1000000.0
#define DS3231_SPEC_PPM      2.0

typedef struct {
    // Configuration
    gpio_num_t pps_gpio;
    double ema_alpha;
    uint32_t fs1_hz;
    uint32_t fs2_hz;

    // ISR -> Task queue & counters
    QueueHandle_t pps_queue;
    volatile int64_t last_isr_us;
    volatile uint32_t glitch_count;
    volatile uint32_t queue_drop_count;

    // Disciplined clock state (protected by spinlock)
    portMUX_TYPE lock;
    bool has_baseline;
    bool is_locked;
    uint64_t t_sec;
    int64_t t_esp_0;
    int64_t t_esp_prev;
    double dt_avg_us;

    // Cumulative benchmark statistics
    uint32_t n_intervals;
    uint32_t residual_count;
    int64_t last_cum_err_us;
    double min_inst_drift_ppm;
    double max_inst_drift_ppm;
    double sum_abs_residual_us;
    double sum_sq_residual_us;
    double peak_jitter_us;
    double signed_peak_residual_us;
    float temp_min_c;
    float temp_max_c;
    bool temp_seen;
} pps_calib_ctx_t;

static pps_calib_ctx_t s_ctx = {
    .lock = portMUX_INITIALIZER_UNLOCKED,
};

static void IRAM_ATTR pps_gpio_isr_handler(void *arg) {
    (void)arg;
#if CONFIG_BENCH_ENABLE_SCOPE_PROBES
    scope_probe_isr_enter();
#endif
    // Capture esp_timer immediately on ISR entry for minimal jitter
    int64_t now_us = esp_timer_get_time();

    int64_t prev = s_ctx.last_isr_us;
    if (prev != 0 && (now_us - prev) < PPS_MIN_SPACING_US) {
        s_ctx.glitch_count++;
#if CONFIG_BENCH_ENABLE_SCOPE_PROBES
        scope_probe_isr_exit();
#endif
        return;
    }
    s_ctx.last_isr_us = now_us;

    BaseType_t high_task_wakeup = pdFALSE;
    if (xQueueSendFromISR(s_ctx.pps_queue, &now_us, &high_task_wakeup) != pdTRUE) {
        s_ctx.queue_drop_count++;
    }
#if CONFIG_BENCH_ENABLE_SCOPE_PROBES
    scope_probe_isr_exit();
#endif
    if (high_task_wakeup == pdTRUE) {
        portYIELD_FROM_ISR();
    }
}

esp_err_t pps_calib_init(const pps_calib_config_t *cfg) {
    if (cfg == NULL) {
        return ESP_ERR_INVALID_ARG;
    }

    memset(&s_ctx, 0, sizeof(s_ctx));
    portMUX_TYPE init_lock = portMUX_INITIALIZER_UNLOCKED;
    s_ctx.lock = init_lock;
    s_ctx.pps_gpio = cfg->pps_gpio;
    s_ctx.ema_alpha = (cfg->ema_alpha > 0.0 && cfg->ema_alpha <= 1.0)
                          ? cfg->ema_alpha
                          : 0.2;
    s_ctx.t_sec = cfg->initial_epoch_s;
    s_ctx.fs1_hz = (cfg->fs1_hz > 0) ? cfg->fs1_hz : 1000U;
    s_ctx.fs2_hz = (cfg->fs2_hz > 0) ? cfg->fs2_hz : 10000U;
    s_ctx.dt_avg_us = ONE_SEC_US_D;
    s_ctx.min_inst_drift_ppm = DBL_MAX;
    s_ctx.max_inst_drift_ppm = -DBL_MAX;
    s_ctx.temp_min_c = 1000.0f;
    s_ctx.temp_max_c = -1000.0f;

    s_ctx.pps_queue = xQueueCreate(PPS_QUEUE_DEPTH, sizeof(int64_t));
    if (s_ctx.pps_queue == NULL) {
        ESP_LOGE(TAG, "Failed to create PPS queue");
        return ESP_ERR_NO_MEM;
    }

    // DS3231 INT/SQW is open-drain -> internal pull-up is essential if no external pull-up exists
    gpio_config_t io_conf = {
        .pin_bit_mask = (1ULL << cfg->pps_gpio),
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_NEGEDGE,
    };

    esp_err_t err = gpio_config(&io_conf);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "gpio_config failed for GPIO %d: %s",
                 (int)cfg->pps_gpio, esp_err_to_name(err));
        return err;
    }

    err = gpio_install_isr_service(ESP_INTR_FLAG_IRAM);
    if (err != ESP_OK && err != ESP_ERR_INVALID_STATE) {
        ESP_LOGE(TAG, "gpio_install_isr_service failed: %s", esp_err_to_name(err));
        return err;
    }

    err = gpio_isr_handler_add(cfg->pps_gpio, pps_gpio_isr_handler, NULL);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "gpio_isr_handler_add failed: %s", esp_err_to_name(err));
        return err;
    }

    ESP_LOGI(TAG, "1-PPS interrupt armed on GPIO %d (falling edge, pull-up enabled, EMA alpha=%.3f)",
             (int)cfg->pps_gpio, s_ctx.ema_alpha);
    return ESP_OK;
}

esp_err_t pps_calib_wait_next_interval(pps_sample_record_t *out_record,
                                       float ds3231_temp_c,
                                       uint32_t timeout_ms) {
    if (out_record == NULL || s_ctx.pps_queue == NULL) {
        return ESP_ERR_INVALID_ARG;
    }

    int64_t t_now_us = 0;
    if (xQueueReceive(s_ctx.pps_queue, &t_now_us, pdMS_TO_TICKS(timeout_ms)) != pdTRUE) {
        return ESP_ERR_TIMEOUT;
    }

    // Pulse k = 0: establish baseline t_esp[0]
    if (!s_ctx.has_baseline) {
        portENTER_CRITICAL(&s_ctx.lock);
        s_ctx.has_baseline = true;
        s_ctx.t_esp_0 = t_now_us;
        s_ctx.t_esp_prev = t_now_us;
        portEXIT_CRITICAL(&s_ctx.lock);
        out_record->t_esp_us = t_now_us;
        return ESP_ERR_NOT_FINISHED;
    }

    // Pulse k >= 1
    int64_t dt_us = t_now_us - s_ctx.t_esp_prev;
    uint32_t k = s_ctx.n_intervals + 1U;

    // Method 1: Free-running ESP32 XO error vs DS3231 1-PPS reference
    int64_t t_ref_us = (int64_t)k * ONE_SEC_US;
    int64_t t_esp_elapsed_us = t_now_us - s_ctx.t_esp_0;
    int64_t cum_err_esp_us = t_esp_elapsed_us - t_ref_us;
    double avg_drift_ppm = (double)cum_err_esp_us / (double)k;
    double inst_drift_ppm = (double)(dt_us - ONE_SEC_US);

    // Method 2: Disciplined 1-PPS clock residual error e_k BEFORE updating dt_avg
    double residual_pps_us = 0.0;
    bool residual_valid = false;
    double new_dt_avg = s_ctx.dt_avg_us;

    if (!s_ctx.is_locked) {
        // First full interval (k = 1): seed dt_avg directly from measured dt_1
        new_dt_avg = (double)dt_us;
        residual_valid = false;
        residual_pps_us = 0.0;
    } else {
        // t_PPS(t_pps[k+1]) - (T_sec + 1) * 1e6
        // = ((dt_us / dt_avg_us) - 1.0) * 1e6
        residual_pps_us = (((double)dt_us / s_ctx.dt_avg_us) - 1.0) * ONE_SEC_US_D;
        residual_valid = true;

        // EMA update: dt_avg = (1 - alpha) * dt_avg + alpha * dt_k
        new_dt_avg = (1.0 - s_ctx.ema_alpha) * s_ctx.dt_avg_us +
                     s_ctx.ema_alpha * (double)dt_us;
    }

    // Commit disciplined clock state atomically for concurrent readers
    uint64_t new_t_sec = 0;
    portENTER_CRITICAL(&s_ctx.lock);
    s_ctx.t_sec++;
    new_t_sec = s_ctx.t_sec;
    s_ctx.t_esp_prev = t_now_us;
    s_ctx.dt_avg_us = new_dt_avg;
    s_ctx.is_locked = true;
    portEXIT_CRITICAL(&s_ctx.lock);

    // Update cumulative statistics
    s_ctx.n_intervals = k;
    s_ctx.last_cum_err_us = cum_err_esp_us;
    if (inst_drift_ppm < s_ctx.min_inst_drift_ppm) {
        s_ctx.min_inst_drift_ppm = inst_drift_ppm;
    }
    if (inst_drift_ppm > s_ctx.max_inst_drift_ppm) {
        s_ctx.max_inst_drift_ppm = inst_drift_ppm;
    }

    if (residual_valid) {
        double abs_e = fabs(residual_pps_us);
        s_ctx.residual_count++;
        s_ctx.sum_abs_residual_us += abs_e;
        s_ctx.sum_sq_residual_us += residual_pps_us * residual_pps_us;
        if (abs_e > s_ctx.peak_jitter_us) {
            s_ctx.peak_jitter_us = abs_e;
            s_ctx.signed_peak_residual_us = residual_pps_us;
        }
    }

    if (!isnan(ds3231_temp_c)) {
        if (!s_ctx.temp_seen || ds3231_temp_c < s_ctx.temp_min_c) {
            s_ctx.temp_min_c = ds3231_temp_c;
        }
        if (!s_ctx.temp_seen || ds3231_temp_c > s_ctx.temp_max_c) {
            s_ctx.temp_max_c = ds3231_temp_c;
        }
        s_ctx.temp_seen = true;
    }

    // Populate output sample record
    out_record->n_sec = k;
    out_record->t_esp_us = t_now_us;
    out_record->dt_us = dt_us;
    out_record->inst_drift_ppm = inst_drift_ppm;
    out_record->avg_drift_ppm = avg_drift_ppm;
    out_record->cum_err_esp_us = cum_err_esp_us;
    out_record->dt_avg_us = new_dt_avg;
    out_record->residual_pps_us = residual_pps_us;
    out_record->residual_valid = residual_valid;
    out_record->locked_epoch_us = new_t_sec * (uint64_t)ONE_SEC_US;
    out_record->ds3231_temp_c = ds3231_temp_c;

    return ESP_OK;
}

bool pps_calib_get_time_us(uint64_t *out_time_us) {
    if (out_time_us == NULL) {
        return false;
    }

    uint64_t base_sec = 0;
    int64_t last_pps_us = 0;
    double dt_avg = ONE_SEC_US_D;
    bool locked = false;

    portENTER_CRITICAL(&s_ctx.lock);
    base_sec = s_ctx.t_sec;
    last_pps_us = s_ctx.t_esp_prev;
    dt_avg = s_ctx.dt_avg_us;
    locked = s_ctx.is_locked;
    portEXIT_CRITICAL(&s_ctx.lock);

    if (!locked || dt_avg <= 0.0) {
        *out_time_us = (uint64_t)esp_timer_get_time();
        return false;
    }

    int64_t now_us = esp_timer_get_time();
    double elapsed_us = (double)(now_us - last_pps_us);
    if (elapsed_us < 0.0) {
        elapsed_us = 0.0;
    }

    double frac_us = (elapsed_us / dt_avg) * ONE_SEC_US_D;
    *out_time_us = (base_sec * (uint64_t)ONE_SEC_US) + (uint64_t)llround(frac_us);
    return true;
}

void pps_calib_get_summary(pps_benchmark_summary_t *out_summary) {
    if (out_summary == NULL) {
        return;
    }
    memset(out_summary, 0, sizeof(*out_summary));

    uint32_t n = s_ctx.n_intervals;
    out_summary->total_intervals = n;
    out_summary->residual_count = s_ctx.residual_count;
    out_summary->t_ref_us = (int64_t)n * ONE_SEC_US;
    out_summary->t_esp_elapsed_us = out_summary->t_ref_us + s_ctx.last_cum_err_us;
    out_summary->cum_err_esp_us = s_ctx.last_cum_err_us;
    out_summary->avg_drift_ppm = (n > 0) ? ((double)s_ctx.last_cum_err_us / (double)n) : 0.0;
    out_summary->min_inst_drift_ppm = (n > 0) ? s_ctx.min_inst_drift_ppm : 0.0;
    out_summary->max_inst_drift_ppm = (n > 0) ? s_ctx.max_inst_drift_ppm : 0.0;
    out_summary->dt_avg_final_us = s_ctx.dt_avg_us;

    if (s_ctx.residual_count > 0) {
        out_summary->mae_us = s_ctx.sum_abs_residual_us / (double)s_ctx.residual_count;
        out_summary->rmse_us = sqrt(s_ctx.sum_sq_residual_us / (double)s_ctx.residual_count);
        out_summary->peak_jitter_us = s_ctx.peak_jitter_us;
        out_summary->signed_peak_residual_us = s_ctx.signed_peak_residual_us;
    }

    double abs_cum_err = fabs((double)s_ctx.last_cum_err_us);
    out_summary->sample_slip_fs1 = (abs_cum_err / ONE_SEC_US_D) * (double)s_ctx.fs1_hz;
    out_summary->sample_slip_fs2 = (abs_cum_err / ONE_SEC_US_D) * (double)s_ctx.fs2_hz;

    if (out_summary->peak_jitter_us > 1e-6) {
        out_summary->improvement_ratio_internal = abs_cum_err / out_summary->peak_jitter_us;
    }
    out_summary->improvement_ratio_utc = fabs(out_summary->avg_drift_ppm) / DS3231_SPEC_PPM;

    if (s_ctx.temp_seen) {
        out_summary->temp_min_c = s_ctx.temp_min_c;
        out_summary->temp_max_c = s_ctx.temp_max_c;
    }
    out_summary->glitch_count = s_ctx.glitch_count;
    out_summary->queue_drop_count = s_ctx.queue_drop_count;
}
