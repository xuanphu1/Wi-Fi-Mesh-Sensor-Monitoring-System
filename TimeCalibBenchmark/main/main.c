#include <inttypes.h>
#include <math.h>
#include <stdio.h>
#include <time.h>

#include "driver/gpio.h"
#include "esp_err.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "sdkconfig.h"

#include "ds3231_hal.h"
#include "pps_calib.h"
#include "scope_probe.h"

#define TAG "TIME_BENCH"

static void enable_board_power_rail_if_configured(void) {
#if CONFIG_BENCH_ENABLE_3V3_RAIL
    gpio_config_t io_conf = {
        .pin_bit_mask = (1ULL << CONFIG_BENCH_POWER_3V3_GPIO),
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    ESP_ERROR_CHECK(gpio_config(&io_conf));
    gpio_set_level((gpio_num_t)CONFIG_BENCH_POWER_3V3_GPIO, 1);
    ESP_LOGI(TAG, "Enabled 3V3 peripheral rail on GPIO %d", CONFIG_BENCH_POWER_3V3_GPIO);
    // Allow DS3231 VCC to stabilize before I2C access
    vTaskDelay(pdMS_TO_TICKS(150));
#endif
}

static void print_summary_report(const char *title, const pps_benchmark_summary_t *s) {
    double err_1h_ms = fabs(s->avg_drift_ppm) * 3.6;       // ppm * 3600s / 1000
    double err_24h_s = fabs(s->avg_drift_ppm) * 86400.0 / 1e6;
    double ds_1h_ms = 2.0 * 3.6;                           // 7.2 ms for +/-2 ppm
    double ds_24h_s = 2.0 * 86400.0 / 1e6;                 // 0.1728 s
    double slip_1h_fs1 = (err_1h_ms / 1000.0) * (double)CONFIG_BENCH_SAMPLE_RATE_1_HZ;
    double slip_1h_fs2 = (err_1h_ms / 1000.0) * (double)CONFIG_BENCH_SAMPLE_RATE_2_HZ;

    printf("\n");
    printf("===========================================================================\n");
    printf("  %s (N = %" PRIu32 " s)\n", title, s->total_intervals);
    printf("===========================================================================\n");
    printf("  [1] ESP32 FREE-RUNNING CLOCK (XO 40 MHz, NO DS3231 LOCK)\n");
    printf("      T_ref (DS3231)         : %" PRId64 " us\n", s->t_ref_us);
    printf("      T_esp (esp_timer)      : %" PRId64 " us\n", s->t_esp_elapsed_us);
    printf("      Accumulated Error      : %+" PRId64 " us (%+.3f ms)\n",
           s->cum_err_esp_us, (double)s->cum_err_esp_us / 1000.0);
    printf("      Average Drift          : %+.3f ppm (Inst min/max: %+.1f / %+.1f ppm)\n",
           s->avg_drift_ppm, s->min_inst_drift_ppm, s->max_inst_drift_ppm);
    printf("      Sample Slip @ %5d Hz : %.2f samples\n",
           CONFIG_BENCH_SAMPLE_RATE_1_HZ, s->sample_slip_fs1);
    printf("      Sample Slip @ %5d Hz : %.2f samples\n",
           CONFIG_BENCH_SAMPLE_RATE_2_HZ, s->sample_slip_fs2);
    printf("---------------------------------------------------------------------------\n");
    printf("  [2] ESP32 + DS3231 1-PPS DISCIPLINED CLOCK (GPIO %d, EMA alpha=%.3f)\n",
           CONFIG_BENCH_PPS_GPIO, (double)CONFIG_BENCH_EMA_ALPHA_PERMILLE / 1000.0);
    printf("      Final dt_avg           : %.3f us\n", s->dt_avg_final_us);
    printf("      Residual Samples (e_k) : %" PRIu32 "\n", s->residual_count);
    printf("      MAE  (Mean Abs Error)  : %.3f us\n", s->mae_us);
    printf("      RMSE (RMS Jitter)      : %.3f us\n", s->rmse_us);
    printf("      Peak Jitter max|e_k|   : %.3f us (signed peak: %+.3f us)\n",
           s->peak_jitter_us, s->signed_peak_residual_us);
    printf("---------------------------------------------------------------------------\n");
    printf("  [3] IMPROVEMENT & EXTRAPOLATION FOR REPORT TABLE\n");
    printf("      Internal Drift Reduction: %.1fx  (|DeltaT_ESP| / max|e_k|)\n",
           s->improvement_ratio_internal);
    printf("      UTC Drift Reduction     : %.2fx  (|Drift_ESP| / 2.0 ppm TCXO spec)\n",
           s->improvement_ratio_utc);
    printf("      Extrapolated 1-hour Err : ESP32 = %.2f ms  vs  DS3231 <= %.2f ms (UTC) / %.1f us (local)\n",
           err_1h_ms, ds_1h_ms, s->peak_jitter_us);
    printf("      Extrapolated 24-hr Err  : ESP32 = %.3f s   vs  DS3231 <= %.4f s (UTC)\n",
           err_24h_s, ds_24h_s);
    printf("      1-hour Sample Slip      : @%dHz = %.1f samples | @%dHz = %.1f samples\n",
           CONFIG_BENCH_SAMPLE_RATE_1_HZ, slip_1h_fs1,
           CONFIG_BENCH_SAMPLE_RATE_2_HZ, slip_1h_fs2);
    printf("      DS3231 Temp Range       : %.2f C .. %.2f C (delta = %.2f C)\n",
           s->temp_min_c, s->temp_max_c, s->temp_max_c - s->temp_min_c);
    printf("      Health Counters         : glitches=%" PRIu32 ", queue_drops=%" PRIu32 "\n",
           s->glitch_count, s->queue_drop_count);
    printf("===========================================================================\n\n");
}

void app_main(void) {
    printf("\n\n");
    printf("***************************************************************************\n");
    printf("*   ESP32 CLOCK vs DS3231 1-PPS (GPIO %d) CALIBRATION BENCHMARK           *\n",
           CONFIG_BENCH_PPS_GPIO);
    printf("***************************************************************************\n");

    enable_board_power_rail_if_configured();

    // 1. Initialize DS3231 over I2C
    ds3231_hal_config_t i2c_cfg = {
        .port = (i2c_port_t)CONFIG_BENCH_I2C_PORT,
        .sda_gpio = (gpio_num_t)CONFIG_BENCH_I2C_SDA_GPIO,
        .scl_gpio = (gpio_num_t)CONFIG_BENCH_I2C_SCL_GPIO,
        .clk_speed_hz = CONFIG_BENCH_I2C_FREQ_HZ,
    };

    esp_err_t err = ds3231_hal_init(&i2c_cfg);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Cannot continue without DS3231 on I2C%d (SDA=%d, SCL=%d). Check wiring/power!",
                 CONFIG_BENCH_I2C_PORT, CONFIG_BENCH_I2C_SDA_GPIO, CONFIG_BENCH_I2C_SCL_GPIO);
        while (1) {
            vTaskDelay(pdMS_TO_TICKS(2000));
        }
    }

    bool osf = false;
    if (ds3231_hal_get_osf(&osf) == ESP_OK && osf) {
        ESP_LOGW(TAG, "DS3231 Oscillator Stop Flag (OSF) was set (battery removed/new IC). Clearing...");
        ds3231_hal_clear_osf();
    }

    uint8_t ctrl_reg = 0;
    ESP_ERROR_CHECK(ds3231_hal_enable_1hz_sqw(&ctrl_reg));

    struct tm rtc_tm = {0};
    uint64_t initial_epoch_s = 1000ULL;
    if (ds3231_hal_get_time(&rtc_tm) == ESP_OK) {
        ESP_LOGI(TAG, "DS3231 Time: %04d-%02d-%02d %02d:%02d:%02d",
                 rtc_tm.tm_year + 1900, rtc_tm.tm_mon + 1, rtc_tm.tm_mday,
                 rtc_tm.tm_hour, rtc_tm.tm_min, rtc_tm.tm_sec);
        time_t ep = mktime(&rtc_tm);
        if (ep > 1000000000) {
            initial_epoch_s = (uint64_t)ep;
        }
    }

    float init_temp = 0.0f;
    if (ds3231_hal_get_temp_c(&init_temp) == ESP_OK) {
        ESP_LOGI(TAG, "DS3231 TCXO Temp: %.2f C", init_temp);
    }

#if CONFIG_BENCH_ENABLE_SCOPE_PROBES
    scope_probe_config_t scope_cfg = {
        .free_gpio = (gpio_num_t)CONFIG_BENCH_SCOPE_FREE_GPIO,
        .disc_gpio = (gpio_num_t)CONFIG_BENCH_SCOPE_DISC_GPIO,
        .isr_gpio = (gpio_num_t)5,
    };
    ESP_ERROR_CHECK(scope_probe_init(&scope_cfg));
    printf("---------------------------------------------------------------------------\n");
    printf("  OSCILLOSCOPE PROBE MAP (Trigger: CH1 = GPIO %d Falling Edge @ 1.6V)\n",
           CONFIG_BENCH_PPS_GPIO);
    printf("    CH1 (Ref)    : GPIO %-2d  (DS3231 1-PPS TCXO 1.000 Hz)\n", CONFIG_BENCH_PPS_GPIO);
    printf("    CH2 (1-PPS)  : GPIO %-2d  (ESP32 Disciplined 10MHz GPTimer — LOCKED)\n", CONFIG_BENCH_SCOPE_DISC_GPIO);
    printf("    CH3 (No-PPS) : GPIO %-2d  (ESP32 Free-Running XO GPTimer — DRIFTS)\n", CONFIG_BENCH_SCOPE_FREE_GPIO);
    printf("    CH4 (ISR)    : GPIO %-2d  (1-PPS ISR Latency/Jitter Pulse)\n", 5);
    printf("---------------------------------------------------------------------------\n");
#endif

    // 2. Arm 1-PPS falling-edge interrupt on GPIO 26
    pps_calib_config_t pps_cfg = {
        .pps_gpio = (gpio_num_t)CONFIG_BENCH_PPS_GPIO,
        .ema_alpha = (double)CONFIG_BENCH_EMA_ALPHA_PERMILLE / 1000.0,
        .initial_epoch_s = initial_epoch_s,
        .fs1_hz = CONFIG_BENCH_SAMPLE_RATE_1_HZ,
        .fs2_hz = CONFIG_BENCH_SAMPLE_RATE_2_HZ,
    };
    ESP_ERROR_CHECK(pps_calib_init(&pps_cfg));

    printf("\nBenchmark Config: Duration=%d s (0=forever), SummaryInterval=%d s, Alpha=%.3f\n",
           CONFIG_BENCH_DURATION_SEC,
           CONFIG_BENCH_SUMMARY_INTERVAL_SEC,
           pps_cfg.ema_alpha);
    printf("Waiting for first 1-PPS falling edge on GPIO %d...\n", CONFIG_BENCH_PPS_GPIO);
    printf("CSV,N_s,dt_us,inst_drift_ppm,avg_drift_ppm,cum_err_esp_us,dt_avg_us,residual_pps_us,ds3231_temp_c\n");

    uint32_t timeout_streak = 0;
    bool final_report_printed = false;
    float last_temp_c = init_temp;

    while (1) {
        pps_sample_record_t rec = {0};
        err = pps_calib_wait_next_interval(&rec, last_temp_c, 3000);

        if (err == ESP_ERR_TIMEOUT) {
            timeout_streak++;
            ESP_LOGW(TAG,
                     "No 1-PPS pulse on GPIO %d for 3s (#%" PRIu32
                     "). Check wire: DS3231 INT/SQW -> GPIO %d (CTRL=0x%02X, GPIO level=%d)",
                     CONFIG_BENCH_PPS_GPIO, timeout_streak, CONFIG_BENCH_PPS_GPIO,
                     ctrl_reg, gpio_get_level((gpio_num_t)CONFIG_BENCH_PPS_GPIO));
            continue;
        }

        timeout_streak = 0;

        if (err == ESP_ERR_NOT_FINISHED) {
#if CONFIG_BENCH_ENABLE_SCOPE_PROBES
            ESP_ERROR_CHECK(scope_probe_start_aligned(rec.t_esp_us));
#endif
            ESP_LOGI(TAG, "Baseline pulse k=0 captured! Measurement started...");
            continue;
        }

        if (err != ESP_OK) {
            ESP_LOGE(TAG, "pps_calib_wait_next_interval error: %s", esp_err_to_name(err));
            continue;
        }

#if CONFIG_BENCH_ENABLE_SCOPE_PROBES
        double disc_phase_err_us = 0.0;
        scope_probe_update_disciplined(rec.dt_avg_us, rec.t_esp_us, &disc_phase_err_us);
        (void)disc_phase_err_us;
#endif

        // Refresh DS3231 internal TCXO temperature every 5s (well away from next PPS edge)
        if ((rec.n_sec % 5U) == 0) {
            float t_now = NAN;
            if (ds3231_hal_get_temp_c(&t_now) == ESP_OK) {
                last_temp_c = t_now;
                rec.ds3231_temp_c = t_now;
            }
        }

        // Emit machine-parseable CSV line (1 line per second)
        printf("CSV,%" PRIu32 ",%" PRId64 ",%.2f,%.3f,%" PRId64 ",%.3f,%.3f,%.2f\n",
               rec.n_sec,
               rec.dt_us,
               rec.inst_drift_ppm,
               rec.avg_drift_ppm,
               rec.cum_err_esp_us,
               rec.dt_avg_us,
               rec.residual_pps_us,
               isnan(rec.ds3231_temp_c) ? 0.0f : rec.ds3231_temp_c);

        // Print periodic intermediate summary
        if (CONFIG_BENCH_SUMMARY_INTERVAL_SEC > 0 &&
            (rec.n_sec % (uint32_t)CONFIG_BENCH_SUMMARY_INTERVAL_SEC) == 0 &&
            (CONFIG_BENCH_DURATION_SEC == 0 || rec.n_sec < (uint32_t)CONFIG_BENCH_DURATION_SEC)) {
            pps_benchmark_summary_t summary;
            pps_calib_get_summary(&summary);
            print_summary_report("INTERMEDIATE BENCHMARK SUMMARY", &summary);
        }

        // Print final report once target duration is reached
        if (CONFIG_BENCH_DURATION_SEC > 0 &&
            rec.n_sec >= (uint32_t)CONFIG_BENCH_DURATION_SEC &&
            !final_report_printed) {
            pps_benchmark_summary_t summary;
            pps_calib_get_summary(&summary);
            print_summary_report("FINAL BENCHMARK REPORT", &summary);
            printf("INFO: Target duration (%d s) reached. Continuing CSV stream (press Ctrl+] to stop)...\n",
                   CONFIG_BENCH_DURATION_SEC);
            final_report_printed = true;
        }
    }
}
