#ifndef PPS_CALIB_H
#define PPS_CALIB_H

#include <stdbool.h>
#include <stdint.h>

#include "driver/gpio.h"
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    gpio_num_t pps_gpio;
    double ema_alpha;         /*!< EMA smoothing factor (0.01 .. 1.0), e.g. 0.2 */
    uint64_t initial_epoch_s; /*!< Starting reference second T_sec (from DS3231 or fallback) */
    uint32_t fs1_hz;          /*!< Sampling rate #1 for sample-slip calculation (e.g. 1000 Hz) */
    uint32_t fs2_hz;          /*!< Sampling rate #2 for sample-slip calculation (e.g. 10000 Hz) */
} pps_calib_config_t;

typedef struct {
    uint32_t n_sec;            /*!< Interval index k = 1, 2, ..., N */
    int64_t t_esp_us;          /*!< Raw esp_timer_get_time() captured in ISR at pulse k */
    int64_t dt_us;             /*!< Measured 1-second interval t_esp[k] - t_esp[k-1] (us) */
    double inst_drift_ppm;     /*!< Instantaneous drift at pulse k: (dt_k - 1e6) ppm */
    double avg_drift_ppm;      /*!< Cumulative average drift: Delta_T_ESP(k) / k (ppm) */
    int64_t cum_err_esp_us;    /*!< Cumulative ESP32 error: (t_esp[k] - t_esp[0]) - k*1e6 (us) */
    double dt_avg_us;          /*!< Filtered EMA 1-second length AFTER updating at pulse k (us) */
    double residual_pps_us;    /*!< Prediction residual error e_k BEFORE updating at pulse k (us) */
    bool residual_valid;       /*!< False at k=1 (dt_avg initialization), true for k >= 2 */
    uint64_t locked_epoch_us;  /*!< Disciplined timestamp at pulse k (us) */
    float ds3231_temp_c;       /*!< DS3231 TCXO temperature (C) */
} pps_sample_record_t;

typedef struct {
    uint32_t total_intervals;          /*!< Total 1-PPS intervals measured (N) */
    uint32_t residual_count;           /*!< Number of residual error samples e_k (N - 1) */
    int64_t t_ref_us;                  /*!< Reference elapsed time N * 1,000,000 us */
    int64_t t_esp_elapsed_us;          /*!< ESP32 elapsed time t_esp[N] - t_esp[0] us */
    int64_t cum_err_esp_us;            /*!< Delta_T_ESP(N) = T_esp - T_ref (us) */
    double avg_drift_ppm;              /*!< Drift_ppm = Delta_T_ESP(N) / N */
    double min_inst_drift_ppm;         /*!< Minimum instantaneous drift observed (ppm) */
    double max_inst_drift_ppm;         /*!< Maximum instantaneous drift observed (ppm) */
    double dt_avg_final_us;            /*!< Final EMA estimate of ESP32 1-second duration (us) */
    double mae_us;                     /*!< Mean Absolute Residual Error MAE (us) */
    double rmse_us;                    /*!< Root Mean Square Residual Error RMSE (us) */
    double peak_jitter_us;             /*!< Peak absolute residual error max|e_k| (us) */
    double signed_peak_residual_us;    /*!< Signed value of peak residual error (us) */
    double sample_slip_fs1;            /*!< Sample slip at fs1_hz */
    double sample_slip_fs2;            /*!< Sample slip at fs2_hz */
    double improvement_ratio_internal; /*!< |Delta_T_ESP(N)| / max|e_k| */
    double improvement_ratio_utc;      /*!< |Drift_ppm| / 2.0 (vs DS3231 +/-2 ppm spec) */
    float temp_min_c;                  /*!< Minimum DS3231 temperature during test (C) */
    float temp_max_c;                  /*!< Maximum DS3231 temperature during test (C) */
    uint32_t glitch_count;             /*!< Rejected spurious edges (< 500 ms spacing) */
    uint32_t queue_drop_count;         /*!< ISR queue overflow count (should be 0) */
} pps_benchmark_summary_t;

/**
 * @brief Initialize 1-PPS GPIO falling-edge interrupt and calibration engine.
 */
esp_err_t pps_calib_init(const pps_calib_config_t *cfg);

/**
 * @brief Wait for the next 1-PPS pulse and compute Method 1 & Method 2 metrics.
 *
 * @param[out] out_record Filled with metrics for interval k >= 1.
 * @param[in]  ds3231_temp_c Current DS3231 temperature to log alongside this interval.
 * @param[in]  timeout_ms Maximum wait time for next 1-PPS edge.
 * @return
 *      - ESP_OK if a valid interval (k >= 1) was processed and written to out_record
 *      - ESP_ERR_NOT_FINISHED for the very first pulse (k = 0, sets baseline t_esp[0])
 *      - ESP_ERR_TIMEOUT if no PPS pulse arrived within timeout_ms
 */
esp_err_t pps_calib_wait_next_interval(pps_sample_record_t *out_record,
                                       float ds3231_temp_c,
                                       uint32_t timeout_ms);

/**
 * @brief Get current disciplined microsecond timestamp t_PPS (thread-safe).
 *
 * Computes:
 *   t_PPS = T_sec * 1e6 + ((now - t_pps[k]) / dt_avg) * 1e6
 *
 * @param[out] out_time_us Disciplined timestamp in microseconds.
 * @return true if locked to at least 1 full PPS interval, false otherwise.
 */
bool pps_calib_get_time_us(uint64_t *out_time_us);

/**
 * @brief Snapshot current cumulative benchmark summary statistics.
 */
void pps_calib_get_summary(pps_benchmark_summary_t *out_summary);

#ifdef __cplusplus
}
#endif

#endif /* PPS_CALIB_H */
