idf_component_register(
    SRCS "SdStorage.c"
    INCLUDE_DIRS "."
    REQUIRES SD_Card Datamanager esp_timer
)
