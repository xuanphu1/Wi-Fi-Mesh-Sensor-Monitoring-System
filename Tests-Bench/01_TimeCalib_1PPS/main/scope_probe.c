#include "scope_probe.h"

#include <math.h>
#include <stdlib.h>

#include "driver/gptimer.h"
#include "esp_attr.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "hal/gpio_ll.h"
#include "soc/gpio_struct.h"

#define TAG "SCOPE_PROBE"

#define SCOPE_GPTIMER_RES_HZ       10000000ULL /* 10 MHz => 0.1 us/tick */
#define SCOPE_HALF_SEC_TICKS       5000000ULL  /* 0.500000 s nominal half-period */
#define SCOPE_MIN_HALF_TICKS       4900000ULL  /* Safety clamp: -2% */
#define SCOPE_MAX_HALF_TICKS       5100000ULL  /* Safety clamp: +2% */
#define SCOPE_PHASE_GAIN           0.5         /* Damped phase-lock gain */
#define SCOPE_MAX_PHASE_CORR_TICKS 5000LL      /* Max +/-500 us/sec phase pull */

static gpio_num_t s_free_gpio = GPIO_NUM_NC;
static gpio_num_t s_disc_gpio = GPIO_NUM_NC;
static gpio_num_t s_isr_gpio = GPIO_NUM_NC;

static gptimer_handle_t s_free_timer = NULL;
static gptimer_handle_t s_disc_timer = NULL;

/* Free-running 1 Hz square wave state (ISR-only after start) */
static volatile uint32_t s_free_level = 0;
static volatile uint64_t s_free_cur_alarm = SCOPE_HALF_SEC_TICKS;
static volatile uint64_t s_free_next_alarm = SCOPE_HALF_SEC_TICKS;

/* 1-PPS disciplined 1 Hz square wave state (period computed in task, applied in ISR) */
static volatile uint32_t s_disc_level = 0;
static volatile uint64_t s_disc_cur_alarm = SCOPE_HALF_SEC_TICKS;
static volatile uint64_t s_disc_pending_hi_ticks = SCOPE_HALF_SEC_TICKS;
static volatile uint64_t s_disc_pending_lo_ticks = SCOPE_HALF_SEC_TICKS;
static volatile int64_t s_disc_last_fall_us = 0;

static bool s_started = false;

static inline bool IRAM_ATTR valid_out_gpio(gpio_num_t pin) {
    return (pin >= 0 && pin < GPIO_NUM_MAX && GPIO_IS_VALID_OUTPUT_GPIO(pin));
}

void IRAM_ATTR scope_probe_isr_enter(void) {
    if (s_isr_gpio >= 0) {
        gpio_ll_set_level(&GPIO, s_isr_gpio, 1);
    }
}

void IRAM_ATTR scope_probe_isr_exit(void) {
    if (s_isr_gpio >= 0) {
        gpio_ll_set_level(&GPIO, s_isr_gpio, 0);
    }
}

static bool IRAM_ATTR free_timer_isr_cb(gptimer_handle_t timer,
                                        const gptimer_alarm_event_data_t *edata,
                                        void *user_ctx) {
    (void)edata;
    (void)user_ctx;

    uint32_t next_lvl = s_free_level ^ 1U;
    s_free_level = next_lvl;
    if (s_free_gpio >= 0) {
        gpio_ll_set_level(&GPIO, s_free_gpio, next_lvl);
    }

    /* After first aligned half-cycle, lock permanently to exact 5,000,000 ticks (0.5 s nominal XO) */
    uint64_t want = s_free_next_alarm;
    if (want != s_free_cur_alarm) {
        gptimer_alarm_config_t cfg = {
            .alarm_count = want,
            .reload_count = 0,
            .flags.auto_reload_on_alarm = true,
        };
        if (gptimer_set_alarm_action(timer, &cfg) == ESP_OK) {
            s_free_cur_alarm = want;
        }
    }
    return false;
}

static bool IRAM_ATTR disc_timer_isr_cb(gptimer_handle_t timer,
                                        const gptimer_alarm_event_data_t *edata,
                                        void *user_ctx) {
    (void)edata;
    (void)user_ctx;

    uint32_t next_lvl = s_disc_level ^ 1U;
    s_disc_level = next_lvl;
    if (s_disc_gpio >= 0) {
        gpio_ll_set_level(&GPIO, s_disc_gpio, next_lvl);
    }

    if (next_lvl == 0U) {
        /* Capture exact ESP32 timestamp of our independently generated falling edge */
        s_disc_last_fall_us = esp_timer_get_time();
    }

    /* Next half-cycle duration: if we just went LOW, next alarm is the LOW duration;
     * if we just went HIGH, next alarm is the HIGH duration leading to next falling edge. */
    uint64_t want = (next_lvl == 0U) ? s_disc_pending_lo_ticks : s_disc_pending_hi_ticks;
    if (want != s_disc_cur_alarm && want >= SCOPE_MIN_HALF_TICKS && want <= SCOPE_MAX_HALF_TICKS) {
        gptimer_alarm_config_t cfg = {
            .alarm_count = want,
            .reload_count = 0,
            .flags.auto_reload_on_alarm = true,
        };
        if (gptimer_set_alarm_action(timer, &cfg) == ESP_OK) {
            s_disc_cur_alarm = want;
        }
    }
    return false;
}

static esp_err_t config_output_pin(gpio_num_t pin, uint32_t init_level) {
    if (!valid_out_gpio(pin)) {
        return ESP_ERR_INVALID_ARG;
    }
    gpio_config_t io_conf = {
        .pin_bit_mask = (1ULL << pin),
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    esp_err_t err = gpio_config(&io_conf);
    if (err == ESP_OK) {
        gpio_set_level(pin, init_level);
    }
    return err;
}

static esp_err_t create_10mhz_timer(gptimer_alarm_cb_t cb, gptimer_handle_t *out) {
    gptimer_config_t tcfg = {
        .clk_src = GPTIMER_CLK_SRC_DEFAULT,
        .direction = GPTIMER_COUNT_UP,
        .resolution_hz = (uint32_t)SCOPE_GPTIMER_RES_HZ,
        .intr_priority = 2,
    };
    esp_err_t err = gptimer_new_timer(&tcfg, out);
    if (err != ESP_OK) {
        return err;
    }
    gptimer_event_callbacks_t cbs = {
        .on_alarm = cb,
    };
    err = gptimer_register_event_callbacks(*out, &cbs, NULL);
    if (err != ESP_OK) {
        gptimer_del_timer(*out);
        *out = NULL;
        return err;
    }
    err = gptimer_enable(*out);
    if (err != ESP_OK) {
        gptimer_del_timer(*out);
        *out = NULL;
        return err;
    }
    return ESP_OK;
}

esp_err_t scope_probe_init(const scope_probe_config_t *cfg) {
    if (cfg == NULL) {
        return ESP_ERR_INVALID_ARG;
    }

    s_free_gpio = valid_out_gpio(cfg->free_gpio) ? cfg->free_gpio : GPIO_NUM_NC;
    s_disc_gpio = valid_out_gpio(cfg->disc_gpio) ? cfg->disc_gpio : GPIO_NUM_NC;
    s_isr_gpio = valid_out_gpio(cfg->isr_gpio) ? cfg->isr_gpio : GPIO_NUM_NC;
    s_started = false;

    if (s_isr_gpio >= 0) {
        ESP_ERROR_CHECK(config_output_pin(s_isr_gpio, 0));
    }

    if (s_free_gpio >= 0) {
        ESP_ERROR_CHECK(config_output_pin(s_free_gpio, 1)); /* Idle HIGH, drops LOW at k=0 */
        ESP_ERROR_CHECK(create_10mhz_timer(free_timer_isr_cb, &s_free_timer));
    }

    if (s_disc_gpio >= 0) {
        ESP_ERROR_CHECK(config_output_pin(s_disc_gpio, 1)); /* Idle HIGH, drops LOW at k=0 */
        ESP_ERROR_CHECK(create_10mhz_timer(disc_timer_isr_cb, &s_disc_timer));
    }

    ESP_LOGI(TAG,
             "Oscilloscope probes ready: FREE(No-PPS)=GPIO%d | DISC(1-PPS)=GPIO%d | ISR_PULSE=GPIO%d",
             (int)s_free_gpio, (int)s_disc_gpio, (int)s_isr_gpio);
    return ESP_OK;
}

esp_err_t scope_probe_start_aligned(int64_t t_k0_esp_us) {
    if (s_started) {
        return ESP_OK;
    }

    int64_t now_us = esp_timer_get_time();
    int64_t lag_us = now_us - t_k0_esp_us;
    if (lag_us < 0 || lag_us > 100000LL) {
        lag_us = 0;
    }

    /* Compensate task wakeup lag so the VERY FIRST rising (+0.5s) and falling (+1.0s)
     * edges align within ~1 us of DS3231 k=0! */
    uint64_t first_half_ticks = SCOPE_HALF_SEC_TICKS - (uint64_t)lag_us * 10ULL;

    s_free_level = 0;
    s_free_cur_alarm = first_half_ticks;
    s_free_next_alarm = SCOPE_HALF_SEC_TICKS;

    s_disc_level = 0;
    s_disc_cur_alarm = first_half_ticks;
    s_disc_pending_lo_ticks = SCOPE_HALF_SEC_TICKS;
    s_disc_pending_hi_ticks = SCOPE_HALF_SEC_TICKS;
    s_disc_last_fall_us = t_k0_esp_us;

    gptimer_alarm_config_t first_cfg = {
        .alarm_count = first_half_ticks,
        .reload_count = 0,
        .flags.auto_reload_on_alarm = true,
    };

    if (s_free_timer != NULL) {
        ESP_ERROR_CHECK(gptimer_set_raw_count(s_free_timer, 0));
        ESP_ERROR_CHECK(gptimer_set_alarm_action(s_free_timer, &first_cfg));
    }
    if (s_disc_timer != NULL) {
        ESP_ERROR_CHECK(gptimer_set_raw_count(s_disc_timer, 0));
        ESP_ERROR_CHECK(gptimer_set_alarm_action(s_disc_timer, &first_cfg));
    }

    /* Pull both outputs LOW and start both timers back-to-back (< 1 us skew) */
    if (s_free_gpio >= 0) {
        gpio_ll_set_level(&GPIO, s_free_gpio, 0);
    }
    if (s_disc_gpio >= 0) {
        gpio_ll_set_level(&GPIO, s_disc_gpio, 0);
    }
    if (s_free_timer != NULL) {
        ESP_ERROR_CHECK(gptimer_start(s_free_timer));
    }
    if (s_disc_timer != NULL) {
        ESP_ERROR_CHECK(gptimer_start(s_disc_timer));
    }

    s_started = true;
    ESP_LOGI(TAG, "Started dual 1 Hz GPTimers phase-aligned to k=0 (wakeup lag=%" PRId64 " us)", lag_us);
    return ESP_OK;
}

void scope_probe_update_disciplined(double dt_avg_us, int64_t t_pps_esp_us,
                                    double *out_disc_phase_err_us) {
    if (!s_started || s_disc_timer == NULL || dt_avg_us <= 900000.0 || dt_avg_us >= 1100000.0) {
        return;
    }

    /* Give a tiny 1.5 ms grace window after PPS edge in case disc_timer fell slightly late */
    int64_t wait_end = t_pps_esp_us + 1500LL;
    while (esp_timer_get_time() < wait_end) {
        /* Busy-wait max 1.5 ms once per second (benchmark task only) */
    }

    int64_t disc_fall = s_disc_last_fall_us;
    int64_t phase_err_us = disc_fall - t_pps_esp_us;
    bool phase_valid = (llabs(phase_err_us) < 250000LL);

    if (out_disc_phase_err_us != NULL) {
        *out_disc_phase_err_us = phase_valid ? (double)phase_err_us : 0.0;
    }

    /* Frequency feedforward from EMA dt_avg_us + damped phase-lock pull (0.1 us resolution) */
    int64_t base_full_ticks = (int64_t)llround(dt_avg_us * 10.0);
    int64_t corr_ticks = 0;
    if (phase_valid) {
        corr_ticks = (int64_t)llround(-SCOPE_PHASE_GAIN * (double)phase_err_us * 10.0);
        if (corr_ticks > SCOPE_MAX_PHASE_CORR_TICKS) {
            corr_ticks = SCOPE_MAX_PHASE_CORR_TICKS;
        } else if (corr_ticks < -SCOPE_MAX_PHASE_CORR_TICKS) {
            corr_ticks = -SCOPE_MAX_PHASE_CORR_TICKS;
        }
    }

    int64_t full_ticks = base_full_ticks + corr_ticks;
    uint64_t lo_ticks = (uint64_t)(full_ticks / 2LL);
    uint64_t hi_ticks = (uint64_t)(full_ticks - (int64_t)lo_ticks);

    if (lo_ticks < SCOPE_MIN_HALF_TICKS) lo_ticks = SCOPE_MIN_HALF_TICKS;
    if (lo_ticks > SCOPE_MAX_HALF_TICKS) lo_ticks = SCOPE_MAX_HALF_TICKS;
    if (hi_ticks < SCOPE_MIN_HALF_TICKS) hi_ticks = SCOPE_MIN_HALF_TICKS;
    if (hi_ticks > SCOPE_MAX_HALF_TICKS) hi_ticks = SCOPE_MAX_HALF_TICKS;

    /* Applied safely inside disc_timer_isr_cb() at the next +0.5s & +1.0s reload edges */
    s_disc_pending_lo_ticks = lo_ticks;
    s_disc_pending_hi_ticks = hi_ticks;
}
