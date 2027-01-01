/*
 * The MIT License (MIT)
 *
 * Copyright (c) 2018 Ruslan V. Uss <unclerus@gmail.com>
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

/**
 * @file i2cdev.c
 *
 * ESP-IDF I2C master thread-safe functions for communication with I2C slave
 *
 * Copyright (c) 2018 Ruslan V. Uss <unclerus@gmail.com>
 *
 * MIT Licensed as described in the file LICENSE
 */
#include <string.h>
#include <inttypes.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <esp_log.h>
#include <esp_rom_sys.h>
#include <driver/gpio.h>
#include "i2cdev.h"
#include "PinManager.h"

static const char *TAG = "i2cdev";

typedef struct {
    SemaphoreHandle_t lock;
    i2c_config_t config;
    bool installed;
} i2c_port_state_t;

static i2c_port_state_t states[I2C_NUM_MAX];

esp_err_t i2cdev_lock_port(i2c_port_t port, uint32_t timeout_ms)
{
#if CONFIG_I2CDEV_NOLOCK
    (void)port;
    (void)timeout_ms;
    return ESP_OK;
#else
    if (port >= I2C_NUM_MAX || !states[port].lock)
        return ESP_ERR_INVALID_STATE;
    if (!xSemaphoreTake(states[port].lock, pdMS_TO_TICKS(timeout_ms)))
        return ESP_ERR_TIMEOUT;
    return ESP_OK;
#endif
}

esp_err_t i2cdev_unlock_port(i2c_port_t port)
{
#if CONFIG_I2CDEV_NOLOCK
    (void)port;
    return ESP_OK;
#else
    if (port >= I2C_NUM_MAX || !states[port].lock)
        return ESP_ERR_INVALID_STATE;
    return xSemaphoreGive(states[port].lock) ? ESP_OK : ESP_FAIL;
#endif
}

#if CONFIG_I2CDEV_NOLOCK
#define SEMAPHORE_TAKE(port)
#else
#define SEMAPHORE_TAKE(port) do { \
        if (!xSemaphoreTake(states[port].lock, pdMS_TO_TICKS(CONFIG_I2CDEV_TIMEOUT))) \
        { \
            ESP_LOGE(TAG, "Could not take port mutex %d", port); \
            return ESP_ERR_TIMEOUT; \
        } \
        } while (0)
#endif

#if CONFIG_I2CDEV_NOLOCK
#define SEMAPHORE_GIVE(port)
#else
#define SEMAPHORE_GIVE(port) do { \
        if (!xSemaphoreGive(states[port].lock)) \
        { \
            ESP_LOGE(TAG, "Could not give port mutex %d", port); \
            return ESP_FAIL; \
        } \
        } while (0)
#endif

esp_err_t i2cdev_init()
{
    memset(states, 0, sizeof(states));

#if !CONFIG_I2CDEV_NOLOCK
    for (int i = 0; i < I2C_NUM_MAX; i++)
    {
        states[i].lock = xSemaphoreCreateMutex();
        if (!states[i].lock)
        {
            ESP_LOGE(TAG, "Could not create port mutex %d", i);
            return ESP_FAIL;
        }
    }
#endif

    return ESP_OK;
}

esp_err_t i2cdev_done()
{
    for (int i = 0; i < I2C_NUM_MAX; i++)
    {
        if (!states[i].lock) continue;

        if (states[i].installed)
        {
            SEMAPHORE_TAKE(i);
            i2c_driver_delete(i);
            states[i].installed = false;
            SEMAPHORE_GIVE(i);
        }
#if !CONFIG_I2CDEV_NOLOCK
        vSemaphoreDelete(states[i].lock);
#endif
        states[i].lock = NULL;
    }
    return ESP_OK;
}

esp_err_t i2cInitDevCommon(void)
{
    // One-time library init
    static bool lib_inited = false;
    if (!lib_inited)
    {
        ESP_ERROR_CHECK(i2cdev_init());
        lib_inited = true;
    }

    const i2c_port_t port = PIN_I2C_PORT_NUM;

    // Driver already installed on this port — OK
    if (states[port].installed)
        return ESP_OK;

    i2c_config_t conf = {
        .mode = I2C_MODE_MASTER,
        .sda_io_num = PIN_I2C_SDA,
        .scl_io_num = PIN_I2C_SCL,
        .sda_pullup_en = GPIO_PULLUP_ENABLE,
        .scl_pullup_en = GPIO_PULLUP_ENABLE,
        .master.clk_speed = PIN_I2C_CLK_HZ,
        .clk_flags = 0,
    };

    // Store config and install driver
    states[port].config = conf;

    esp_err_t err = i2c_param_config(port, &conf);
    if (err != ESP_OK)
        return err;

    err = i2c_driver_install(port, conf.mode, 0, 0, 0);
    if (err == ESP_ERR_INVALID_STATE)
        err = ESP_OK; // already installed
    if (err != ESP_OK)
        return err;

    states[port].installed = true;
    return ESP_OK;
}

esp_err_t i2c_dev_create_mutex(i2c_dev_t *dev)
{
#if !CONFIG_I2CDEV_NOLOCK
    if (!dev) return ESP_ERR_INVALID_ARG;

    ESP_LOGV(TAG, "[0x%02x at %d] creating mutex", dev->addr, dev->port);

    dev->mutex = xSemaphoreCreateMutex();
    if (!dev->mutex)
    {
        ESP_LOGE(TAG, "[0x%02x at %d] Could not create device mutex", dev->addr, dev->port);
        return ESP_FAIL;
    }
#endif

    return ESP_OK;
}

esp_err_t i2c_dev_delete_mutex(i2c_dev_t *dev)
{
#if !CONFIG_I2CDEV_NOLOCK
    if (!dev) return ESP_ERR_INVALID_ARG;

    ESP_LOGV(TAG, "[0x%02x at %d] deleting mutex", dev->addr, dev->port);

    vSemaphoreDelete(dev->mutex);
#endif
    return ESP_OK;
}

esp_err_t i2c_dev_take_mutex(i2c_dev_t *dev)
{
#if !CONFIG_I2CDEV_NOLOCK
    if (!dev) return ESP_ERR_INVALID_ARG;

    ESP_LOGV(TAG, "[0x%02x at %d] taking mutex", dev->addr, dev->port);

    if (!xSemaphoreTake(dev->mutex, pdMS_TO_TICKS(CONFIG_I2CDEV_TIMEOUT)))
    {
        ESP_LOGE(TAG, "[0x%02x at %d] Could not take device mutex", dev->addr, dev->port);
        return ESP_ERR_TIMEOUT;
    }
#endif
    return ESP_OK;
}

esp_err_t i2c_dev_give_mutex(i2c_dev_t *dev)
{
#if !CONFIG_I2CDEV_NOLOCK
    if (!dev) return ESP_ERR_INVALID_ARG;

    ESP_LOGV(TAG, "[0x%02x at %d] giving mutex", dev->addr, dev->port);

    if (!xSemaphoreGive(dev->mutex))
    {
        ESP_LOGE(TAG, "[0x%02x at %d] Could not give device mutex", dev->addr, dev->port);
        return ESP_FAIL;
    }
#endif
    return ESP_OK;
}

static esp_err_t i2c_setup_port(const i2c_dev_t *dev)
{
    if (dev->port >= I2C_NUM_MAX) return ESP_ERR_INVALID_ARG;

    esp_err_t res;
    /* Keep the shared I2C port installed once pins match; never tear down/reinstall
     * mid-flight when devices specify different pullup or clock fields while OLED shares the bus. */
    bool pins_changed = states[dev->port].installed &&
                        (dev->cfg.sda_io_num != states[dev->port].config.sda_io_num ||
                         dev->cfg.scl_io_num != states[dev->port].config.scl_io_num);
    if (!states[dev->port].installed || pins_changed)
    {
        ESP_LOGD(TAG, "Reconfiguring I2C driver on port %d", dev->port);
        i2c_config_t temp;
        memcpy(&temp, &dev->cfg, sizeof(i2c_config_t));
        temp.mode = I2C_MODE_MASTER;

        // Driver reinstallation
        if (states[dev->port].installed)
        {
            i2c_driver_delete(dev->port);
            states[dev->port].installed = false;
        }
#if HELPER_TARGET_IS_ESP32
        if ((res = i2c_param_config(dev->port, &temp)) != ESP_OK)
            return res;
        if ((res = i2c_driver_install(dev->port, temp.mode, 0, 0, 0)) != ESP_OK)
            return res;
#endif
#if HELPER_TARGET_IS_ESP8266
        // Clock Stretch time, depending on CPU frequency
        temp.clk_stretch_tick = dev->timeout_ticks ? dev->timeout_ticks : I2CDEV_MAX_STRETCH_TIME;
        if ((res = i2c_driver_install(dev->port, temp.mode)) != ESP_OK)
            return res;
        if ((res = i2c_param_config(dev->port, &temp)) != ESP_OK)
            return res;
#endif
        states[dev->port].installed = true;

        memcpy(&states[dev->port].config, &temp, sizeof(i2c_config_t));
        ESP_LOGD(TAG, "I2C driver successfully reconfigured on port %d", dev->port);
    }
#if HELPER_TARGET_IS_ESP32
    int t;
    if ((res = i2c_get_timeout(dev->port, &t)) != ESP_OK)
        return res;
    // Timeout cannot be 0
    uint32_t ticks = dev->timeout_ticks ? dev->timeout_ticks : I2CDEV_MAX_STRETCH_TIME;
    if ((ticks != t) && (res = i2c_set_timeout(dev->port, ticks)) != ESP_OK)
        return res;
    ESP_LOGD(TAG, "Timeout: ticks = %" PRIu32 " (%" PRIu32 " usec) on port %d", dev->timeout_ticks, dev->timeout_ticks / 80, dev->port);
#endif

    return ESP_OK;
}

static uint8_t s_i2c_cmd_buf[I2C_NUM_MAX][I2C_LINK_RECOMMENDED_SIZE(2)];
static uint8_t s_i2c_timeout_streak[I2C_NUM_MAX] = {0};

/**
 * Tiered I2C recovery (called while holding states[port].lock):
 * - 1st timeout: lightweight FIFO reset (0 heap, 5 us).
 * - 2+ consecutive timeouts: full 9-clock SCL bus unstuck + driver reinstall.
 */
static void i2c_handle_timeout_locked(i2c_port_t port)
{
    if (port >= I2C_NUM_MAX || !states[port].installed)
        return;

    s_i2c_timeout_streak[port]++;
    (void)i2c_reset_tx_fifo(port);
    (void)i2c_reset_rx_fifo(port);
    if (s_i2c_timeout_streak[port] < 2U)
    {
        return;
    }
    s_i2c_timeout_streak[port] = 0;

    i2c_config_t saved = states[port].config;
    gpio_num_t sda = saved.sda_io_num;
    gpio_num_t scl = saved.scl_io_num;

    ESP_LOGW(TAG, "Recovering stuck I2C bus %d (SDA=%d, SCL=%d)...", (int)port, (int)sda, (int)scl);
    (void)i2c_driver_delete(port);
    states[port].installed = false;

    if (GPIO_IS_VALID_OUTPUT_GPIO(sda) && GPIO_IS_VALID_OUTPUT_GPIO(scl))
    {
        gpio_config_t cfg = {
            .pin_bit_mask = (1ULL << sda) | (1ULL << scl),
            .mode = GPIO_MODE_INPUT_OUTPUT_OD,
            .pull_up_en = GPIO_PULLUP_ENABLE,
            .pull_down_en = GPIO_PULLDOWN_DISABLE,
            .intr_type = GPIO_INTR_DISABLE,
        };
        (void)gpio_config(&cfg);
        gpio_set_level(sda, 1);
        gpio_set_level(scl, 1);
        esp_rom_delay_us(10);

        /* 9 SCL clocks to release any slave stuck mid-byte */
        for (int i = 0; i < 9; i++)
        {
            gpio_set_level(scl, 0);
            esp_rom_delay_us(6);
            gpio_set_level(scl, 1);
            esp_rom_delay_us(6);
        }
        /* Generate STOP condition (SDA LOW -> HIGH while SCL HIGH) */
        gpio_set_level(sda, 0);
        esp_rom_delay_us(6);
        gpio_set_level(scl, 1);
        esp_rom_delay_us(6);
        gpio_set_level(sda, 1);
        esp_rom_delay_us(10);
    }

    if (i2c_param_config(port, &saved) == ESP_OK &&
        i2c_driver_install(port, saved.mode, 0, 0, 0) == ESP_OK)
    {
        states[port].config = saved;
        states[port].installed = true;
        ESP_LOGI(TAG, "I2C bus %d recovered successfully", (int)port);
    }
    else
    {
        ESP_LOGE(TAG, "I2C bus %d recovery reinstall failed", (int)port);
    }
}

esp_err_t i2c_dev_probe(const i2c_dev_t *dev, i2c_dev_type_t operation_type)
{
    if (!dev || dev->port >= I2C_NUM_MAX) return ESP_ERR_INVALID_ARG;

    SEMAPHORE_TAKE(dev->port);

    esp_err_t res = i2c_setup_port(dev);
    if (res == ESP_OK)
    {
        i2c_cmd_handle_t cmd = i2c_cmd_link_create_static(
            s_i2c_cmd_buf[dev->port], sizeof(s_i2c_cmd_buf[dev->port]));
        if (cmd == NULL)
        {
            res = ESP_ERR_NO_MEM;
        }
        else
        {
            i2c_master_start(cmd);
            i2c_master_write_byte(cmd, dev->addr << 1 | (operation_type == I2C_DEV_READ ? 1 : 0), true);
            i2c_master_stop(cmd);

            res = i2c_master_cmd_begin(dev->port, cmd, pdMS_TO_TICKS(CONFIG_I2CDEV_TIMEOUT));

            i2c_cmd_link_delete_static(cmd);
        }
    }

    SEMAPHORE_GIVE(dev->port);

    return res;
}

esp_err_t i2c_dev_read(const i2c_dev_t *dev, const void *out_data, size_t out_size, void *in_data, size_t in_size)
{
    if (!dev || dev->port >= I2C_NUM_MAX || !in_data || !in_size) return ESP_ERR_INVALID_ARG;

    SEMAPHORE_TAKE(dev->port);

    esp_err_t res = i2c_setup_port(dev);
    if (res == ESP_OK)
    {
        i2c_cmd_handle_t cmd = i2c_cmd_link_create_static(
            s_i2c_cmd_buf[dev->port], sizeof(s_i2c_cmd_buf[dev->port]));
        if (cmd == NULL)
        {
            res = ESP_ERR_NO_MEM;
        }
        else
        {
            if (out_data && out_size)
            {
                i2c_master_start(cmd);
                i2c_master_write_byte(cmd, dev->addr << 1, true);
                i2c_master_write(cmd, (void *)out_data, out_size, true);
            }
            i2c_master_start(cmd);
            i2c_master_write_byte(cmd, (dev->addr << 1) | 1, true);
            i2c_master_read(cmd, in_data, in_size, I2C_MASTER_LAST_NACK);
            i2c_master_stop(cmd);

            uint32_t io_to_ms = (CONFIG_I2CDEV_TIMEOUT > 120) ? 120 : CONFIG_I2CDEV_TIMEOUT;
            res = i2c_master_cmd_begin(dev->port, cmd, pdMS_TO_TICKS(io_to_ms));
            if (res == ESP_FAIL || res == ESP_ERR_TIMEOUT)
            {
                /* Transient glitch (NACK or timeout on shared I2C0 at 1 kHz with OLED/DS3231):
                 * reset FIFOs, wait 30 us for bus idle, and retry before reporting failure. */
                int max_retries = (res == ESP_ERR_TIMEOUT) ? 2 : 1;
                for (int attempt = 0; attempt < max_retries && (res == ESP_FAIL || res == ESP_ERR_TIMEOUT); attempt++)
                {
                    (void)i2c_reset_tx_fifo(dev->port);
                    (void)i2c_reset_rx_fifo(dev->port);
                    esp_rom_delay_us(30);
                    res = i2c_master_cmd_begin(dev->port, cmd, pdMS_TO_TICKS(io_to_ms));
                }
            }
            if (res == ESP_OK)
            {
                s_i2c_timeout_streak[dev->port] = 0;
            }
            else
            {
                ESP_LOGE(TAG, "Could not read from device [0x%02x at %d]: %d (%s)", dev->addr, dev->port, res, esp_err_to_name(res));
            }

            i2c_cmd_link_delete_static(cmd);
            if (res == ESP_ERR_TIMEOUT)
            {
                i2c_handle_timeout_locked(dev->port);
            }
        }
    }

    SEMAPHORE_GIVE(dev->port);
    return res;
}

esp_err_t i2c_dev_write(const i2c_dev_t *dev, const void *out_reg, size_t out_reg_size, const void *out_data, size_t out_size)
{
    if (!dev || dev->port >= I2C_NUM_MAX || !out_data || !out_size) return ESP_ERR_INVALID_ARG;

    SEMAPHORE_TAKE(dev->port);

    esp_err_t res = i2c_setup_port(dev);
    if (res == ESP_OK)
    {
        i2c_cmd_handle_t cmd = i2c_cmd_link_create_static(
            s_i2c_cmd_buf[dev->port], sizeof(s_i2c_cmd_buf[dev->port]));
        if (cmd == NULL)
        {
            res = ESP_ERR_NO_MEM;
        }
        else
        {
            i2c_master_start(cmd);
            i2c_master_write_byte(cmd, dev->addr << 1, true);
            if (out_reg && out_reg_size)
                i2c_master_write(cmd, (void *)out_reg, out_reg_size, true);
            i2c_master_write(cmd, (void *)out_data, out_size, true);
            i2c_master_stop(cmd);
            uint32_t io_to_ms = (CONFIG_I2CDEV_TIMEOUT > 120) ? 120 : CONFIG_I2CDEV_TIMEOUT;
            res = i2c_master_cmd_begin(dev->port, cmd, pdMS_TO_TICKS(io_to_ms));
            if (res == ESP_OK)
            {
                s_i2c_timeout_streak[dev->port] = 0;
            }
            else
            {
                ESP_LOGE(TAG, "Could not write to device [0x%02x at %d]: %d (%s)", dev->addr, dev->port, res, esp_err_to_name(res));
            }
            i2c_cmd_link_delete_static(cmd);
            if (res == ESP_ERR_TIMEOUT)
            {
                i2c_handle_timeout_locked(dev->port);
            }
        }
    }

    SEMAPHORE_GIVE(dev->port);
    return res;
}

esp_err_t i2c_dev_read_reg(const i2c_dev_t *dev, uint8_t reg, void *in_data, size_t in_size)
{
    return i2c_dev_read(dev, &reg, 1, in_data, in_size);
}

esp_err_t i2c_dev_write_reg(const i2c_dev_t *dev, uint8_t reg, const void *out_data, size_t out_size)
{
    return i2c_dev_write(dev, &reg, 1, out_data, out_size);
}