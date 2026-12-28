idf_component_register(
    SRCS
        "MeshManager.c"
        "private/mesh_highrate.c"
        "private/mesh_network.c"
        "private/mesh_pairing.c"
        "private/mesh_stream_parser.c"
        "private/mesh_tcp_transport.c"
        "private/mesh_telemetry.c"
    INCLUDE_DIRS "include"
    PRIV_INCLUDE_DIRS "private"
    REQUIRES espressif__mesh_lite espressif__iot_bridge DataManager SensorManager SensorRegistry TimeManager PowerManager ActuatorManager StorageManager json esp_timer driver mbedtls nvs_flash
)
