#ifndef DS3231_HAL_H
#define DS3231_HAL_H

#include <stdbool.h>
#include <stdint.h>
#include <time.h>

#include "driver/gpio.h"
#include "driver/i2c.h"
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define DS3231_I2C_ADDR 0x68

typedef struct {
    i2c_port_t port;
    gpio_num_t sda_gpio;
    gpio_num_t scl_gpio;
    uint32_t clk_speed_hz;
} ds3231_hal_config_t;

/**
 * @brief Initialize I2C master driver and verify DS3231 presence on the bus.
 */
esp_err_t ds3231_hal_init(const ds3231_hal_config_t *cfg);

/**
 * @brief Configure DS3231 INT/SQW pin to output a 1 Hz square wave (1 PPS).
 *
 * Sets Control register (0x0E): EOSC=0, BBSQW=1, RS2=0, RS1=0, INTCN=0.
 * Reads back register 0x0E to verify the configuration took effect.
 */
esp_err_t ds3231_hal_enable_1hz_sqw(uint8_t *out_ctrl_reg);

/**
 * @brief Read current date/time from DS3231 registers (0x00..0x06).
 */
esp_err_t ds3231_hal_get_time(struct tm *out_tm);

/**
 * @brief Read DS3231 internal TCXO temperature sensor (0.25 C resolution).
 */
esp_err_t ds3231_hal_get_temp_c(float *out_temp_c);

/**
 * @brief Read DS3231 Status register (0x0F) Oscillator Stop Flag (OSF).
 */
esp_err_t ds3231_hal_get_osf(bool *out_osf);

/**
 * @brief Clear DS3231 Oscillator Stop Flag (OSF) in Status register (0x0F).
 */
esp_err_t ds3231_hal_clear_osf(void);

#ifdef __cplusplus
}
#endif

#endif /* DS3231_HAL_H */
