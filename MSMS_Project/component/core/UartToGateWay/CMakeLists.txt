idf_component_register(
    SRCS "UartToGateWay.c"
    INCLUDE_DIRS "."
    REQUIRES DataManager ErrorCodes InternetManager MeshManager PinManager ProcessingDataMesh SensorRegistry TimeManager json driver UartResourceManager
)
