idf_component_register(
    SRCS "InternetManager.c"
    INCLUDE_DIRS "."
    REQUIRES DataManager ErrorCodes WifiManager MeshManager WebSocKetHandle esp_wifi esp_netif nvs_flash espressif__iot_bridge
)
