#ifndef MESH_TELEMETRY_H
#define MESH_TELEMETRY_H

#include "DataManager.h"
#include <stddef.h>
#include <stdint.h>

int mesh_telemetry_build(char *buffer, size_t capacity, DataManager_t *data,
                         uint32_t sequence);
int mesh_telemetry_build_binary(uint8_t *buffer, size_t capacity,
                                DataManager_t *data, uint32_t sequence);
int mesh_telemetry_build_root_status_binary(
    uint8_t *buffer, size_t capacity, DataManager_t *data, uint8_t wifi_channel,
    uint8_t connected_nodes, uint8_t uart_queue_used, uint8_t uart_queue_total,
    uint32_t uptime_s, uint32_t rx_frames, uint32_t queued_frames,
    uint32_t dropped_frames, uint32_t free_heap_kb);
int mesh_telemetry_build_sensor_v4_float(
    uint8_t *buffer, size_t capacity, uint8_t port, uint8_t sensor_type,
    uint8_t field_count, const float *values, uint16_t rate_hz,
    uint32_t sequence);
int mesh_telemetry_build_node_status_v5(
    uint8_t *buffer, size_t capacity, DataManager_t *data, bool rail_5v,
    bool rail_3v3, bool event_triggered, int8_t parent_rssi, uint8_t io_mask,
    uint32_t sequence, uint32_t uptime_s, uint32_t free_heap_kb);
void mesh_telemetry_extract_origin(const uint8_t *frame, size_t length,
                                   char *mac, size_t mac_capacity,
                                   uint32_t *sequence, int *level);

#endif /* MESH_TELEMETRY_H */
