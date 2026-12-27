idf_component_register(
    SRCS "ScreenManager.c"
    INCLUDE_DIRS "."
    REQUIRES "ssd1306" "i2cdev" "PinManager" "DataManager" "BitManager" "TimeManager" "WifiManager" "ErrorCodes" "MeshManager" "SystemPerfomance" "espressif__mesh_lite" "esp_wifi" "FunctionManager"
)
