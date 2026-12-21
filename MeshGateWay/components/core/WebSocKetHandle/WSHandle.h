/*
 * SPDX-License-Identifier: Apache-2.0
 */

#ifndef WS_HANDLE_H
#define WS_HANDLE_H

#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>
#include "esp_err.h"
#include "esp_websocket_client.h"
#include "app_state.h"
#include "telemetry_types.h"
#include "uart_protocol.h"
#include "system_metrics.h"
#include "hardware_state.h"

typedef struct
{
    dm_ws_t *ws;
    dm_telemetry_t *telemetry;
    dm_uart_t *uart;
    dm_metrics_t *metrics;
    dm_hw_t *hw;
} ws_handler_ctx_t;

/** Gắn state WS để cập nhật URL cache + trạng thái kết nối. */
void websocket_attach_state(dm_ws_t *ws_state);

void SendSignalRegister(void);
/* Legacy declaration: currently unused and intentionally not implemented. */
void DataToSever(dm_telemetry_t *telemetry);
void WebSocket_Handler(void *pvParameter);

/** URL chỉ trong RAM (không flash). */
esp_err_t save_ws_url(const char *url);
const char *get_ws_url(void);
bool websocket_is_connected(void);
bool websocket_send_binary_frame(const uint8_t *data, size_t len);
uint32_t websocket_get_reconnect_count(void);
void ws_send_gateway_outage_event(const char *start_iso, const char *end_iso,
                                  uint32_t duration_s, const char *reason,
                                  uint32_t buffered_frames);
void ws_send_time_sync_request(void);
bool websocket_is_time_synced(void);

typedef enum {
    WEBSOCKET_TARGET_CUSTOM = 0,
    WEBSOCKET_TARGET_LOCAL,
    WEBSOCKET_TARGET_SERVER,
} websocket_target_t;

esp_err_t websocket_select_target(websocket_target_t target);
websocket_target_t websocket_get_selected_target(void);

#endif /* WS_HANDLE_H */
