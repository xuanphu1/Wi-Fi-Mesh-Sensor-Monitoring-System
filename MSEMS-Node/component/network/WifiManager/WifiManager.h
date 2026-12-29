#ifndef __WIFI_MANAGER_H__
#define __WIFI_MANAGER_H__

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "esp_wifi.h"
#include "esp_event.h"
#include "esp_log.h"
#include "lwip/err.h"
#include "lwip/sockets.h"
#include "lwip/sys.h"
#include <lwip/netdb.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/event_groups.h"
#include "esp_netif.h"
#include "esp_system.h"
#include "esp_http_server.h"

#include "cJSON.h"
#include "DataManager.h"

/** Gắn state Wi-Fi để cập nhật STA status khi nhận event. */
void wifi_manager_attach_state(dm_wifi_t *wifi_state);

// WiFi event group bits
#define WIFI_CONNECTED_BIT BIT0
#define WIFI_FAIL_BIT BIT1
#define WIFI_AP_MODE_BIT BIT2
#define WIFI_STA_LINKED_BIT BIT3

// WiFi configuration
#define AP_SSID CONFIG_AP_SSID
#define AP_PASSWORD CONFIG_AP_PASSWORD
#define AP_CHANNEL CONFIG_AP_CHANNEL
#define AP_MAX_CONN 4
#define DNS_PORT 53
#define DNS_MAX_LEN 512
#define WIFI_RECONNECT_INTERVAL_MS 5000

typedef void (*wifi_local_ws_state_cb_t)(bool connected);
typedef void (*wifi_local_ws_rx_cb_t)(const char *data, size_t len);

void wifi_init_sta(void);
void wifi_init_direct_ap(void);
void wifi_init_setup_portal(void);
bool wifi_manager_connect_sta(const char *ssid, const char *password, uint32_t timeout_ms);
void wifi_connect_task(void *pvParameters);
void wifi_manager_task(void *pvParameters);
bool wifi_manager_stop_tasks(void);
bool is_wifi_connected(void);
bool is_wifi_connecting(void);
bool wifi_manager_is_ap_active(void);
bool wifi_manager_is_direct_ap_mode(void);
void wifi_manager_get_mac(uint8_t mac[6]);
int8_t wifi_manager_get_rssi(void);
const char *wifi_manager_get_ap_ssid(void);
const char *wifi_manager_get_ap_ip(void);
const char *wifi_manager_get_connected_ssid(void);

/* Local SoftAP WebSocket Server (ws://192.168.4.1/ws) */
void wifi_manager_register_local_ws_callbacks(wifi_local_ws_state_cb_t state_cb,
                                              wifi_local_ws_rx_cb_t rx_cb);
bool wifi_manager_local_ws_is_connected(void);
int wifi_manager_local_ws_send_text(const char *text, size_t len);
int wifi_manager_local_ws_send_bin(const uint8_t *data, size_t len);

#endif // __WIFI_MANAGER_H__
