#include "SD_Card.h"
#include "driver/gpio.h"
#include "driver/spi_common.h"
#include "driver/spi_master.h"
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
    uint8_t ff_buf[16];
    memset(ff_buf, 0xFF, sizeof(ff_buf));
    spi_transaction_t t = {
        .length = sizeof(ff_buf) * 8U,
        .tx_buffer = ff_buf,
    };
    (void)spi_device_polling_transmit(dummy_dev, &t);
    (void)spi_bus_remove_device(dummy_dev);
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

    sd_set_cs_idle_high();
    if (GPIO_IS_VALID_OUTPUT_GPIO(CONFIG_MISO_SDCARD))
    {
        gpio_set_pull_mode(CONFIG_MISO_SDCARD, GPIO_PULLUP_ONLY);
    }
    if (GPIO_IS_VALID_OUTPUT_GPIO(CONFIG_MOSI_SDCARD))
    {
        gpio_set_pull_mode(CONFIG_MOSI_SDCARD, GPIO_PULLUP_ONLY);
    }

    if (!s_sd_bus_ready)
    {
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