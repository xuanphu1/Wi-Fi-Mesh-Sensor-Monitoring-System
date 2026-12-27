#include "SD_Card.h"
#include "driver/gpio.h"
#include "driver/spi_common.h"
#include "esp_log.h"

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

        // DMA channel 2 for SPI host (see IDF SD SPI examples)
        esp_err_t bus_ret = spi_bus_initialize(host.slot, &bus_cfg, 2);
        if (bus_ret != ESP_OK && bus_ret != ESP_ERR_INVALID_STATE)
        {
            if (!quiet)
            {
                printf("Failed to initialize VSPI bus (DMA ch 2). Err: 0x%x\n", bus_ret);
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

    esp_err_t ret = esp_vfs_fat_sdspi_mount(MOUNT_POINT, &host, &slot_config, &mount_config, &sdcard);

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
            printf("Failed to mount filesystem. err: 0x%x\n", ret);
        }
        return ret;
    }

    printf("SD Card mounted successfully on VSPI (DMA ch 2)!\n");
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