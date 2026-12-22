idf_component_register(
    SRCS "StorageManager.c"
    INCLUDE_DIRS "."
    REQUIRES SD_Card TimeManager DataManager ErrorCodes esp_timer nvs_flash mbedtls esp_app_format esp_wifi
)
