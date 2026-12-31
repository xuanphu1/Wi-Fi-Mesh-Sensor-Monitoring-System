#include "SD_Card.h"
#include "driver/gpio.h"
#include "driver/spi_common.h"
#include "driver/spi_master.h"
#include "esp_attr.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

sdmmc_card_t *sdcard = NULL; // Global handle for SD API wrappers
static bool s_sd_bus_ready = false;

static void sd_set_cs_idle_high(void)
{
    gpio_config_t cs_cfg = {
        .pin_bit_mask = 1ULL << CONFIG_CS_SDCARD,
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&cs_cfg);
    gpio_set_level(CONFIG_CS_SDCARD, 1);
}

/**
 * Send >= 128 dummy SPI clocks (16 bytes of 0xFF) at 400 kHz with CS held HIGH.
 * Per SD Physical Spec, cards (especially picky 32GB SDHC cards) require >= 74
 * clock cycles with CS=HIGH after power-up to cleanly enter SPI mode.
 */
static void sd_send_wakeup_clocks(spi_host_device_t host_id)
{
    sd_set_cs_idle_high();
    spi_device_interface_config_t dev_cfg = {
        .clock_speed_hz = 400000,
        .mode = 0,
        .spics_io_num = -1,
        .queue_size = 1,
    };
    spi_device_handle_t dummy_dev = NULL;
    if (spi_bus_add_device(host_id, &dev_cfg, &dummy_dev) != ESP_OK)
    {
        return;
    }
    DMA_ATTR static uint8_t s_ff_buf[16];
    memset(s_ff_buf, 0xFF, sizeof(s_ff_buf));
    spi_transaction_t t = {
        .length = sizeof(s_ff_buf) * 8U,
        .tx_buffer = s_ff_buf,
    };
    (void)spi_device_polling_transmit(dummy_dev, &t);
    (void)spi_bus_remove_device(dummy_dev);
}

static void sd_probe_raw_cmd0(spi_host_device_t host_id)
{
    sd_set_cs_idle_high();
    int miso_idle = gpio_get_level(CONFIG_MISO_SDCARD);

    spi_device_interface_config_t dev_cfg = {
        .clock_speed_hz = 200000,
        .mode = 0,
        .spics_io_num = -1,
        .queue_size = 1,
    };
    spi_device_handle_t dev = NULL;
    if (spi_bus_add_device(host_id, &dev_cfg, &dev) != ESP_OK)
    {
        printf("[SD ] raw CMD0 probe: spi_bus_add_device failed\n");
        return;
    }

    DMA_ATTR static uint8_t tx_buf[24];
    DMA_ATTR static uint8_t rx_buf[24];

    /* 1. Send 80+ dummy clocks with CS=HIGH */
    memset(tx_buf, 0xFF, 10);
    memset(rx_buf, 0x00, 10);
    spi_transaction_t t_wake = {
        .length = 10 * 8U,
        .tx_buffer = tx_buf,
        .rx_buffer = rx_buf,
    };
    (void)spi_device_polling_transmit(dev, &t_wake);

    /* 2. Assert CS=LOW, send CMD0 (0x40 00 00 00 00 95) + 10 dummy bytes */
    gpio_set_level(CONFIG_CS_SDCARD, 0);
    tx_buf[0] = 0xFF;
    tx_buf[1] = 0x40;
    tx_buf[2] = 0x00;
    tx_buf[3] = 0x00;
    tx_buf[4] = 0x00;
    tx_buf[5] = 0x00;
    tx_buf[6] = 0x95;
    memset(&tx_buf[7], 0xFF, 10);
    memset(rx_buf, 0x00, 17);
    spi_transaction_t t_cmd0 = {
        .length = 17 * 8U,
        .tx_buffer = tx_buf,
        .rx_buffer = rx_buf,
    };
    esp_err_t tx_err = spi_device_polling_transmit(dev, &t_cmd0);
    gpio_set_level(CONFIG_CS_SDCARD, 1);

    (void)spi_bus_remove_device(dev);

    printf("[SD ] raw CMD0 probe (200kHz, err=0x%x): MISO_idle=%d, RX[7..16]=%02X %02X %02X %02X %02X %02X %02X %02X %02X %02X\n",
           (unsigned)tx_err, miso_idle,
           rx_buf[7], rx_buf[8], rx_buf[9], rx_buf[10], rx_buf[11],
           rx_buf[12], rx_buf[13], rx_buf[14], rx_buf[15], rx_buf[16]);
}

static esp_err_t init_sd_card_internal(bool quiet)
{
    if (sdcard != NULL)
    {
        return ESP_OK;
    }

    esp_vfs_fat_sdmmc_mount_config_t mount_config = {
        .format_if_mount_failed = false,
        .max_files = 4,
        .allocation_unit_size = 16 * 1024};

    sdmmc_host_t host = SDSPI_HOST_DEFAULT();
    host.slot = CONFIG_SPI_HOST_SDCARD;
    host.command_timeout_ms = 1000;

    if (!quiet)
    {
        printf("[SD ] initSDCard: host.slot=%d (CS=%d, MISO=%d, MOSI=%d, CLK=%d)\n",
               (int)host.slot, (int)CONFIG_CS_SDCARD, (int)CONFIG_MISO_SDCARD,
               (int)CONFIG_MOSI_SDCARD, (int)CONFIG_CLK_SDCARD);
    }

    sd_set_cs_idle_high();

    if (!s_sd_bus_ready)
    {
        /* Explicitly configure MISO via gpio_config() ONLY before spi_bus_initialize()
         * so ESP32 RTC IO mux (e.g. GPIO34/ADC1_CH6) is deinitialized without later
         * detaching GPIO34 from the SPI GPIO matrix on retry/remount calls. */
        gpio_config_t miso_cfg = {
            .pin_bit_mask = 1ULL << CONFIG_MISO_SDCARD,
            .mode = GPIO_MODE_INPUT,
            .pull_up_en = GPIO_IS_VALID_OUTPUT_GPIO(CONFIG_MISO_SDCARD) ? GPIO_PULLUP_ENABLE : GPIO_PULLUP_DISABLE,
            .pull_down_en = GPIO_PULLDOWN_DISABLE,
            .intr_type = GPIO_INTR_DISABLE,
        };
        gpio_config(&miso_cfg);

        if (GPIO_IS_VALID_OUTPUT_GPIO(CONFIG_MOSI_SDCARD))
        {
            gpio_set_pull_mode(CONFIG_MOSI_SDCARD, GPIO_PULLUP_ONLY);
        }

        spi_bus_config_t bus_cfg = {
            .mosi_io_num = CONFIG_MOSI_SDCARD,
            .miso_io_num = CONFIG_MISO_SDCARD,
            .sclk_io_num = CONFIG_CLK_SDCARD,
            .quadwp_io_num = -1,
            .quadhd_io_num = -1,
            .max_transfer_sz = 4000,
        };

        esp_err_t bus_ret = spi_bus_initialize(host.slot, &bus_cfg, SPI_DMA_CH_AUTO);
        if (bus_ret != ESP_OK && bus_ret != ESP_ERR_INVALID_STATE)
        {
            if (!quiet)
            {
                printf("Failed to initialize SPI bus. Err: 0x%x\n", bus_ret);
            }
            return bus_ret;
        }
        s_sd_bus_ready = true;
    }

    sdspi_device_config_t slot_config = SDSPI_DEVICE_CONFIG_DEFAULT();
    slot_config.gpio_cs = CONFIG_CS_SDCARD;
    slot_config.host_id = host.slot;

    if (quiet)
    {
        esp_log_level_set("sdmmc_cmd", ESP_LOG_NONE);
        esp_log_level_set("sdspi_transaction", ESP_LOG_NONE);
        esp_log_level_set("sdmmc_common", ESP_LOG_NONE);
        esp_log_level_set("vfs_fat_sdmmc", ESP_LOG_NONE);
        esp_log_level_set("diskio_sdmmc", ESP_LOG_NONE);
    }

    /*
     * Adaptive SPI frequency ladder:
     * MSEMS-Node routes SPI through GPIO Matrix (MISO=GPIO34 has no internal pull-up),
     * so 20 MHz default often times out (0x107) on slower 32GB SDHC cards.
     * Step down automatically from 10 MHz -> 4 MHz -> 1 MHz -> 400 kHz.
     */
    static const uint32_t k_full_freqs_khz[] = {10000, 4000, 1000, 400};
    static const uint32_t k_quiet_freqs_khz[] = {4000, 400};
    const uint32_t *freqs = quiet ? k_quiet_freqs_khz : k_full_freqs_khz;
    size_t freq_count = quiet ? (sizeof(k_quiet_freqs_khz) / sizeof(k_quiet_freqs_khz[0]))
                              : (sizeof(k_full_freqs_khz) / sizeof(k_full_freqs_khz[0]));

    esp_err_t ret = ESP_FAIL;
    uint32_t mounted_khz = 0;

    for (size_t i = 0; i < freq_count; i++)
    {
        host.max_freq_khz = (int)freqs[i];
        sd_send_wakeup_clocks((spi_host_device_t)host.slot);
        ret = esp_vfs_fat_sdspi_mount(MOUNT_POINT, &host, &slot_config, &mount_config, &sdcard);
        if (ret == ESP_OK)
        {
            mounted_khz = freqs[i];
            break;
        }
        sdcard = NULL;
        sd_set_cs_idle_high();
        /* ESP_FAIL means SPI init succeeded but FATFS mount failed (e.g. exFAT/GPT); no need to slow SPI */
        if (ret == ESP_FAIL)
        {
            break;
        }
        if (i + 1U < freq_count)
        {
            vTaskDelay(pdMS_TO_TICKS(quiet ? 25 : 60));
        }
    }

    if (quiet)
    {
        esp_log_level_set("sdmmc_cmd", ESP_LOG_ERROR);
        esp_log_level_set("sdspi_transaction", ESP_LOG_ERROR);
        esp_log_level_set("sdmmc_common", ESP_LOG_ERROR);
        esp_log_level_set("vfs_fat_sdmmc", ESP_LOG_ERROR);
        esp_log_level_set("diskio_sdmmc", ESP_LOG_ERROR);
    }

    if (ret != ESP_OK)
    {
        sdcard = NULL;
        sd_set_cs_idle_high();
        if (!quiet)
        {
            if (ret == ESP_FAIL)
            {
                printf("Failed to mount filesystem (err: 0x%x) -> Card SPI OK, check FAT32/MBR format (not exFAT/GPT)!\n", ret);
            }
            else
            {
                sd_probe_raw_cmd0((spi_host_device_t)host.slot);
                printf("Failed to mount SD card after fallback down to 400 kHz (err: 0x%x) -> Check slot/3.3V cap/10k pull-up on MISO GPIO%d or card SPI support.\n",
                       ret, (int)CONFIG_MISO_SDCARD);
            }
        }
        return ret;
    }

    printf("SD Card mounted successfully at %lu kHz (SPI host=%d)!\n",
           (unsigned long)mounted_khz, (int)host.slot);
    sdmmc_card_print_info(stdout, sdcard);
    return ESP_OK;
}

esp_err_t initSDCard(void)
{
    return init_sd_card_internal(false);
}

esp_err_t initSDCardQuiet(void)
{
    return init_sd_card_internal(true);
}

void deinitSDCard(void)
{
    if (sdcard != NULL)
    {
        esp_vfs_fat_sdcard_unmount(MOUNT_POINT, sdcard);
        sdcard = NULL;
    }
    sd_set_cs_idle_high();
}

bool isSD_CardMounted(void)
{
    return (sdcard != NULL);
}

esp_err_t writeSD_Card(const char *filename, const char *data)
{
    char path[128];
    snprintf(path, sizeof(path), "%s/%s", MOUNT_POINT, filename);

    FILE *f = fopen(path, "w"); // truncate / create
    if (f == NULL)
    {
        printf("Failed to open file %s for writing\n", path);
        return ESP_FAIL;
    }
    fprintf(f, "%s", data);
    fclose(f);
    printf("Wrote to file %s\n", path);
    return ESP_OK;
}

esp_err_t writeFinalFileSD_Card(const char *filename, const char *data)
{
    char path[128];
    snprintf(path, sizeof(path), "%s/%s", MOUNT_POINT, filename);

    FILE *f = fopen(path, "a+"); // append
    if (f == NULL)
    {
        printf("Failed to open file %s for writing\n", path);
        return ESP_FAIL;
    }
    fprintf(f, "%s\n", data);
    fclose(f);
    // printf("Wrote to file %s\n", path);
    return ESP_OK;
}

esp_err_t readSD_Card(const char *filename, char *out_buf, size_t buf_size)
{
    char path[128];
    snprintf(path, sizeof(path), "%s/%s", MOUNT_POINT, filename);

    FILE *f = fopen(path, "r");
    if (f == NULL)
    {
        printf("Failed to open file %s for reading\n", path);
        return ESP_FAIL;
    }
    if (fgets(out_buf, buf_size, f) == NULL)
    {
        printf("File %s is empty or error.\n", path);
        fclose(f);
        return ESP_FAIL;
    }
    fclose(f);
    printf("Read from file %s: %s\n", path, out_buf);
    return ESP_OK;
}

esp_err_t renameSD_Card(const char *oldname, const char *newname)
{
    char oldpath[128];
    char newpath[128];
    snprintf(oldpath, sizeof(oldpath), "%s/%s", MOUNT_POINT, oldname);
    snprintf(newpath, sizeof(newpath), "%s/%s", MOUNT_POINT, newname);

    // Source must exist
    struct stat st;
    if (stat(oldpath, &st) != 0)
    {
        printf("File %s does not exist, cannot rename\n", oldpath);
        return ESP_FAIL;
    }

    // Remove destination if it already exists
    if (stat(newpath, &st) == 0)
    {
        printf("Destination %s exists, removing first\n", newpath);
        unlink(newpath);
    }

    // rename()
    if (rename(oldpath, newpath) != 0)
    {
        printf("rename failed\n");
        return ESP_FAIL;
    }

    printf("Renamed %s -> %s\n", oldpath, newpath);
    return ESP_OK;
}

esp_err_t getSD_CardSpaceKB(uint32_t *total_kb, uint32_t *free_kb)
{
    if (total_kb == NULL || free_kb == NULL)
    {
        return ESP_ERR_INVALID_ARG;
    }
    *total_kb = 0;
    *free_kb = 0;
    if (sdcard == NULL) return ESP_FAIL;

    uint64_t total_bytes = 0;
    uint64_t free_bytes = 0;
    esp_err_t ret = esp_vfs_fat_info(MOUNT_POINT, &total_bytes, &free_bytes);
    if (ret != ESP_OK)
    {
        return ret;
    }

    *total_kb = (uint32_t)(total_bytes / 1024ULL);
    *free_kb = (uint32_t)(free_bytes / 1024ULL);
    return ESP_OK;
}