/**
 * @file mpu9250.c
 * @brief ESP-IDF I2C driver for MPU-9250, MPU-6500, and MPU-9255 IMUs (via i2cdev)
 */
#include "mpu9250.h"

#include <string.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <esp_log.h>

static const char *TAG = "mpu9250";

#define MPU9250_I2C_FREQ_HZ          400000

/* MPU-6500 / MPU-9250 / MPU-9255 register map */
#define REG_SMPLRT_DIV               0x19
#define REG_CONFIG                   0x1A
#define REG_GYRO_CONFIG              0x1B
#define REG_ACCEL_CONFIG             0x1C
#define REG_ACCEL_CONFIG_2           0x1D
#define REG_INT_PIN_CFG              0x37
#define REG_INT_ENABLE               0x38
#define REG_INT_STATUS               0x3A
#define REG_ACCEL_XOUT_H             0x3B
#define REG_TEMP_OUT_H               0x41
#define REG_GYRO_XOUT_H              0x43
#define REG_USER_CTRL                0x6A
#define REG_PWR_MGMT_1               0x6B
#define REG_PWR_MGMT_2               0x6C
#define REG_WHO_AM_I                 0x75

/* Bit definitions */
#define BIT_PWR_MGMT_1_H_RESET       0x80
#define BIT_PWR_MGMT_1_SLEEP         0x40
#define BIT_PWR_MGMT_1_CLKSEL_PLL    0x01
#define BIT_USER_CTRL_I2C_MST_EN     0x20
#define BIT_INT_PIN_CFG_BYPASS_EN    0x02

/* AK8963 magnetometer register map */
#define AK8963_REG_WIA               0x00
#define AK8963_REG_ST1               0x02
#define AK8963_REG_HXL               0x03
#define AK8963_REG_ST2               0x09
#define AK8963_REG_CNTL1             0x0A
#define AK8963_REG_CNTL2             0x0B
#define AK8963_REG_ASAX              0x10

#define AK8963_WIA_VAL               0x48
#define AK8963_ST1_DRDY              0x01
#define AK8963_ST2_HOFL              0x08
#define AK8963_CNTL1_POWER_DOWN      0x00
#define AK8963_CNTL1_CONT_8HZ        0x02
#define AK8963_CNTL1_CONT_100HZ      0x06
#define AK8963_CNTL1_FUSE_ROM        0x0F
#define AK8963_CNTL1_BIT_16          0x10
#define AK8963_CNTL2_SRST            0x01

/* Conversion constants */
#define MPU9250_TEMP_SENSITIVITY     333.87f
#define MPU9250_TEMP_OFFSET_C        21.0f
#define AK8963_SCALE_14BIT_UT        (4912.0f / 8190.0f)
#define AK8963_SCALE_16BIT_UT        (4912.0f / 32760.0f)

#define CHECK(x) do { esp_err_t __err = (x); if (__err != ESP_OK) return __err; } while (0)
#define CHECK_ARG(VAL) do { if (!(VAL)) return ESP_ERR_INVALID_ARG; } while (0)

static inline int16_t be16_to_i16(const uint8_t *buf)
{
    return (int16_t)(((uint16_t)buf[0] << 8) | buf[1]);
}

static inline int16_t le16_to_i16(const uint8_t *buf)
{
    return (int16_t)(((uint16_t)buf[1] << 8) | buf[0]);
}

static float accel_range_to_scale(mpu9250_accel_range_t range)
{
    switch (range)
    {
        case MPU9250_ACCEL_RANGE_2G:  return 2.0f / 32768.0f;
        case MPU9250_ACCEL_RANGE_4G:  return 4.0f / 32768.0f;
        case MPU9250_ACCEL_RANGE_8G:  return 8.0f / 32768.0f;
        case MPU9250_ACCEL_RANGE_16G: return 16.0f / 32768.0f;
        default:                      return 2.0f / 32768.0f;
    }
}

static float gyro_range_to_scale(mpu9250_gyro_range_t range)
{
    switch (range)
    {
        case MPU9250_GYRO_RANGE_250DPS:  return 250.0f / 32768.0f;
        case MPU9250_GYRO_RANGE_500DPS:  return 500.0f / 32768.0f;
        case MPU9250_GYRO_RANGE_1000DPS: return 1000.0f / 32768.0f;
        case MPU9250_GYRO_RANGE_2000DPS: return 2000.0f / 32768.0f;
        default:                         return 250.0f / 32768.0f;
    }
}

static esp_err_t write_reg_u8(const i2c_dev_t *i2c, uint8_t reg, uint8_t val)
{
    return i2c_dev_write_reg(i2c, reg, &val, 1);
}

static esp_err_t read_reg_u8(const i2c_dev_t *i2c, uint8_t reg, uint8_t *val)
{
    return i2c_dev_read_reg(i2c, reg, val, 1);
}

static esp_err_t ak8963_init_nolock(mpu9250_t *dev)
{
    dev->mag_available = false;

    if (dev->config.mag_mode == MPU9250_MAG_MODE_OFF)
    {
        return ESP_OK;
    }

    /* Disable MPU internal I2C master and enable I2C bypass so host can reach AK8963 at 0x0C */
    uint8_t user_ctrl = 0;
    CHECK(read_reg_u8(&dev->i2c_dev, REG_USER_CTRL, &user_ctrl));
    user_ctrl &= (uint8_t)(~BIT_USER_CTRL_I2C_MST_EN);
    CHECK(write_reg_u8(&dev->i2c_dev, REG_USER_CTRL, user_ctrl));

    uint8_t int_pin_cfg = 0;
    CHECK(read_reg_u8(&dev->i2c_dev, REG_INT_PIN_CFG, &int_pin_cfg));
    int_pin_cfg |= BIT_INT_PIN_CFG_BYPASS_EN;
    CHECK(write_reg_u8(&dev->i2c_dev, REG_INT_PIN_CFG, int_pin_cfg));
    vTaskDelay(pdMS_TO_TICKS(10));

    uint8_t wia = 0;
    esp_err_t err = read_reg_u8(&dev->mag_dev, AK8963_REG_WIA, &wia);
    if (err != ESP_OK || wia != AK8963_WIA_VAL)
    {
        ESP_LOGW(TAG, "AK8963 not detected (err=%s, WIA=0x%02X); continuing in 6-axis mode",
                 esp_err_to_name(err), wia);
        return ESP_OK;
    }

    /* Soft reset AK8963 */
    CHECK(write_reg_u8(&dev->mag_dev, AK8963_REG_CNTL2, AK8963_CNTL2_SRST));
    vTaskDelay(pdMS_TO_TICKS(20));

    /* Power down -> Enter Fuse ROM access mode to read factory ASA calibration bytes */
    CHECK(write_reg_u8(&dev->mag_dev, AK8963_REG_CNTL1, AK8963_CNTL1_POWER_DOWN));
    vTaskDelay(pdMS_TO_TICKS(10));
    CHECK(write_reg_u8(&dev->mag_dev, AK8963_REG_CNTL1, AK8963_CNTL1_FUSE_ROM));
    vTaskDelay(pdMS_TO_TICKS(10));

    uint8_t asa[3] = { 128, 128, 128 };
    CHECK(i2c_dev_read_reg(&dev->mag_dev, AK8963_REG_ASAX, asa, sizeof(asa)));
    for (int i = 0; i < 3; i++)
    {
        dev->mag_asa[i] = (((float)asa[i] - 128.0f) / 256.0f) + 1.0f;
    }

    /* Power down before switching to continuous measurement mode */
    CHECK(write_reg_u8(&dev->mag_dev, AK8963_REG_CNTL1, AK8963_CNTL1_POWER_DOWN));
    vTaskDelay(pdMS_TO_TICKS(10));

    uint8_t mode_bits = (dev->config.mag_mode == MPU9250_MAG_MODE_CONT_8HZ)
                        ? AK8963_CNTL1_CONT_8HZ
                        : AK8963_CNTL1_CONT_100HZ;
    uint8_t res_bit = (dev->config.mag_res == MPU9250_MAG_RES_16BIT)
                      ? AK8963_CNTL1_BIT_16
                      : 0x00;

    CHECK(write_reg_u8(&dev->mag_dev, AK8963_REG_CNTL1, (uint8_t)(res_bit | mode_bits)));
    vTaskDelay(pdMS_TO_TICKS(10));

    dev->mag_scale = (dev->config.mag_res == MPU9250_MAG_RES_16BIT)
                     ? AK8963_SCALE_16BIT_UT
                     : AK8963_SCALE_14BIT_UT;
    dev->mag_available = true;

    ESP_LOGI(TAG, "AK8963 initialized (ASA: %.3f, %.3f, %.3f)",
             dev->mag_asa[0], dev->mag_asa[1], dev->mag_asa[2]);
    return ESP_OK;
}

static esp_err_t configure_nolock(mpu9250_t *dev)
{
    /* Verify chip identity via WHO_AM_I */
    uint8_t who = 0;
    CHECK(read_reg_u8(&dev->i2c_dev, REG_WHO_AM_I, &who));

    switch (who)
    {
        case MPU6500_WHO_AM_I_VAL:
            dev->chip = MPU9250_CHIP_MPU6500;
            break;
        case MPU9250_WHO_AM_I_VAL:
            dev->chip = MPU9250_CHIP_MPU9250;
            break;
        case MPU9255_WHO_AM_I_VAL:
            dev->chip = MPU9250_CHIP_MPU9255;
            break;
        default:
            dev->chip = MPU9250_CHIP_UNKNOWN;
            ESP_LOGE(TAG, "Unexpected WHO_AM_I=0x%02X (expected 0x70/0x71/0x73)", who);
            return ESP_ERR_NOT_FOUND;
    }

    /* Hardware reset */
    CHECK(write_reg_u8(&dev->i2c_dev, REG_PWR_MGMT_1, BIT_PWR_MGMT_1_H_RESET));
    vTaskDelay(pdMS_TO_TICKS(100));

    /* Wake up and select best available clock source (auto PLL) */
    CHECK(write_reg_u8(&dev->i2c_dev, REG_PWR_MGMT_1, BIT_PWR_MGMT_1_CLKSEL_PLL));
    vTaskDelay(pdMS_TO_TICKS(20));

    /* Enable all accelerometer and gyroscope axes */
    CHECK(write_reg_u8(&dev->i2c_dev, REG_PWR_MGMT_2, 0x00));

    /* Configure DLPF and sample rate divider */
    CHECK(write_reg_u8(&dev->i2c_dev, REG_CONFIG, (uint8_t)(dev->config.dlpf & 0x07)));
    CHECK(write_reg_u8(&dev->i2c_dev, REG_SMPLRT_DIV, dev->config.sample_rate_div));

    /* Configure gyroscope full-scale range (FCHOICE_B = 0b00 to use DLPF_CFG) */
    uint8_t gyro_cfg = (uint8_t)((dev->config.gyro_range & 0x03) << 3);
    CHECK(write_reg_u8(&dev->i2c_dev, REG_GYRO_CONFIG, gyro_cfg));
    dev->gyro_scale = gyro_range_to_scale(dev->config.gyro_range);

    /* Configure accelerometer full-scale range and accel DLPF (ACCEL_FCHOICE_B = 0) */
    uint8_t accel_cfg = (uint8_t)((dev->config.accel_range & 0x03) << 3);
    CHECK(write_reg_u8(&dev->i2c_dev, REG_ACCEL_CONFIG, accel_cfg));
    CHECK(write_reg_u8(&dev->i2c_dev, REG_ACCEL_CONFIG_2, (uint8_t)(dev->config.accel_dlpf & 0x07)));
    dev->accel_scale = accel_range_to_scale(dev->config.accel_range);

    /* Initialize AK8963 magnetometer on 9-axis chips (MPU-9250 / MPU-9255) */
    dev->mag_available = false;
    if (dev->chip == MPU9250_CHIP_MPU9250 || dev->chip == MPU9250_CHIP_MPU9255)
    {
        CHECK(ak8963_init_nolock(dev));
    }

    dev->initialized = true;
    ESP_LOGI(TAG, "Initialized %s at 0x%02X (mag=%s)",
             mpu9250_chip_name(dev->chip),
             dev->i2c_dev.addr,
             dev->mag_available ? "AK8963" : "none");
    return ESP_OK;
}

static esp_err_t read_raw_imu_nolock(mpu9250_t *dev, mpu9250_vec3_raw_t *accel,
                                     mpu9250_vec3_raw_t *gyro, int16_t *temp)
{
    uint8_t raw[14];
    CHECK(i2c_dev_read_reg(&dev->i2c_dev, REG_ACCEL_XOUT_H, raw, sizeof(raw)));

    if (accel)
    {
        accel->x = be16_to_i16(&raw[0]);
        accel->y = be16_to_i16(&raw[2]);
        accel->z = be16_to_i16(&raw[4]);
    }
    if (temp)
    {
        *temp = be16_to_i16(&raw[6]);
    }
    if (gyro)
    {
        gyro->x = be16_to_i16(&raw[8]);
        gyro->y = be16_to_i16(&raw[10]);
        gyro->z = be16_to_i16(&raw[12]);
    }

    return ESP_OK;
}

static esp_err_t read_mag_raw_nolock(mpu9250_t *dev, mpu9250_vec3_raw_t *mag, bool *overflow)
{
    if (!dev->mag_available)
    {
        return ESP_ERR_NOT_SUPPORTED;
    }

    uint8_t st1 = 0;
    CHECK(read_reg_u8(&dev->mag_dev, AK8963_REG_ST1, &st1));
    if (!(st1 & AK8963_ST1_DRDY))
    {
        return ESP_ERR_NOT_FINISHED;
    }

    /* Burst read 7 bytes: HXL..HZH (6 bytes, little-endian) + ST2 (required to unlock next sample) */
    uint8_t raw[7];
    CHECK(i2c_dev_read_reg(&dev->mag_dev, AK8963_REG_HXL, raw, sizeof(raw)));

    bool ovf = (raw[6] & AK8963_ST2_HOFL) != 0;
    if (overflow)
    {
        *overflow = ovf;
    }

    if (mag)
    {
        mag->x = le16_to_i16(&raw[0]);
        mag->y = le16_to_i16(&raw[2]);
        mag->z = le16_to_i16(&raw[4]);
    }

    return ESP_OK;
}

/* ========================================================================= */
/* Public API                                                                */
/* ========================================================================= */

esp_err_t mpu9250_init_default_config(mpu9250_config_t *config)
{
    CHECK_ARG(config);

    config->accel_range = MPU9250_ACCEL_RANGE_2G;
    config->gyro_range = MPU9250_GYRO_RANGE_250DPS;
    config->dlpf = MPU9250_DLPF_184HZ;
    config->accel_dlpf = MPU9250_ACCEL_DLPF_184HZ;
    config->sample_rate_div = 0; // 1000 / (1 + 0) = 1000 Hz internal IMU ODR
    config->mag_mode = MPU9250_MAG_MODE_OFF;
    config->mag_res = MPU9250_MAG_RES_16BIT;
    return ESP_OK;
}

esp_err_t mpu9250_init_desc(mpu9250_t *dev, uint8_t addr, i2c_port_t port,
                            gpio_num_t sda_gpio, gpio_num_t scl_gpio)
{
    CHECK_ARG(dev);

    if (addr != MPU9250_I2C_ADDR_LOW && addr != MPU9250_I2C_ADDR_HIGH)
    {
        ESP_LOGE(TAG, "Invalid I2C address 0x%02X (use 0x68 or 0x69)", addr);
        return ESP_ERR_INVALID_ARG;
    }

    memset(dev, 0, sizeof(*dev));

    dev->i2c_dev.port = port;
    dev->i2c_dev.addr = addr;
    dev->i2c_dev.cfg.sda_io_num = sda_gpio;
    dev->i2c_dev.cfg.scl_io_num = scl_gpio;
#if HELPER_TARGET_IS_ESP32
    dev->i2c_dev.cfg.master.clk_speed = MPU9250_I2C_FREQ_HZ;
#endif

    dev->mag_dev.port = port;
    dev->mag_dev.addr = MPU9250_AK8963_I2C_ADDR;
    dev->mag_dev.cfg.sda_io_num = sda_gpio;
    dev->mag_dev.cfg.scl_io_num = scl_gpio;
#if HELPER_TARGET_IS_ESP32
    dev->mag_dev.cfg.master.clk_speed = MPU9250_I2C_FREQ_HZ;
#endif

    dev->mag_asa[0] = 1.0f;
    dev->mag_asa[1] = 1.0f;
    dev->mag_asa[2] = 1.0f;

    return i2c_dev_create_mutex(&dev->i2c_dev);
}

esp_err_t mpu9250_free_desc(mpu9250_t *dev)
{
    CHECK_ARG(dev);

    dev->initialized = false;
    dev->mag_available = false;

    if (dev->i2c_dev.mutex)
    {
        esp_err_t err = i2c_dev_delete_mutex(&dev->i2c_dev);
        dev->i2c_dev.mutex = NULL;
        return err;
    }
    return ESP_OK;
}

esp_err_t mpu9250_init(mpu9250_t *dev, const mpu9250_config_t *config)
{
    CHECK_ARG(dev);

    if (config)
    {
        dev->config = *config;
    }
    else
    {
        CHECK(mpu9250_init_default_config(&dev->config));
    }

    I2C_DEV_TAKE_MUTEX(&dev->i2c_dev);
    I2C_DEV_CHECK(&dev->i2c_dev, configure_nolock(dev));
    I2C_DEV_GIVE_MUTEX(&dev->i2c_dev);

    return ESP_OK;
}

esp_err_t mpu9250_reset(mpu9250_t *dev)
{
    CHECK_ARG(dev);

    I2C_DEV_TAKE_MUTEX(&dev->i2c_dev);
    I2C_DEV_CHECK(&dev->i2c_dev, configure_nolock(dev));
    I2C_DEV_GIVE_MUTEX(&dev->i2c_dev);

    return ESP_OK;
}

esp_err_t mpu9250_get_who_am_i(mpu9250_t *dev, uint8_t *who_am_i)
{
    CHECK_ARG(dev && who_am_i);

    I2C_DEV_TAKE_MUTEX(&dev->i2c_dev);
    I2C_DEV_CHECK(&dev->i2c_dev, read_reg_u8(&dev->i2c_dev, REG_WHO_AM_I, who_am_i));
    I2C_DEV_GIVE_MUTEX(&dev->i2c_dev);

    return ESP_OK;
}

esp_err_t mpu9250_set_sleep(mpu9250_t *dev, bool sleep)
{
    CHECK_ARG(dev);

    I2C_DEV_TAKE_MUTEX(&dev->i2c_dev);

    uint8_t pwr = 0;
    I2C_DEV_CHECK(&dev->i2c_dev, read_reg_u8(&dev->i2c_dev, REG_PWR_MGMT_1, &pwr));
    if (sleep)
    {
        pwr |= BIT_PWR_MGMT_1_SLEEP;
    }
    else
    {
        pwr &= (uint8_t)(~BIT_PWR_MGMT_1_SLEEP);
    }
    I2C_DEV_CHECK(&dev->i2c_dev, write_reg_u8(&dev->i2c_dev, REG_PWR_MGMT_1, pwr));

    I2C_DEV_GIVE_MUTEX(&dev->i2c_dev);
    return ESP_OK;
}

esp_err_t mpu9250_set_accel_range(mpu9250_t *dev, mpu9250_accel_range_t range)
{
    CHECK_ARG(dev);

    I2C_DEV_TAKE_MUTEX(&dev->i2c_dev);

    uint8_t reg = (uint8_t)((range & 0x03) << 3);
    I2C_DEV_CHECK(&dev->i2c_dev, write_reg_u8(&dev->i2c_dev, REG_ACCEL_CONFIG, reg));
    dev->config.accel_range = range;
    dev->accel_scale = accel_range_to_scale(range);

    I2C_DEV_GIVE_MUTEX(&dev->i2c_dev);
    return ESP_OK;
}

esp_err_t mpu9250_set_gyro_range(mpu9250_t *dev, mpu9250_gyro_range_t range)
{
    CHECK_ARG(dev);

    I2C_DEV_TAKE_MUTEX(&dev->i2c_dev);

    uint8_t reg = (uint8_t)((range & 0x03) << 3);
    I2C_DEV_CHECK(&dev->i2c_dev, write_reg_u8(&dev->i2c_dev, REG_GYRO_CONFIG, reg));
    dev->config.gyro_range = range;
    dev->gyro_scale = gyro_range_to_scale(range);

    I2C_DEV_GIVE_MUTEX(&dev->i2c_dev);
    return ESP_OK;
}

esp_err_t mpu9250_read_raw_imu(mpu9250_t *dev, mpu9250_vec3_raw_t *accel,
                               mpu9250_vec3_raw_t *gyro, int16_t *temp)
{
    CHECK_ARG(dev);
    if (!dev->initialized)
    {
        return ESP_ERR_INVALID_STATE;
    }

    I2C_DEV_TAKE_MUTEX(&dev->i2c_dev);
    I2C_DEV_CHECK(&dev->i2c_dev, read_raw_imu_nolock(dev, accel, gyro, temp));
    I2C_DEV_GIVE_MUTEX(&dev->i2c_dev);

    return ESP_OK;
}

esp_err_t mpu9250_read_imu(mpu9250_t *dev, mpu9250_vec3_t *accel,
                           mpu9250_vec3_t *gyro, float *temp_c)
{
    CHECK_ARG(dev);
    if (!dev->initialized)
    {
        return ESP_ERR_INVALID_STATE;
    }

    mpu9250_vec3_raw_t raw_a = { 0 };
    mpu9250_vec3_raw_t raw_g = { 0 };
    int16_t raw_t = 0;

    I2C_DEV_TAKE_MUTEX(&dev->i2c_dev);
    I2C_DEV_CHECK(&dev->i2c_dev, read_raw_imu_nolock(dev,
                                                     accel ? &raw_a : NULL,
                                                     gyro ? &raw_g : NULL,
                                                     temp_c ? &raw_t : NULL));
    float a_scale = dev->accel_scale;
    float g_scale = dev->gyro_scale;
    I2C_DEV_GIVE_MUTEX(&dev->i2c_dev);

    if (accel)
    {
        accel->x = (float)raw_a.x * a_scale;
        accel->y = (float)raw_a.y * a_scale;
        accel->z = (float)raw_a.z * a_scale;
    }
    if (gyro)
    {
        gyro->x = (float)raw_g.x * g_scale;
        gyro->y = (float)raw_g.y * g_scale;
        gyro->z = (float)raw_g.z * g_scale;
    }
    if (temp_c)
    {
        *temp_c = ((float)raw_t / MPU9250_TEMP_SENSITIVITY) + MPU9250_TEMP_OFFSET_C;
    }

    return ESP_OK;
}

esp_err_t mpu9250_read_mag_raw(mpu9250_t *dev, mpu9250_vec3_raw_t *mag, bool *overflow)
{
    CHECK_ARG(dev && mag);
    if (!dev->initialized)
    {
        return ESP_ERR_INVALID_STATE;
    }

    I2C_DEV_TAKE_MUTEX(&dev->i2c_dev);
    I2C_DEV_CHECK(&dev->i2c_dev, read_mag_raw_nolock(dev, mag, overflow));
    I2C_DEV_GIVE_MUTEX(&dev->i2c_dev);

    return ESP_OK;
}

esp_err_t mpu9250_read_mag(mpu9250_t *dev, mpu9250_vec3_t *mag)
{
    CHECK_ARG(dev && mag);
    if (!dev->initialized)
    {
        return ESP_ERR_INVALID_STATE;
    }

    mpu9250_vec3_raw_t raw_m = { 0 };
    bool overflow = false;

    I2C_DEV_TAKE_MUTEX(&dev->i2c_dev);
    I2C_DEV_CHECK(&dev->i2c_dev, read_mag_raw_nolock(dev, &raw_m, &overflow));
    float scale = dev->mag_scale;
    float asa0 = dev->mag_asa[0];
    float asa1 = dev->mag_asa[1];
    float asa2 = dev->mag_asa[2];
    I2C_DEV_GIVE_MUTEX(&dev->i2c_dev);

    if (overflow)
    {
        return ESP_ERR_INVALID_RESPONSE;
    }

    mag->x = (float)raw_m.x * asa0 * scale;
    mag->y = (float)raw_m.y * asa1 * scale;
    mag->z = (float)raw_m.z * asa2 * scale;

    return ESP_OK;
}

esp_err_t mpu9250_read_all(mpu9250_t *dev, mpu9250_data_t *data)
{
    CHECK_ARG(dev && data);
    if (!dev->initialized)
    {
        return ESP_ERR_INVALID_STATE;
    }

    memset(data, 0, sizeof(*data));

    mpu9250_vec3_raw_t raw_a = { 0 };
    mpu9250_vec3_raw_t raw_g = { 0 };
    mpu9250_vec3_raw_t raw_m = { 0 };
    int16_t raw_t = 0;
    bool mag_ovf = false;
    esp_err_t mag_err = ESP_ERR_NOT_SUPPORTED;

    I2C_DEV_TAKE_MUTEX(&dev->i2c_dev);
    I2C_DEV_CHECK(&dev->i2c_dev, read_raw_imu_nolock(dev, &raw_a, &raw_g, &raw_t));

    if (dev->mag_available)
    {
        mag_err = read_mag_raw_nolock(dev, &raw_m, &mag_ovf);
    }

    float a_scale = dev->accel_scale;
    float g_scale = dev->gyro_scale;
    float m_scale = dev->mag_scale;
    float asa0 = dev->mag_asa[0];
    float asa1 = dev->mag_asa[1];
    float asa2 = dev->mag_asa[2];
    I2C_DEV_GIVE_MUTEX(&dev->i2c_dev);

    data->accel.x = (float)raw_a.x * a_scale;
    data->accel.y = (float)raw_a.y * a_scale;
    data->accel.z = (float)raw_a.z * a_scale;

    data->gyro.x = (float)raw_g.x * g_scale;
    data->gyro.y = (float)raw_g.y * g_scale;
    data->gyro.z = (float)raw_g.z * g_scale;

    data->temp_c = ((float)raw_t / MPU9250_TEMP_SENSITIVITY) + MPU9250_TEMP_OFFSET_C;

    if (mag_err == ESP_OK && !mag_ovf)
    {
        data->mag.x = (float)raw_m.x * asa0 * m_scale;
        data->mag.y = (float)raw_m.y * asa1 * m_scale;
        data->mag.z = (float)raw_m.z * asa2 * m_scale;
        data->mag_valid = true;
    }

    return ESP_OK;
}

const char *mpu9250_chip_name(mpu9250_chip_t chip)
{
    switch (chip)
    {
        case MPU9250_CHIP_MPU6500: return "MPU-6500";
        case MPU9250_CHIP_MPU9250: return "MPU-9250";
        case MPU9250_CHIP_MPU9255: return "MPU-9255";
        default:                   return "UNKNOWN";
    }
}
