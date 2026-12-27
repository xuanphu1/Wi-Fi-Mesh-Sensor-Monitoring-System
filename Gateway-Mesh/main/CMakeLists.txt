idf_component_register(
    SRCS "MeshGateWay.c"
    INCLUDE_DIRS "."
    REQUIRES Datamanager PowerManager SystemMonitor ScreenManager SD_Card SdStorage UartToNode
             nvs_flash spiffs WifiManager WebSocKetHandle DS3231 FOTAManager
)
