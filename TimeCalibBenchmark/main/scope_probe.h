#ifndef SCOPE_PROBE_H
#define SCOPE_PROBE_H

#include <stdbool.h>
#include <stdint.h>

#include "driver/gpio.h"
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    gpio_num_t free_gpio; /*!< Output 1 Hz square wave: ESP32 free-running XO (NO 1-PPS), -1 to disable */
    gpio_num_t disc_gpio; /*!< Output 1 Hz square wave: ESP32 1-PPS disciplined GPTimer, -1 to disable */
    gpio_num_t isr_gpio;  /*!< Output pulse: HIGH during 1-PPS GPIO ISR (latency/jitter), -1 to disable */
} scope_probe_config_t;

/**
 * @brief Initialize oscilloscope output GPIOs and dual 10 MHz IRAM-safe GPTimers.
 */
esp_err_t scope_probe_init(const scope_probe_config_t *cfg);

/**
 * @brief Pull ISR-latency probe GPIO HIGH on entry to 1-PPS ISR (IRAM-safe, direct register write).
 */
void scope_probe_isr_enter(void);

/**
 * @brief Pull ISR-latency probe GPIO LOW on exit from 1-PPS ISR (IRAM-safe, direct register write).
 */
void scope_probe_isr_exit(void);

/**
 * @brief Start both 1 Hz GPTimers phase-aligned to baseline pulse k=0 (t_k0_esp_us).
 *        Must be called once from task context right after pulse k=0 is received.
 */
esp_err_t scope_probe_start_aligned(int64_t t_k0_esp_us);

/**
 * @brief Update the 1-PPS disciplined GPTimer (disc_gpio) period using EMA dt_avg_us
 *        and closed-loop phase error against the latest 1-PPS edge t_pps_esp_us.
 *        Does NOT touch the free-running GPTimer (free_gpio).
 *
 * @param dt_avg_us Current EMA estimate of 1 true second in ESP32 microseconds.
 * @param t_pps_esp_us esp_timer_get_time() captured at the latest 1-PPS falling edge.
 * @param out_disc_phase_err_us Optional output: measured phase error (disc_fall - pps) in us.
 */
void scope_probe_update_disciplined(double dt_avg_us, int64_t t_pps_esp_us,
                                    double *out_disc_phase_err_us);

#ifdef __cplusplus
}
#endif

#endif /* SCOPE_PROBE_H */
