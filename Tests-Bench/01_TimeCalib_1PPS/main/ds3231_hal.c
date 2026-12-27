#include "ds3231_hal.h"

#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#define TAG "DS3231_HAL"

#define DS3231_REG_TIME    0x00
#define DS3231_REG_CONTROL 0x0E
#define DS3231_REG_STATUS  0x0F
#define DS3231_REG_TEMP    0x11

#define DS3231_CTRL_EOSC   (1U << 7)
#define DS3231_CTRL_BBSQW  (1U << 6)
#define DS3231_CTRL_RS2    (1U << 4)
#define DS3231_CTRL_RS1    (1U << 3)
#define DS3231_CTRL_INTCN  (1U << 2)
#define DS3231_STAT_OSF    (1U << 7)

#define I2C_TIMEOUT_MS     200

static i2c_port_t s_i2c_port = I2C_NUM_0;
static bool s_initialized = false;

static uint8_t bcd2dec(uint8_t val) {
    return (uint8_t)(((val >> 4) * 10U) + (val & 0x0FU));
}

static esp_err_t ds3231_read_regs(uint8_t start_reg, uint8_t *buf, size_t len) {
    if (!s_initialized || buf == NULL || len == 0) {
        return ESP_ERR_INVALID_STATE;
    }
    return i2c_master_write_read_device(
        s_i2c_port, DS3231_I2C_ADDR, &start_reg, 1, buf, len,
        pdMS_TO_TICKS(I2C_TIMEOUT_MS));
}

static esp_err_t ds3231_write_reg(uint8_t reg, uint8_t val) {
    if (!s_initialized) {
        return ESP_ERR_INVALID_STATE;
    }
    uint8_t data[2] = {reg, val};
    return i2c_master_write_to_device(
        s_i2c_port, DS3231_I2C_ADDR, data, sizeof(data),
        pdMS_TO_TICKS(I2C_TIMEOUT_MS));
}

esp_err_t ds3231_hal_init(const ds3231_hal_config_t *cfg) {
    if (cfg == NULL) {
        return ESP_ERR_INVALID_ARG;
    }

    s_i2c_port = cfg->port;

    i2c_config_t i2c_conf = {
        .mode = I2C_MODE_MASTER,
        .sda_io_num = cfg->sda_gpio,
        .scl_io_num = cfg->scl_gpio,
        .sda_pullup_en = GPIO_PULLUP_ENABLE,
        .scl_pullup_en = GPIO_PULLUP_ENABLE,
        .master.clk_speed = cfg->clk_speed_hz,
        .clk_flags = 0,
    };

    esp_err_t err = i2c_param_config(s_i2c_port, &i2c_conf);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "i2c_param_config failed: %s", esp_err_to_name(err));
        return err;
    }

    err = i2c_driver_install(s_i2c_port, I2C_MODE_MASTER, 0, 0, 0);
    if (err != ESP_OK && err != ESP_ERR_INVALID_STATE) {
        ESP_LOGE(TAG, "i2c_driver_install failed: %s", esp_err_to_name(err));
        return err;
    }

    s_initialized = true;

    // Probe DS3231 by reading Control register
    uint8_t ctrl = 0;
    for (int attempt = 0; attempt < 3; attempt++) {
        err = ds3231_read_regs(DS3231_REG_CONTROL, &ctrl, 1);
        if (err == ESP_OK) {
            break;
        }
        vTaskDelay(pdMS_TO_TICKS(50));
    }

    if (err != ESP_OK) {
        ESP_LOGE(TAG, "DS3231 not responding at 0x%02X on I2C%d (SDA=%d, SCL=%d): %s",
                 DS3231_I2C_ADDR, (int)s_i2c_port, (int)cfg->sda_gpio,
                 (int)cfg->scl_gpio, esp_err_to_name(err));
        return err;
    }

    ESP_LOGI(TAG, "DS3231 detected at 0x%02X (initial CTRL=0x%02X)",
             DS3231_I2C_ADDR, ctrl);
    return ESP_OK;
}

esp_err_t ds3231_hal_enable_1hz_sqw(uint8_t *out_ctrl_reg) {
    uint8_t ctrl = 0;
    esp_err_t err = ds3231_read_regs(DS3231_REG_CONTROL, &ctrl, 1);
    if (err != ESP_OK) {
        return err;
    }

    // Enable oscillator (EOSC=0), keep SQW on battery (BBSQW=1),
    // set 1 Hz (RS2=0, RS1=0), enable square-wave output (INTCN=0).
    ctrl &= (uint8_t)~(DS3231_CTRL_EOSC | DS3231_CTRL_RS2 | DS3231_CTRL_RS1 |
                       DS3231_CTRL_INTCN);
    ctrl |= DS3231_CTRL_BBSQW;

    err = ds3231_write_reg(DS3231_REG_CONTROL, ctrl);
    if (err != ESP_OK) {
        return err;
    }

    uint8_t readback = 0;
    err = ds3231_read_regs(DS3231_REG_CONTROL, &readback, 1);
    if (err != ESP_OK) {
        return err;
    }

    if (out_ctrl_reg != NULL) {
        *out_ctrl_reg = readback;
    }

    const uint8_t must_be_zero =
        DS3231_CTRL_EOSC | DS3231_CTRL_RS2 | DS3231_CTRL_RS1 | DS3231_CTRL_INTCN;
    if ((readback & must_be_zero) != 0) {
        ESP_LOGE(TAG, "DS3231 1 Hz SQW verify failed: CTRL=0x%02X", readback);
        return ESP_FAIL;
    }

    ESP_LOGI(TAG, "DS3231 1 Hz SQW enabled on INT/SQW pin (CTRL=0x%02X)", readback);
    return ESP_OK;
}

esp_err_t ds3231_hal_get_time(struct tm *out_tm) {
    if (out_tm == NULL) {
        return ESP_ERR_INVALID_ARG;
    }

    uint8_t raw[7] = {0};
    esp_err_t err = ds3231_read_regs(DS3231_REG_TIME, raw, sizeof(raw));
    if (err != ESP_OK) {
        return err;
    }

    int sec = bcd2dec(raw[0] & 0x7FU);
    int min = bcd2dec(raw[1] & 0x7FU);
    int hour = 0;
    if (raw[2] & 0x40U) {
        int hr12 = bcd2dec(raw[2] & 0x1FU);
        hour = (hr12 % 12) + ((raw[2] & 0x20U) ? 12 : 0);
    } else {
        hour = bcd2dec(raw[2] & 0x3FU);
    }
    int wday = (int)(bcd2dec(raw[3] & 0x07U)) - 1;
    int mday = bcd2dec(raw[4] & 0x3FU);
    int mon = (int)bcd2dec(raw[5] & 0x1FU) - 1;
    int year = (int)bcd2dec(raw[6]) + 2000;

    out_tm->tm_sec = sec;
    out_tm->tm_min = min;
    out_tm->tm_hour = hour;
    out_tm->tm_wday = (wday >= 0 && wday <= 6) ? wday : 0;
    out_tm->tm_mday = mday;
    out_tm->tm_mon = mon;
    out_tm->tm_year = year - 1900; // Standard C struct tm convention
    out_tm->tm_isdst = 0;

    return ESP_OK;
}

esp_err_t ds3231_hal_get_temp_c(float *out_temp_c) {
    if (out_temp_c == NULL) {
        return ESP_ERR_INVALID_ARG;
    }

    uint8_t raw[2] = {0};
    esp_err_t err = ds3231_read_regs(DS3231_REG_TEMP, raw, sizeof(raw));
    if (err != ESP_OK) {
        return err;
    }

    int16_t raw_q2 = (int16_t)(((int16_t)(int8_t)raw[0] << 2) | (raw[1] >> 6));
    *out_temp_c = (float)raw_q2 * 0.25f;
    return ESP_OK;
}

esp_err_t ds3231_hal_get_osf(bool *out_osf) {
    if (out_osf == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    uint8_t status = 0;
    esp_err_t err = ds3231_read_regs(DS3231_REG_STATUS, &status, 1);
    if (err != ESP_OK) {
        return err;
    }
    *out_osf = (status & DS3231_STAT_OSF) != 0;
    return ESP_OK;
}

esp_err_t ds3231_hal_clear_osf(void) {
    uint8_t status = 0;
    esp_err_t err = ds3231_read_regs(DS3231_REG_STATUS, &status, 1);
    if (err != ESP_OK) {
        return err;
    }
    status &= (uint8_t)~DS3231_STAT_OSF;
    return ds3231_write_reg(DS3231_REG_STATUS, status);
}
