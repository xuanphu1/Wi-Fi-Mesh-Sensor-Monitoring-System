idf_component_register(
    SRCS "UartToNode.c"
         "stress_monitor.c"
    INCLUDE_DIRS "."
    REQUIRES Datamanager driver esp_timer json LinkListData FOTAManager WifiManager SdStorage
)
