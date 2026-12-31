/**
 * @file mpu9250.h
 * @brief ESP-IDF I2C driver for MPU-9250, MPU-6500, and MPU-9255 IMUs (via i2cdev)
 *
 * Supports:
 * - Auto chip detection via WHO_AM_I (MPU-6500: 0x70, MPU-9250: 0x71, MPU-9255: 0x73)
 * - 3-axis accelerometer, 3-axis gyroscope, and internal temperature sensor
 * - Integrated AK8963 3-axis magnetometer over I2C bypass (MPU-9250 / MPU-9255)
 * - Shared thread-safe legacy I2C bus through i2cdev
 */
#ifndef __MPU9250_H__
#define __MPU9250_H__

#include <stdbool.h>
#include <stdint.h>
#include <esp_err.h>
#include <i2cdev.h>

#ifdef __cplusplus
extern "C" {
#endif

/** Default I2C addresses for MPU-9250 / MPU-6500 / MPU-9255 */
#define MPU9250_I2C_ADDR_LOW      0x68 //!< AD0 pin tied to GND
#define MPU9250_I2C_ADDR_HIGH     0x69 //!< AD0 pin tied to VCC

/** AK8963 magnetometer I2C address (accessible in bypass mode) */
#define MPU9250_AK8963_I2C_ADDR   0x0C

/** Expected WHO_AM_I values */
#define MPU6500_WHO_AM_I_VAL      0x70
#define MPU9250_WHO_AM_I_VAL      0x71
#define MPU9255_WHO_AM_I_VAL      0x73

/** Detected IMU variant */
typedef enum
{
    MPU9250_CHIP_UNKNOWN = 0,
    MPU9250_CHIP_MPU6500, //!< 6-axis IMU (WHO_AM_I = 0x70)
    MPU9250_CHIP_MPU9250, //!< 9-axis IMU (WHO_AM_I = 0x71, includes AK8963)
    MPU9250_CHIP_MPU9255, //!< 9-axis IMU (WHO_AM_I = 0x73, includes AK8963)
} mpu9250_chip_t;

/** Accelerometer full-scale range */
typedef enum
{
    MPU9250_ACCEL_RANGE_2G = 0,  //!< +/- 2 g
    MPU9250_ACCEL_RANGE_4G = 1,  //!< +/- 4 g
    MPU9250_ACCEL_RANGE_8G = 2,  //!< +/- 8 g
    MPU9250_ACCEL_RANGE_16G = 3, //!< +/- 16 g
} mpu9250_accel_range_t;

/** Gyroscope full-scale range */
typedef enum
{
    MPU9250_GYRO_RANGE_250DPS = 0,  //!< +/- 250 deg/s
    MPU9250_GYRO_RANGE_500DPS = 1,  //!< +/- 500 deg/s
    MPU9250_GYRO_RANGE_1000DPS = 2, //!< +/- 1000 deg/s
    MPU9250_GYRO_RANGE_2000DPS = 3, //!< +/- 2000 deg/s
} mpu9250_gyro_range_t;

/** Gyroscope & temperature digital low-pass filter bandwidth (CONFIG.DLPF_CFG) */
typedef enum
{
    MPU9250_DLPF_250HZ = 0, //!< 250 Hz BW (8 kHz internal rate)
    MPU9250_DLPF_184HZ = 1, //!< 184 Hz BW (1 kHz internal rate)
    MPU9250_DLPF_92HZ  = 2, //!< 92 Hz BW  (1 kHz internal rate)
    MPU9250_DLPF_41HZ  = 3, //!< 41 Hz BW  (1 kHz internal rate)
    MPU9250_DLPF_20HZ  = 4, //!< 20 Hz BW  (1 kHz internal rate)
    MPU9250_DLPF_10HZ  = 5, //!< 10 Hz BW  (1 kHz internal rate)
    MPU9250_DLPF_5HZ   = 6, //!< 5 Hz BW   (1 kHz internal rate)
} mpu9250_dlpf_t;

/** Accelerometer digital low-pass filter bandwidth (ACCEL_CONFIG_2.A_DLPFCFG) */
typedef enum
{
    MPU9250_ACCEL_DLPF_460HZ = 0, //!< 460 Hz BW
    MPU9250_ACCEL_DLPF_184HZ = 1, //!< 184 Hz BW
    MPU9250_ACCEL_DLPF_92HZ  = 2, //!< 92 Hz BW
    MPU9250_ACCEL_DLPF_41HZ  = 3, //!< 41 Hz BW
    MPU9250_ACCEL_DLPF_20HZ  = 4, //!< 20 Hz BW
    MPU9250_ACCEL_DLPF_10HZ  = 5, //!< 10 Hz BW
    MPU9250_ACCEL_DLPF_5HZ   = 6, //!< 5 Hz BW
} mpu9250_accel_dlpf_t;

/** AK8963 magnetometer measurement mode */
typedef enum
{
    MPU9250_MAG_MODE_OFF = 0,       //!< Magnetometer disabled / power-down
    MPU9250_MAG_MODE_CONT_8HZ = 1,  //!< Continuous measurement mode 1 (8 Hz)
    MPU9250_MAG_MODE_CONT_100HZ = 2,//!< Continuous measurement mode 2 (100 Hz)
} mpu9250_mag_mode_t;

/** AK8963 magnetometer ADC resolution */
typedef enum
{
    MPU9250_MAG_RES_14BIT = 0, //!< 14-bit output (~0.6 uT/LSB)
    MPU9250_MAG_RES_16BIT = 1, //!< 16-bit output (~0.15 uT/LSB)
} mpu9250_mag_res_t;

/** Sensor configuration parameters */
typedef struct
{
    mpu9250_accel_range_t accel_range; //!< Accelerometer full-scale range
    mpu9250_gyro_range_t gyro_range;   //!< Gyroscope full-scale range
    mpu9250_dlpf_t dlpf;               //!< Gyro/temp DLPF bandwidth
    mpu9250_accel_dlpf_t accel_dlpf;   //!< Accel DLPF bandwidth
    uint8_t sample_rate_div;           //!< SMPLRT_DIV: rate = 1 kHz / (1 + div) when DLPF 1..6
    mpu9250_mag_mode_t mag_mode;       //!< Magnetometer operating mode (ignored on MPU-6500)
    mpu9250_mag_res_t mag_res;         //!< Magnetometer output resolution
} mpu9250_config_t;

/** Raw signed 16-bit 3-axis vector */
typedef struct
{
    int16_t x;
    int16_t y;
    int16_t z;
} mpu9250_vec3_raw_t;

/** Scaled floating-point 3-axis vector */
typedef struct
{
    float x;
    float y;
    float z;
} mpu9250_vec3_t;

/**
 * Combined scaled measurement data.
 *
 * Note: Accel (g) and Gyro (deg/s) are in the MPU die frame.
 * Magnetometer (uT) is in the AK8963 die frame (relative to MPU frame:
 * mag_mpu_x = mag.y, mag_mpu_y = mag.x, mag_mpu_z = -mag.z).
 */
typedef struct
{
    mpu9250_vec3_t accel; //!< Acceleration in g
    mpu9250_vec3_t gyro;  //!< Angular velocity in deg/s
    mpu9250_vec3_t mag;   //!< Magnetic flux density in uT (valid when mag_valid == true)
    float temp_c;         //!< Die temperature in degrees Celsius
    bool mag_valid;       //!< True if fresh, non-overflow magnetometer data was read
} mpu9250_data_t;

/** MPU9250/6500/9255 device descriptor */
typedef struct
{
    i2c_dev_t i2c_dev;         //!< Primary I2C device (0x68 or 0x69)
    i2c_dev_t mag_dev;         //!< AK8963 I2C device (0x0C in bypass mode)
    mpu9250_chip_t chip;       //!< Detected chip variant
    mpu9250_config_t config;   //!< Active configuration
    float accel_scale;         //!< g per LSB
    float gyro_scale;          //!< deg/s per LSB
    float mag_scale;           //!< uT per LSB
    float mag_asa[3];          //!< AK8963 factory Fuse ROM sensitivity adjustments
    bool mag_available;        //!< True if AK8963 detected and initialized
    bool initialized;          //!< True after successful mpu9250_init()
} mpu9250_t;

/**
 * @brief Populate default sensor configuration (+/-2g, +/-250 dps, 41 Hz DLPF, 100 Hz rate, AK8963 16-bit 100 Hz)
 */
esp_err_t mpu9250_init_default_config(mpu9250_config_t *config);

/**
 * @brief Initialize I2C device descriptors and mutexes (does not talk to hardware yet)
 *
 * @param dev      Device descriptor
 * @param addr     I2C address (MPU9250_I2C_ADDR_LOW or MPU9250_I2C_ADDR_HIGH)
 * @param port     I2C port number
 * @param sda_gpio SDA GPIO pin
 * @param scl_gpio SCL GPIO pin
 * @return ESP_OK on success
 */
esp_err_t mpu9250_init_desc(mpu9250_t *dev, uint8_t addr, i2c_port_t port,
                            gpio_num_t sda_gpio, gpio_num_t scl_gpio);

/**
 * @brief Free device descriptor mutexes
 */
esp_err_t mpu9250_free_desc(mpu9250_t *dev);

/**
 * @brief Probe, reset, detect chip variant (MPU6500/9250/9255), configure IMU, and initialize AK8963 if present
 *
 * @param dev    Device descriptor (initialized via mpu9250_init_desc)
 * @param config Configuration parameters, or NULL to use defaults
 * @return ESP_OK on success, ESP_ERR_NOT_FOUND if WHO_AM_I does not match MPU6500/9250/9255
 */
esp_err_t mpu9250_init(mpu9250_t *dev, const mpu9250_config_t *config);

/**
 * @brief Hardware reset the IMU and re-apply current configuration
 */
esp_err_t mpu9250_reset(mpu9250_t *dev);

/**
 * @brief Read WHO_AM_I register (0x75)
 */
esp_err_t mpu9250_get_who_am_i(mpu9250_t *dev, uint8_t *who_am_i);

/**
 * @brief Enter or exit sleep mode (PWR_MGMT_1.SLEEP)
 */
esp_err_t mpu9250_set_sleep(mpu9250_t *dev, bool sleep);

/**
 * @brief Change accelerometer full-scale range at runtime
 */
esp_err_t mpu9250_set_accel_range(mpu9250_t *dev, mpu9250_accel_range_t range);

/**
 * @brief Change gyroscope full-scale range at runtime
 */
esp_err_t mpu9250_set_gyro_range(mpu9250_t *dev, mpu9250_gyro_range_t range);

/**
 * @brief Burst-read raw accelerometer, gyroscope, and temperature registers (14 bytes)
 *
 * Any output pointer may be NULL if that field is not needed.
 */
esp_err_t mpu9250_read_raw_imu(mpu9250_t *dev, mpu9250_vec3_raw_t *accel,
                               mpu9250_vec3_raw_t *gyro, int16_t *temp);

/**
 * @brief Read scaled accelerometer (g), gyroscope (deg/s), and temperature (C)
 *
 * Any output pointer may be NULL if that field is not needed.
 */
esp_err_t mpu9250_read_imu(mpu9250_t *dev, mpu9250_vec3_t *accel,
                           mpu9250_vec3_t *gyro, float *temp_c);

/**
 * @brief Read raw magnetometer sample from AK8963
 *
 * @param dev      Device descriptor
 * @param[out] mag Raw 16-bit magnetic field counts
 * @param[out] overflow Optional flag set to true if magnetic overflow (ST2.HOFL) occurred
 * @return ESP_OK on success, ESP_ERR_NOT_SUPPORTED if AK8963 unavailable,
 *         ESP_ERR_NOT_FINISHED if data is not ready yet (ST1.DRDY == 0)
 */
esp_err_t mpu9250_read_mag_raw(mpu9250_t *dev, mpu9250_vec3_raw_t *mag, bool *overflow);

/**
 * @brief Read scaled magnetometer sample in microtesla (uT) with Fuse ROM ASA correction
 *
 * @return ESP_OK on success, ESP_ERR_NOT_SUPPORTED if AK8963 unavailable,
 *         ESP_ERR_NOT_FINISHED if data not ready, ESP_ERR_INVALID_RESPONSE on magnetic overflow
 */
esp_err_t mpu9250_read_mag(mpu9250_t *dev, mpu9250_vec3_t *mag);

/**
 * @brief Read accel, gyro, temp, and magnetometer (if available & ready) into a single struct
 *
 * If the chip is an MPU-6500 or magnetometer data is not ready / overflowed, IMU fields
 * are still populated and data->mag_valid is set to false (returns ESP_OK).
 */
esp_err_t mpu9250_read_all(mpu9250_t *dev, mpu9250_data_t *data);

/**
 * @brief Get human-readable string for detected chip variant
 */
const char *mpu9250_chip_name(mpu9250_chip_t chip);

#ifdef __cplusplus
}
#endif

#endif /* __MPU9250_H__ */
