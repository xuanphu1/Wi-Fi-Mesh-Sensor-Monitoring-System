#include <stdio.h>
#include <string.h>
#include "SD_Card.h"
#include "driver/gpio.h"
#include "driver/spi_common.h"
#include "driver/spi_master.h"
#include "esp_attr.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

sdmmc_card_t *sdcard = NULL; // Toàn cục để hàm nào cũng dùng được
static bool s_sd_bus_ready = false;
static int s_sd_host_slot = SPI2_HOST;

static void sd_card_set_cs_idle_high(void)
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

static void sd_card_send_wakeup_clocks(spi_host_device_t host_id)
{
    sd_card_set_cs_idle_high();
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

esp_err_t sd_card_init_bus(void)
{
    if (s_sd_bus_ready)
    {
        return ESP_OK;
    }

#if defined(CONFIG_IDF_TARGET_ESP32) || defined(CONFIG_IDF_TARGET_ESP32S2) || \
    defined(CONFIG_IDF_TARGET_ESP32S3) || defined(CONFIG_IDF_TARGET_ESP32C3)
    s_sd_host_slot = SPI2_HOST;
#else
    s_sd_host_slot = CONFIG_SPI_HOST_SDCARD;
#endif

    spi_bus_config_t bus_cfg = {
        .mosi_io_num = CONFIG_MOSI_SDCARD,
        .miso_io_num = CONFIG_MISO_SDCARD,
        .sclk_io_num = CONFIG_CLK_SDCARD,
        .quadwp_io_num = -1,
        .quadhd_io_num = -1,
        .max_transfer_sz = 4000,
    };

    // Đảm bảo CS idle HIGH và bật pull-up MISO/MOSI để tránh MISO thả nổi đọc 0x00 (busy)
    // gây treo/chờ timeout dài khi không cắm thẻ SD.
    sd_card_set_cs_idle_high();
    gpio_set_pull_mode(CONFIG_MISO_SDCARD, GPIO_PULLUP_ONLY);
    gpio_set_pull_mode(CONFIG_MOSI_SDCARD, GPIO_PULLUP_ONLY);

    esp_err_t ret = spi_bus_initialize(s_sd_host_slot, &bus_cfg, SPI_DMA_CH_AUTO);
    if (ret == ESP_OK)
    {
        s_sd_bus_ready = true;
        return ESP_OK;
    }
    if (ret == ESP_ERR_INVALID_STATE)
    {
        printf("[SD ] spi bus already initialized, reuse it.\n");
        s_sd_bus_ready = true;
        return ESP_OK;
    }

    printf("[SD ] Failed to initialize SPI bus. Err: 0x%x\n", ret);
    return ret;
}

static esp_err_t init_sd_card_internal(bool quiet)
{
    if (sdcard != NULL)
    {
        return ESP_OK;
    }

    esp_err_t ret = sd_card_init_bus();
    if (ret != ESP_OK)
    {
        return ret;
    }

    esp_vfs_fat_sdmmc_mount_config_t mount_config = {
        .format_if_mount_failed = false,
        .max_files = 5,
        .allocation_unit_size = 16 * 1024};

    sdmmc_host_t host = SDSPI_HOST_DEFAULT();
    host.slot = s_sd_host_slot;
    host.command_timeout_ms = 1000;

    if (!quiet)
    {
        printf("[SD ] initSDCard: host.slot=%d (CS=%d, MISO=%d MOSI=%d CLK=%d)\n",
               host.slot, CONFIG_CS_SDCARD, CONFIG_MISO_SDCARD, CONFIG_MOSI_SDCARD, CONFIG_CLK_SDCARD);
    }

    sd_card_set_cs_idle_high();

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

    static const uint32_t k_full_freqs_khz[] = {10000, 4000, 1000, 400};
    static const uint32_t k_quiet_freqs_khz[] = {4000, 400};
    const uint32_t *freqs = quiet ? k_quiet_freqs_khz : k_full_freqs_khz;
    size_t freq_count = quiet ? (sizeof(k_quiet_freqs_khz) / sizeof(k_quiet_freqs_khz[0]))
                              : (sizeof(k_full_freqs_khz) / sizeof(k_full_freqs_khz[0]));

    uint32_t mounted_khz = 0;
    ret = ESP_FAIL;

    for (size_t i = 0; i < freq_count; i++)
    {
        host.max_freq_khz = (int)freqs[i];
        sd_card_send_wakeup_clocks((spi_host_device_t)host.slot);
        ret = esp_vfs_fat_sdspi_mount(MOUNT_POINT, &host, &slot_config, &mount_config, &sdcard);
        if (ret == ESP_OK)
        {
            mounted_khz = freqs[i];
            break;
        }
        sdcard = NULL;
        sd_card_set_cs_idle_high();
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
        sd_card_set_cs_idle_high();
        /*
         * QUAN TRỌNG (ESP32 + ESP-IDF 5.2): KHÔNG gọi spi_bus_free(host.slot) ở đây!
         * Trong spi_common.c / spi_ll.h trên ESP32, spi_bus_free() tắt bit
         * DPORT_SPI_DMA_CLK_EN dùng chung cho CẢ SPI2 (SD) và SPI3 (màn hình TFT),
         * khiến SPI3 DMA của màn hình bị treo/đơ vĩnh viễn ngay khi mount SD thất bại.
         */
        if (!quiet)
        {
            if (ret == ESP_FAIL)
            {
                printf("[SD ] Card SPI OK, but FAT32 mount failed (err: 0x%x) -> check FAT32/MBR format (not exFAT/GPT)!\n", ret);
            }
            else
            {
                printf("[SD ] Failed to mount SD card after fallback down to 400 kHz (err: 0x%x).\n", ret);
            }
        }
        return ret;
    }

    printf("[SD ] SD Card mounted successfully at %lu kHz (host.slot=%d)\n",
           (unsigned long)mounted_khz, host.slot);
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
    /* Giữ nguyên SPI2 bus (không gọi spi_bus_free) để không tắt DPORT_SPI_DMA_CLK_EN của TFT SPI3. */
    sd_card_set_cs_idle_high();
}

bool isSD_CardMounted(void)
{
    return (sdcard != NULL);
}

esp_err_t writeSD_Card(const char *filename, const char *data)
{
    if (sdcard == NULL) return ESP_FAIL;
    char path[128];
    snprintf(path, sizeof(path), "%s/%s", MOUNT_POINT, filename);

    FILE *f = fopen(path, "w"); // Ghi đè file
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
    if (sdcard == NULL) return ESP_FAIL;
    char path[128];
    snprintf(path, sizeof(path), "%s/%s", MOUNT_POINT, filename);

    FILE *f = fopen(path, "a+"); // Ghi đè file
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
    if (sdcard == NULL) return ESP_FAIL;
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
    if (sdcard == NULL) return ESP_FAIL;
    char oldpath[128];
    char newpath[128];
    snprintf(oldpath, sizeof(oldpath), "%s/%s", MOUNT_POINT, oldname);
    snprintf(newpath, sizeof(newpath), "%s/%s", MOUNT_POINT, newname);

    // Kiểm tra file gốc có tồn tại không
    struct stat st;
    if (stat(oldpath, &st) != 0)
    {
        printf("File %s không tồn tại, không thể rename!\n", oldpath);
        return ESP_FAIL;
    }

    // Nếu file mới đã tồn tại thì xóa đi
    if (stat(newpath, &st) == 0)
    {
        printf("File đích %s đã tồn tại, sẽ bị xóa!\n", newpath);
        unlink(newpath);
    }

    // Đổi tên file
    if (rename(oldpath, newpath) != 0)
    {
        printf("Đổi tên file thất bại!\n");
        return ESP_FAIL;
    }

    printf("Đã đổi tên file từ %s sang %s\n", oldpath, newpath);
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