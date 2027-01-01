#include "mesh_tcp_transport.h"

#include "ActuatorManager.h"
#include "ErrorCodes.h"
#include "MeshManager.h"
#include "PowerManager.h"
#include "SensorManager.h"
#include "SensorRegistry.h"
#include "StorageManager.h"
#include "TimeManager.h"
#include "cJSON.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_mesh_lite.h"
#include "esp_netif.h"
#include "esp_random.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "mesh_highrate.h"
#include "mesh_pairing.h"
#include "mesh_telemetry.h"
#include "sdkconfig.h"
#include <arpa/inet.h>
#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <lwip/inet.h>
#include <lwip/sockets.h>
#include <net/if.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

#ifndef CONFIG_MESH_TCP_PORT
#define CONFIG_MESH_TCP_PORT 8070
#endif
#ifndef CONFIG_MESH_TCP_CONNECT_TIMEOUT_MS
#define CONFIG_MESH_TCP_CONNECT_TIMEOUT_MS 5000
#endif
#ifndef CONFIG_MESH_ROOT_FALLBACK_IP
#define CONFIG_MESH_ROOT_FALLBACK_IP "192.168.5.1"
#endif

#define BASE_TELEMETRY_STATUS_INTERVAL_MS 1000
#define NODE_STATUS_INTERVAL_MS 2000
#define ROOT_STATUS_INTERVAL_MS 3000
#define ROOT_STRESS_NODE_TIMEOUT_US (3000LL * 1000LL)

typedef struct {
  bool in_use;
  char mac[18];
  uint8_t mesh_level;
  uint16_t target_hz;
  uint16_t actual_hz;
  bool has_seq;
  uint32_t last_seq;
  uint32_t rx_batches;
  uint32_t lost_batches;
  int64_t rate_win_start_us;
  uint32_t rate_win_samples;
  int64_t last_seen_us;
} root_stress_slot_t;

static root_stress_slot_t s_root_stress[MESH_ROOT_STRESS_MAX_NODES];
static portMUX_TYPE s_root_stress_mux = portMUX_INITIALIZER_UNLOCKED;

static bool root_extract_u32(const char *hdr, const char *key, uint32_t *out) {
  const char *p = strstr(hdr, key);
  if (p == NULL) {
    return false;
  }
  p += strlen(key);
  while (*p == ' ' || *p == '\t') {
    p++;
  }
  if (!isdigit((unsigned char)*p)) {
    return false;
  }
  *out = (uint32_t)strtoul(p, NULL, 10);
  return true;
}

static void root_stress_prune_locked(int64_t now_us) {
  for (size_t i = 0; i < MESH_ROOT_STRESS_MAX_NODES; i++) {
    if (s_root_stress[i].in_use &&
        (now_us - s_root_stress[i].last_seen_us) > ROOT_STRESS_NODE_TIMEOUT_US) {
      s_root_stress[i].in_use = false;
    }
  }
}

static void root_stress_record(const char *mac, uint32_t sequence, int level,
                               uint16_t freq_hz, uint32_t cnt_u32) {
  if (mac == NULL || mac[0] == '\0') {
    return;
  }
  if (cnt_u32 == 0) {
    cnt_u32 = 1;
  }
  if (freq_hz > MESH_SEND_FREQ_MAX_HZ) {
    freq_hz = MESH_SEND_FREQ_MAX_HZ;
  }
  int64_t now_us = esp_timer_get_time();

  taskENTER_CRITICAL(&s_root_stress_mux);
  root_stress_prune_locked(now_us);

  int slot_idx = -1;
  int free_idx = -1;
  int oldest_idx = 0;
  int64_t oldest_us = INT64_MAX;
  for (int i = 0; i < MESH_ROOT_STRESS_MAX_NODES; i++) {
    if (s_root_stress[i].in_use) {
      if (strcmp(s_root_stress[i].mac, mac) == 0) {
        slot_idx = i;
        break;
      }
      if (s_root_stress[i].last_seen_us < oldest_us) {
        oldest_us = s_root_stress[i].last_seen_us;
        oldest_idx = i;
      }
    } else if (free_idx < 0) {
      free_idx = i;
    }
  }

  if (slot_idx < 0) {
    slot_idx = (free_idx >= 0) ? free_idx : oldest_idx;
    memset(&s_root_stress[slot_idx], 0, sizeof(s_root_stress[slot_idx]));
    s_root_stress[slot_idx].in_use = true;
    strncpy(s_root_stress[slot_idx].mac, mac,
            sizeof(s_root_stress[slot_idx].mac) - 1U);
    s_root_stress[slot_idx].rate_win_start_us = now_us;
  }

  root_stress_slot_t *s = &s_root_stress[slot_idx];
  if ((freq_hz > 0 && s->target_hz != 0 && s->target_hz != freq_hz) ||
      (s->has_seq && sequence == 1U && s->last_seq > 1U)) {
    s->has_seq = false;
    s->last_seq = 0;
    s->rx_batches = 0;
    s->lost_batches = 0;
    s->rate_win_start_us = now_us;
    s->rate_win_samples = 0;
    s->actual_hz = freq_hz;
  }

  s->target_hz = freq_hz;
  s->mesh_level = (level > 0) ? (uint8_t)level : 0U;
  s->last_seen_us = now_us;

  if (s->has_seq && sequence > s->last_seq + 1U) {
    s->lost_batches += (sequence - s->last_seq - 1U);
  }
  s->last_seq = sequence;
  s->has_seq = true;
  s->rx_batches++;

  if (s->rx_batches == 1U) {
    s->rate_win_start_us = now_us;
    s->rate_win_samples = 0;
    s->actual_hz = freq_hz;
  } else {
    s->rate_win_samples += cnt_u32;
    int64_t dt_us = now_us - s->rate_win_start_us;
    if (dt_us >= 1000000LL) {
      uint32_t hz = (uint32_t)(((uint64_t)s->rate_win_samples * 1000000ULL +
                                (uint64_t)(dt_us / 2LL)) /
                               (uint64_t)dt_us);
      s->actual_hz = (hz > 65000U) ? 65000U : (uint16_t)hz;
      s->rate_win_start_us = now_us;
      s->rate_win_samples = 0;
    }
  }
  taskEXIT_CRITICAL(&s_root_stress_mux);
}

static void root_stress_ingest_frame(const uint8_t *frame, size_t length,
                                     const char *mac, uint32_t sequence,
                                     int level) {
  if (frame == NULL || length < 24 || mac == NULL || mac[0] == '\0') {
    return;
  }
  char hdr[201];
  size_t copy_len = (length < sizeof(hdr) - 1U) ? length : (sizeof(hdr) - 1U);
  memcpy(hdr, frame, copy_len);
  hdr[copy_len] = '\0';

  if (strstr(hdr, "\"type\":\"burst\"") == NULL ||
      strstr(hdr, "\"st\":1") == NULL) {
    return;
  }

  uint32_t fs_u32 = 0;
  uint32_t cnt_u32 = 1;
  (void)root_extract_u32(hdr, "\"fs\":", &fs_u32);
  (void)root_extract_u32(hdr, "\"cnt\":", &cnt_u32);
  root_stress_record(mac, sequence, level,
                     (fs_u32 > MESH_SEND_FREQ_MAX_HZ) ? MESH_SEND_FREQ_MAX_HZ
                                                      : (uint16_t)fs_u32,
                     cnt_u32);
}

size_t mesh_tcp_transport_get_root_stress_count(void) {
  size_t count = 0;
  int64_t now_us = esp_timer_get_time();
  taskENTER_CRITICAL(&s_root_stress_mux);
  root_stress_prune_locked(now_us);
  for (size_t i = 0; i < MESH_ROOT_STRESS_MAX_NODES; i++) {
    if (s_root_stress[i].in_use) {
      count++;
    }
  }
  taskEXIT_CRITICAL(&s_root_stress_mux);
  return count;
}

bool mesh_tcp_transport_get_root_stress_node(size_t active_index,
                                             mesh_root_stress_node_t *out) {
  if (out == NULL) {
    return false;
  }
  bool found = false;
  int64_t now_us = esp_timer_get_time();
  taskENTER_CRITICAL(&s_root_stress_mux);
  root_stress_prune_locked(now_us);
  size_t cur = 0;
  for (size_t i = 0; i < MESH_ROOT_STRESS_MAX_NODES; i++) {
    if (!s_root_stress[i].in_use) {
      continue;
    }
    if (cur == active_index) {
      const root_stress_slot_t *s = &s_root_stress[i];
      memset(out, 0, sizeof(*out));
      strncpy(out->mac, s->mac, sizeof(out->mac) - 1U);
      out->mesh_level = s->mesh_level;
      out->target_hz = s->target_hz;
      out->actual_hz = s->actual_hz;
      out->rx_batches = s->rx_batches;
      out->lost_batches = s->lost_batches;
      out->last_seq = s->last_seq;
      uint64_t exp_b = (uint64_t)s->rx_batches + (uint64_t)s->lost_batches;
      if (exp_b == 0) {
        out->ok_pct_x10 = 1000U;
      } else {
        uint32_t ok =
            (uint32_t)(((uint64_t)s->rx_batches * 1000ULL + exp_b / 2ULL) /
                       exp_b);
        out->ok_pct_x10 = (ok > 1000U) ? 1000U : (uint16_t)ok;
      }
      found = true;
      break;
    }
    cur++;
  }
  taskEXIT_CRITICAL(&s_root_stress_mux);
  return found;
}

void mesh_tcp_transport_reset_root_stress(void) {
  int64_t now_us = esp_timer_get_time();
  taskENTER_CRITICAL(&s_root_stress_mux);
  for (size_t i = 0; i < MESH_ROOT_STRESS_MAX_NODES; i++) {
    if (s_root_stress[i].in_use) {
      s_root_stress[i].has_seq = false;
      s_root_stress[i].last_seq = 0;
      s_root_stress[i].rx_batches = 0;
      s_root_stress[i].lost_batches = 0;
      s_root_stress[i].rate_win_start_us = now_us;
      s_root_stress[i].rate_win_samples = 0;
    }
  }
  taskEXIT_CRITICAL(&s_root_stress_mux);
}

#define TRANSPORT_EVENT_STOP BIT0
#define TRANSPORT_EVENT_WAKE BIT1
#define TRANSPORT_EVENT_STOPPED BIT2
#define TRANSPORT_POLL_MS 100
#define ROOT_SELECT_POLL_MS 50
#define RECONNECT_MIN_MS 1000
#define RECONNECT_MAX_MS 10000

#define TCP_KEEPALIVE_IDLE_SEC 5
#define TCP_KEEPALIVE_INTVL_SEC 2
#define TCP_KEEPALIVE_CNT 3
#define ROOT_CLIENT_SNDTIMEO_MS 2000
#define ROOT_ACK_MIN_INTERVAL_MS 1500
#define ROOT_CLIENT_IDLE_TIMEOUT_MS 15000
#define NODE_ACK_TIMEOUT_MS 6000
#define NODE_ACK_TIMEOUT_MIN_FRAMES 3
#define BROADCAST_QUEUE_DEPTH 8
#define NODE_TX_QUEUE_DEPTH 2

static const char *TAG = "MeshTCP";

typedef struct {
  mesh_tcp_transport_t *transport;
  int client_index;
} frame_callback_context_t;

typedef struct {
  uint16_t len;
  uint8_t data[MESH_TELEMETRY_FRAME_SIZE + 1];
} mesh_tx_frame_t;

static void close_socket(int *fd) {
  if (fd == NULL || *fd < 0) {
    return;
  }
  shutdown(*fd, SHUT_RDWR);
  close(*fd);
  *fd = -1;
}

static void close_client(mesh_tcp_client_t *client) {
  if (client == NULL) {
    return;
  }
  close_socket(&client->fd);
  memset(client, 0, sizeof(*client));
  client->fd = -1;
}

static void close_all_sockets(mesh_tcp_transport_t *transport) {
  close_socket(&transport->node_socket);
  transport->connected_sta_ip = 0;
  memset(transport->connected_parent_bssid, 0,
         sizeof(transport->connected_parent_bssid));
  transport->tx_since_ack = 0;
  close_socket(&transport->listen_socket);
  if (transport->clients != NULL) {
    for (int i = 0; i < CONFIG_MESH_TCP_MAX_CLIENTS; i++) {
      close_client(&transport->clients[i]);
    }
  }
}

static bool ensure_root_resources(mesh_tcp_transport_t *transport) {
  if (transport == NULL) {
    return false;
  }
  if (transport->clients == NULL) {
    transport->clients = (mesh_tcp_client_t *)calloc(
        CONFIG_MESH_TCP_MAX_CLIENTS, sizeof(mesh_tcp_client_t));
    if (transport->clients == NULL) {
      ESP_LOGE(TAG, "Failed to allocate Root TCP client slots");
      return false;
    }
    for (int i = 0; i < CONFIG_MESH_TCP_MAX_CLIENTS; i++) {
      transport->clients[i].fd = -1;
    }
  }
  if (transport->broadcast_queue == NULL) {
    transport->broadcast_queue =
        xQueueCreate(BROADCAST_QUEUE_DEPTH, sizeof(mesh_tx_frame_t));
    if (transport->broadcast_queue == NULL) {
      ESP_LOGE(TAG, "Failed to allocate Root broadcast queue");
      return false;
    }
  }
  return true;
}

static void wait_transport_poll(mesh_tcp_transport_t *transport,
                                uint32_t delay_ms) {
  if (delay_ms == 0) {
    return;
  }
  if (transport == NULL || transport->events == NULL) {
    vTaskDelay(pdMS_TO_TICKS(delay_ms));
    return;
  }
  EventBits_t bits = xEventGroupWaitBits(
      transport->events, TRANSPORT_EVENT_STOP | TRANSPORT_EVENT_WAKE, pdFALSE,
      pdFALSE, pdMS_TO_TICKS(delay_ms));
  if ((bits & TRANSPORT_EVENT_WAKE) != 0) {
    xEventGroupClearBits(transport->events, TRANSPORT_EVENT_WAKE);
  }
}

static void highrate_wake_transport_cb(void *context) {
  mesh_tcp_transport_t *transport = (mesh_tcp_transport_t *)context;
  if (transport != NULL && transport->running && transport->events != NULL) {
    xEventGroupSetBits(transport->events, TRANSPORT_EVENT_WAKE);
  }
}

static void IRAM_ATTR highrate_wake_transport_isr_cb(
    void *context, BaseType_t *high_task_awoken) {
  mesh_tcp_transport_t *transport = (mesh_tcp_transport_t *)context;
  if (transport != NULL && transport->running && transport->events != NULL) {
    xEventGroupSetBitsFromISR(transport->events, TRANSPORT_EVENT_WAKE,
                              high_task_awoken);
  }
}

static void get_self_sta_mac_str(char out[18]) {
  uint8_t mac[6] = {0};
  if (esp_read_mac(mac, ESP_MAC_WIFI_STA) == ESP_OK) {
    snprintf(out, 18, "%02X:%02X:%02X:%02X:%02X:%02X",
             mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  } else {
    snprintf(out, 18, "00:00:00:00:00:00");
  }
}

static bool node_target_matches_self(const char *target) {
  if (target == NULL || target[0] == '\0' || strcmp(target, "all") == 0 ||
      strcmp(target, "ALL") == 0) {
    return true;
  }
  char self_mac[18];
  get_self_sta_mac_str(self_mac);
  return strcasecmp(target, self_mac) == 0;
}

static int actuator_channel_to_gpio(int channel) {
  switch (channel) {
    case 1:
      return PIN_ACTUATOR_IO1_P1;
    case 2:
      return PIN_ACTUATOR_IO3_P2;
    case 3:
      return PIN_ACTUATOR_IO1_P3;
    default:
      return -1;
  }
}

static void emit_upstream_control_frame(mesh_tcp_transport_t *transport,
                                        const char *json, size_t len) {
  if (transport == NULL || json == NULL || len == 0 ||
      len > MESH_TELEMETRY_FRAME_SIZE) {
    return;
  }
  if (transport->active_role == MESH_ROLE_ROOT) {
    if (transport->gateway_queue != NULL) {
      mesh_gateway_frame_t msg = {
          .src_ip = 0,
          .len = (uint16_t)len,
      };
      memcpy(msg.data, json, len);
      (void)xQueueSend(transport->gateway_queue, &msg, 0);
    }
  } else {
    (void)mesh_tcp_transport_send_node_frame(transport, (const uint8_t *)json,
                                             len);
  }
}

static void pairing_upstream_emit_cb(const char *json, size_t len, void *ctx) {
  emit_upstream_control_frame((mesh_tcp_transport_t *)ctx, json, len);
}

void mesh_tcp_transport_notify_freq_status(mesh_tcp_transport_t *transport) {
  if (transport == NULL || !transport->running) {
    return;
  }
  char self_mac[18];
  get_self_sta_mac_str(self_mac);
  mesh_stress_wave_t w = mesh_highrate_get_stress_wave();
  const char *wave_str = (w == MESH_STRESS_WAVE_SINE)
                             ? "sine"
                             : (w == MESH_STRESS_WAVE_TRIANGLE ? "triangle" : "off");
  char resp[320];
  int resp_len = snprintf(
      resp, sizeof(resp),
      "{\"type\":\"node_freq_status\",\"mac\":\"%s\","
      "\"freq_hz\":%u,\"port_freqs\":[%u,%u,%u],"
      "\"port_read_freqs\":[%.2f,%.2f,%.2f],"
      "\"stress_test\":%s,\"wave\":\"%s\",\"port\":%u,\"nvs_saved\":%s}",
      self_mac, (unsigned)mesh_highrate_get_freq_hz(),
      (unsigned)mesh_highrate_get_port_freq_hz(1),
      (unsigned)mesh_highrate_get_port_freq_hz(2),
      (unsigned)mesh_highrate_get_port_freq_hz(3),
      (double)SensorManager_GetPortReadFreqHz(PORT_1),
      (double)SensorManager_GetPortReadFreqHz(PORT_2),
      (double)SensorManager_GetPortReadFreqHz(PORT_3),
      mesh_highrate_is_stress_test() ? "true" : "false", wave_str,
      (unsigned)mesh_highrate_get_sensor_port(),
      mesh_highrate_has_saved_nvs_config() ? "true" : "false");
  if (resp_len > 0 && (size_t)resp_len < sizeof(resp)) {
    emit_upstream_control_frame(transport, resp, (size_t)resp_len);
  }
}

bool mesh_tcp_transport_handle_control_cmd(mesh_tcp_transport_t *transport,
                                           DataManager_t *data,
                                           const char *json_str, size_t len) {
  if (json_str == NULL || len == 0) {
    return false;
  }
  cJSON *root = cJSON_ParseWithLength(json_str, len);
  if (root == NULL) {
    return false;
  }

  cJSON *type_item = cJSON_GetObjectItem(root, "type");
  if (type_item == NULL || !cJSON_IsString(type_item)) {
    cJSON_Delete(root);
    return false;
  }
  const char *type_str = type_item->valuestring;
  bool is_power = (strcmp(type_str, "node_power_cmd") == 0);
  bool is_actuator = (strcmp(type_str, "node_actuator_cmd") == 0);
  bool is_sd_cmd = (strcmp(type_str, "sd_cmd") == 0);
  if (!is_power && !is_actuator && !is_sd_cmd) {
    cJSON_Delete(root);
    return false;
  }

  if (is_sd_cmd) {
    cJSON *scope_item = cJSON_GetObjectItem(root, "scope");
    if (scope_item != NULL && cJSON_IsString(scope_item) &&
        strcmp(scope_item->valuestring, "gateway") == 0) {
      cJSON_Delete(root);
      return true;
    }
  }

  if (is_power) {
    cJSON *cmd_pre = cJSON_GetObjectItem(root, "command");
    const char *pre_cmd = (cmd_pre != NULL && cJSON_IsString(cmd_pre))
                              ? cmd_pre->valuestring
                              : "";
    if (strcmp(pre_cmd, "mesh_pair_open") == 0 ||
        strcmp(pre_cmd, "mesh_pair_close") == 0 ||
        strcmp(pre_cmd, "mesh_pair_status") == 0 ||
        strcmp(pre_cmd, "mesh_pair_bind") == 0) {
      if (transport != NULL && transport->active_role == MESH_ROLE_ROOT) {
        cJSON *data_obj = cJSON_GetObjectItem(root, "data");
        if (strcmp(pre_cmd, "mesh_pair_open") == 0) {
          uint32_t dur = 60U;
          if (data_obj != NULL && cJSON_IsObject(data_obj)) {
            cJSON *d = cJSON_GetObjectItem(data_obj, "duration_s");
            if (d != NULL && cJSON_IsNumber(d) && d->valueint > 0) {
              dur = (uint32_t)d->valueint;
            }
          }
          mesh_pairing_open_window(dur);
        } else if (strcmp(pre_cmd, "mesh_pair_close") == 0) {
          mesh_pairing_close_window();
        } else if (strcmp(pre_cmd, "mesh_pair_status") == 0) {
          mesh_pairing_emit_status_now();
        } else if (strcmp(pre_cmd, "mesh_pair_bind") == 0) {
          const char *node_mac = NULL;
          if (data_obj != NULL && cJSON_IsObject(data_obj)) {
            cJSON *m = cJSON_GetObjectItem(data_obj, "node_mac");
            if (m == NULL) m = cJSON_GetObjectItem(data_obj, "mac");
            if (m != NULL && cJSON_IsString(m)) {
              node_mac = m->valuestring;
            }
          }
          if (node_mac == NULL) {
            cJSON *m = cJSON_GetObjectItem(root, "node_mac");
            if (m != NULL && cJSON_IsString(m)) {
              node_mac = m->valuestring;
            }
          }
          if (node_mac != NULL) {
            (void)mesh_pairing_send_bind_offer_to_mac(node_mac);
          }
        }
      }
      cJSON_Delete(root);
      return true;
    }
  }

  cJSON *target_item = cJSON_GetObjectItem(root, "targetMac");
  if (target_item == NULL) target_item = cJSON_GetObjectItem(root, "target");
  if (target_item == NULL) target_item = cJSON_GetObjectItem(root, "mac");
  const char *target = (target_item != NULL && cJSON_IsString(target_item))
                           ? target_item->valuestring
                           : "all";
  if (!node_target_matches_self(target)) {
    cJSON_Delete(root);
    return true;
  }

  char self_mac[18];
  get_self_sta_mac_str(self_mac);

  if (is_power) {
    cJSON *cmd_item = cJSON_GetObjectItem(root, "command");
    const char *cmd = (cmd_item != NULL && cJSON_IsString(cmd_item))
                          ? cmd_item->valuestring
                          : "";
    cJSON *data_obj = cJSON_GetObjectItem(root, "data");
    if (strcmp(cmd, "set_power_rails") == 0 && data_obj != NULL &&
        cJSON_IsObject(data_obj)) {
      cJSON *r5 = cJSON_GetObjectItem(data_obj, "rail_5v");
      cJSON *r3 = cJSON_GetObjectItem(data_obj, "rail_3v3");
      if (r5 != NULL && (cJSON_IsBool(r5) || cJSON_IsNumber(r5))) {
        bool en5 = cJSON_IsBool(r5) ? cJSON_IsTrue(r5) : (r5->valueint != 0);
        (void)PowerManager_SetState(POWER_CHANNEL_5V, en5);
      }
      if (r3 != NULL && (cJSON_IsBool(r3) || cJSON_IsNumber(r3))) {
        bool en3 = cJSON_IsBool(r3) ? cJSON_IsTrue(r3) : (r3->valueint != 0);
        (void)PowerManager_SetState(POWER_CHANNEL_3V3, en3);
      }
    } else if (strcmp(cmd, "set_pps_mode") == 0 && data_obj != NULL &&
               cJSON_IsObject(data_obj)) {
      cJSON *pps_item = cJSON_GetObjectItem(data_obj, "pps_enable");
      if (pps_item == NULL) {
        pps_item = cJSON_GetObjectItem(data_obj, "enabled");
      }
      if (pps_item != NULL &&
          (cJSON_IsBool(pps_item) || cJSON_IsNumber(pps_item))) {
        bool en_pps = cJSON_IsBool(pps_item) ? cJSON_IsTrue(pps_item)
                                             : (pps_item->valueint != 0);
        (void)TimeManager_SetPpsEnabled(en_pps);
      }
    } else if (strcmp(cmd, "mesh_pair_unbind") == 0) {
      if (transport != NULL && transport->active_role != MESH_ROLE_ROOT) {
        char resp[128];
        int resp_len = snprintf(
            resp, sizeof(resp),
            "{\"type\":\"mesh_pair_unbound\",\"mac\":\"%s\"}", self_mac);
        if (resp_len > 0 && (size_t)resp_len < sizeof(resp)) {
          emit_upstream_control_frame(transport, resp, (size_t)resp_len);
        }
        ESP_LOGW(TAG, "Remote UNBIND received on %s -> clearing NVS binding & rebooting",
                 self_mac);
        mesh_pairing_unbind_and_reboot(400);
      }
      cJSON_Delete(root);
      return true;
    }

    bool state_5v = PowerManager_GetState(POWER_CHANNEL_5V);
    bool state_3v3 = PowerManager_GetState(POWER_CHANNEL_3V3);
    uint8_t bat_pct = (data != NULL) ? data->objectInfo.batteryInfo.levelPercent : 0;
    bool charging = (data != NULL) ? data->objectInfo.batteryInfo.is_charging : false;
    time_calib_info_t pps_info;
    TimeManager_GetCalibInfo(&pps_info);
    bool pps_enabled = TimeManager_IsPpsEnabled();
    bool pps_active = TimeManager_IsPpsActive();

    char resp[384];
    int resp_len = snprintf(
        resp, sizeof(resp),
        "{\"type\":\"node_power_status\",\"mac\":\"%s\","
        "\"rails\":{\"rail_5v\":%s,\"rail_3v3\":%s},"
        "\"battery\":{\"percent\":%u,\"is_charging\":%s},"
        "\"pps\":{\"enabled\":%s,\"active\":%s,\"state\":%d,"
        "\"gpio\":%d,\"drift_ppm\":%.2f,\"pulses\":%" PRIu32 "}}",
        self_mac, state_5v ? "true" : "false", state_3v3 ? "true" : "false",
        (unsigned)bat_pct, charging ? "true" : "false",
        pps_enabled ? "true" : "false", pps_active ? "true" : "false",
        (int)pps_info.state, pps_info.pps_gpio, pps_info.drift_ppm,
        pps_info.pulse_count);
    if (resp_len > 0 && (size_t)resp_len < sizeof(resp)) {
      emit_upstream_control_frame(transport, resp, (size_t)resp_len);
      ESP_LOGI(TAG, "Executed node_power_cmd (%s) on %s (5V=%d, 3V3=%d, PPS=%d/%d)",
               cmd, self_mac, (int)state_5v, (int)state_3v3,
               (int)pps_enabled, (int)pps_active);
    }
  } else if (is_actuator) {
    (void)ActuatorManager_Init();
    cJSON *action_item = cJSON_GetObjectItem(root, "action");
    const char *action = (action_item != NULL && cJSON_IsString(action_item))
                             ? action_item->valuestring
                             : "";
    if (strcasecmp(action, "EMERGENCY_ALL_OFF") == 0) {
      for (int ch = 1; ch <= 3; ch++) {
        int gpio = actuator_channel_to_gpio(ch);
        if (gpio >= 0) {
          (void)ActuatorManager_SetLevel(gpio, false);
        }
      }
    } else if (strcasecmp(action, "SET_STATE") == 0 ||
               strcasecmp(action, "PULSE") == 0) {
      cJSON *ch_item = cJSON_GetObjectItem(root, "channel");
      cJSON *st_item = cJSON_GetObjectItem(root, "state");
      int ch = (ch_item != NULL && cJSON_IsNumber(ch_item)) ? ch_item->valueint : 0;
      bool en = (st_item != NULL && (cJSON_IsBool(st_item) || cJSON_IsNumber(st_item)))
                    ? (cJSON_IsBool(st_item) ? cJSON_IsTrue(st_item) : (st_item->valueint != 0))
                    : false;
      int gpio = actuator_channel_to_gpio(ch);
      if (gpio >= 0) {
        (void)ActuatorManager_SetLevel(gpio, en);
      }
    }

    bool s1 = false, s2 = false, s3 = false;
    int g1 = actuator_channel_to_gpio(1);
    int g2 = actuator_channel_to_gpio(2);
    int g3 = actuator_channel_to_gpio(3);
    if (g1 >= 0) (void)ActuatorManager_GetLevel(g1, &s1);
    if (g2 >= 0) (void)ActuatorManager_GetLevel(g2, &s2);
    if (g3 >= 0) (void)ActuatorManager_GetLevel(g3, &s3);

    char resp[320];
    int resp_len = snprintf(
        resp, sizeof(resp),
        "{\"type\":\"node_actuator_status\",\"mac\":\"%s\","
        "\"actuators\":["
        "{\"channel\":1,\"state\":%s,\"mode\":\"manual\"},"
        "{\"channel\":2,\"state\":%s,\"mode\":\"manual\"},"
        "{\"channel\":3,\"state\":%s,\"mode\":\"manual\"}]}",
        self_mac, s1 ? "true" : "false", s2 ? "true" : "false",
        s3 ? "true" : "false");
    if (resp_len > 0 && (size_t)resp_len < sizeof(resp)) {
      emit_upstream_control_frame(transport, resp, (size_t)resp_len);
      ESP_LOGI(TAG, "Executed node_actuator_cmd (%s) on %s [1=%d,2=%d,3=%d]",
               action, self_mac, (int)s1, (int)s2, (int)s3);
    }
  } else if (is_sd_cmd) {
    static char s_sd_work[600];
    static char s_sd_resp[860];
    cJSON *act_item = cJSON_GetObjectItem(root, "action");
    cJSON *req_item = cJSON_GetObjectItem(root, "req_id");
    const char *action = (act_item != NULL && cJSON_IsString(act_item))
                             ? act_item->valuestring
                             : "status";
    const char *req_id = (req_item != NULL && cJSON_IsString(req_item))
                             ? req_item->valuestring
                             : "";

    if (strcmp(action, "download") == 0) {
      cJSON *path_item = cJSON_GetObjectItem(root, "path");
      cJSON *off_item = cJSON_GetObjectItem(root, "offset");
      cJSON *sz_item = cJSON_GetObjectItem(root, "chunk_size");
      const char *rel_path = (path_item != NULL && cJSON_IsString(path_item))
                                 ? path_item->valuestring
                                 : "";
      uint32_t offset = (off_item != NULL && cJSON_IsNumber(off_item) && off_item->valuedouble >= 0)
                            ? (uint32_t)off_item->valuedouble
                            : 0U;
      uint16_t chunk_sz = (sz_item != NULL && cJSON_IsNumber(sz_item) && sz_item->valueint > 0)
                              ? (uint16_t)sz_item->valueint
                              : 420U;
      if (chunk_sz > 420U) chunk_sz = 420U;

      uint32_t fsize = 0;
      uint16_t raw_rd = 0;
      bool eof = true;
      esp_err_t rd_err = StorageManager_ReadChunkB64(
          rel_path, offset, chunk_sz, s_sd_work, sizeof(s_sd_work), &fsize, &raw_rd, &eof);
      int n = snprintf(
          s_sd_resp, sizeof(s_sd_resp),
          "{\"type\":\"sd_chunk\",\"scope\":\"node\",\"mac\":\"%s\",\"req_id\":\"%s\","
          "\"ok\":%s,\"path\":\"%s\",\"offset\":%" PRIu32 ",\"size\":%" PRIu32
          ",\"len\":%u,\"eof\":%s,\"b64\":\"%s\"}",
          self_mac, req_id, (rd_err == ESP_OK) ? "true" : "false",
          rel_path, offset, fsize, (unsigned)raw_rd, eof ? "true" : "false",
          (rd_err == ESP_OK) ? s_sd_work : "");
      if (n > 0 && (size_t)n < sizeof(s_sd_resp)) {
        emit_upstream_control_frame(transport, s_sd_resp, (size_t)n);
      }
    } else if (strcmp(action, "list") == 0) {
      cJSON *page_item = cJSON_GetObjectItem(root, "page");
      int page = (page_item != NULL && cJSON_IsNumber(page_item)) ? page_item->valueint : 0;
      bool has_more = false;
      int total = 0;
      esp_err_t lerr = StorageManager_ListFilesJson(
          s_sd_work, sizeof(s_sd_work), page, 5, &has_more, &total);
      sd_storage_status_t st;
      StorageManager_GetStatus(&st);
      int n = snprintf(
          s_sd_resp, sizeof(s_sd_resp),
          "{\"type\":\"sd_resp\",\"scope\":\"node\",\"mac\":\"%s\",\"req_id\":\"%s\","
          "\"action\":\"list\",\"ok\":%s,\"state\":\"%s\",\"mounted\":%s,"
          "\"total_kb\":%" PRIu32 ",\"free_kb\":%" PRIu32 ",\"used_pct\":%u,"
          "\"page\":%d,\"has_more\":%s,\"total\":%d,\"files\":%s}",
          self_mac, req_id, (lerr == ESP_OK) ? "true" : "false",
          StorageManager_StateToStr(st.state), st.mounted ? "true" : "false",
          st.total_kb, st.free_kb, (unsigned)st.used_pct,
          page, has_more ? "true" : "false", total,
          (lerr == ESP_OK) ? s_sd_work : "[]");
      if (n > 0 && (size_t)n < sizeof(s_sd_resp)) {
        emit_upstream_control_frame(transport, s_sd_resp, (size_t)n);
      }
    } else {
      esp_err_t op_err = ESP_OK;
      uint32_t deleted = 0;
      if (strcmp(action, "eject") == 0) {
        op_err = StorageManager_SafeEject();
      } else if (strcmp(action, "mount") == 0) {
        op_err = StorageManager_Remount();
      } else if (strcmp(action, "reset") == 0) {
        op_err = StorageManager_ResetCard(&deleted);
      }
      sd_storage_status_t st;
      StorageManager_GetStatus(&st);
      char resp[512];
      int n = snprintf(
          resp, sizeof(resp),
          "{\"type\":\"sd_resp\",\"scope\":\"node\",\"mac\":\"%s\",\"req_id\":\"%s\","
          "\"action\":\"%s\",\"ok\":%s,\"state\":\"%s\",\"mounted\":%s,"
          "\"total_kb\":%" PRIu32 ",\"free_kb\":%" PRIu32 ",\"used_pct\":%u,"
          "\"boot_cnt\":%" PRIu32 ",\"outage_count\":%" PRIu32 ",\"replayed_frames\":%" PRIu32
          ",\"ram_drops\":%" PRIu32 ",\"cur_dir\":\"%s\",\"cur_file\":\"%s\",\"deleted\":%" PRIu32 "}",
          self_mac, req_id, action, (op_err == ESP_OK) ? "true" : "false",
          StorageManager_StateToStr(st.state), st.mounted ? "true" : "false",
          st.total_kb, st.free_kb, (unsigned)st.used_pct,
          st.boot_cnt, st.outage_count, st.replayed_frames, st.ram_overflow_drops,
          st.cur_dir, st.cur_file, deleted);
      if (n > 0 && (size_t)n < sizeof(resp)) {
        emit_upstream_control_frame(transport, resp, (size_t)n);
      }
    }
  }

  cJSON_Delete(root);
  return true;
}

static void network_change_event_handler(void *arg, esp_event_base_t event_base,
                                         int32_t event_id, void *event_data) {
  mesh_tcp_transport_t *transport = (mesh_tcp_transport_t *)arg;
  if (transport == NULL || !transport->running) {
    return;
  }
  if (transport->node_socket >= 0) {
    if (event_base == IP_EVENT && event_id == IP_EVENT_STA_GOT_IP &&
        event_data != NULL) {
      const ip_event_got_ip_t *got_ip = (const ip_event_got_ip_t *)event_data;
      if (transport->connected_sta_ip != 0 &&
          got_ip->ip_info.ip.addr == transport->connected_sta_ip) {
        return;
      }
    }
    transport->network_changed = true;
  }
  if (transport->events != NULL) {
    xEventGroupSetBits(transport->events, TRANSPORT_EVENT_WAKE);
  }
}

static uint32_t s_node_tx_win_pkts = 0;
static uint32_t s_node_tx_win_samples = 0;
static uint32_t s_node_tx_win_bytes = 0;

static void roll_stats(mesh_tcp_transport_t *transport) {
  TickType_t now = xTaskGetTickCount();
  if ((now - transport->stats_tick) < pdMS_TO_TICKS(1000)) {
    return;
  }
  if (transport->active_role == MESH_ROLE_NODE && s_node_tx_win_pkts > 0U) {
    ESP_LOGI(TAG,
             "Node TX: frames=%" PRIu32 ", samples=%" PRIu32 ", bytes=%" PRIu32
             " (%u Hz)",
             s_node_tx_win_pkts, s_node_tx_win_samples, s_node_tx_win_bytes,
             (unsigned)mesh_highrate_get_freq_hz());
    s_node_tx_win_pkts = 0;
    s_node_tx_win_samples = 0;
    s_node_tx_win_bytes = 0;
  }
  transport->last_stats = transport->counters;
  memset(&transport->counters, 0, sizeof(transport->counters));
  transport->stats_tick = now;
}

static void configure_tcp_socket(int socket_fd, uint32_t snd_timeout_ms) {
  int nodelay = 1;
  setsockopt(socket_fd, IPPROTO_TCP, TCP_NODELAY, &nodelay, sizeof(nodelay));

  int keepalive = 1;
  int keepidle = TCP_KEEPALIVE_IDLE_SEC;
  int keepintvl = TCP_KEEPALIVE_INTVL_SEC;
  int keepcnt = TCP_KEEPALIVE_CNT;
  setsockopt(socket_fd, SOL_SOCKET, SO_KEEPALIVE, &keepalive,
             sizeof(keepalive));
  setsockopt(socket_fd, IPPROTO_TCP, TCP_KEEPIDLE, &keepidle, sizeof(keepidle));
  setsockopt(socket_fd, IPPROTO_TCP, TCP_KEEPINTVL, &keepintvl,
             sizeof(keepintvl));
  setsockopt(socket_fd, IPPROTO_TCP, TCP_KEEPCNT, &keepcnt, sizeof(keepcnt));

  if (snd_timeout_ms > 0) {
    struct timeval timeout = {
        .tv_sec = (time_t)(snd_timeout_ms / 1000U),
        .tv_usec = (suseconds_t)((snd_timeout_ms % 1000U) * 1000U),
    };
    setsockopt(socket_fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
  }
}

static bool send_all(int socket_fd, const uint8_t *data, size_t length) {
  while (length > 0) {
    int sent = send(socket_fd, data, length, 0);
    if (sent > 0) {
      data += sent;
      length -= (size_t)sent;
      continue;
    }
    if (sent < 0 && errno == EINTR) {
      continue;
    }
    return false;
  }
  return true;
}

static bool send_frame_with_newline(int socket_fd, const uint8_t *data,
                                    size_t length) {
  if (socket_fd < 0 || data == NULL || length == 0) {
    return false;
  }
  /* MSBIN v1 binary frames are length-prefixed; do not append '\n' */
  if (mesh_highrate_is_binary_frame(data, length)) {
    return send_all(socket_fd, data, length);
  }
  if (data[length - 1] == '\n') {
    return send_all(socket_fd, data, length);
  }
  if (length <= MESH_TELEMETRY_FRAME_SIZE) {
    uint8_t combined[MESH_TELEMETRY_FRAME_SIZE + 1];
    memcpy(combined, data, length);
    combined[length] = '\n';
    return send_all(socket_fd, combined, length + 1);
  }
  return send_all(socket_fd, data, length) &&
         send_all(socket_fd, (const uint8_t *)"\n", 1);
}

static uint32_t get_current_sta_ip(void) {
  esp_netif_t *station = esp_netif_get_handle_from_ifkey("WIFI_STA_DEF");
  esp_netif_ip_info_t info = {0};
  if (station != NULL && esp_netif_get_ip_info(station, &info) == ESP_OK) {
    return info.ip.addr;
  }
  return 0;
}

static bool get_current_parent_bssid(uint8_t bssid_out[6]) {
  wifi_ap_record_t ap_info = {0};
  if (esp_wifi_sta_get_ap_info(&ap_info) == ESP_OK) {
    memcpy(bssid_out, ap_info.bssid, 6);
    return true;
  }
  memset(bssid_out, 0, 6);
  return false;
}

static bool resolve_root_address(struct sockaddr_in *address, char *text,
                                 size_t text_capacity) {
  if (address == NULL) {
    return false;
  }
  memset(address, 0, sizeof(*address));
  address->sin_family = AF_INET;
  address->sin_port = htons(CONFIG_MESH_TCP_PORT);

  esp_ip_addr_t root_ip = {0};
  if (esp_mesh_lite_get_root_ip(IPADDR_TYPE_V4, &root_ip) == ESP_OK &&
      root_ip.u_addr.ip4.addr != 0) {
    /* libesp_mesh_lite returns root IP in host byte order for level >= 2. */
    address->sin_addr.s_addr = htonl(root_ip.u_addr.ip4.addr);
  } else {
    esp_netif_t *station = esp_netif_get_handle_from_ifkey("WIFI_STA_DEF");
    esp_netif_ip_info_t info = {0};
    /* info.gw.addr is already network byte order and equals root IP only at level 2. */
    if (esp_mesh_lite_get_level() == 2 && station != NULL &&
        esp_netif_get_ip_info(station, &info) == ESP_OK && info.gw.addr != 0) {
      address->sin_addr.s_addr = info.gw.addr;
    } else {
      address->sin_addr.s_addr = inet_addr(CONFIG_MESH_ROOT_FALLBACK_IP);
    }
  }

  if (address->sin_addr.s_addr == INADDR_NONE ||
      address->sin_addr.s_addr == 0) {
    return false;
  }
  if (text != NULL && text_capacity > 0) {
    inet_ntoa_r(address->sin_addr, text, (int)text_capacity);
  }
  return true;
}

static int connect_node_socket(void) {
  struct sockaddr_in address;
  char root_text[16] = {0};
  if (!resolve_root_address(&address, root_text, sizeof(root_text))) {
    return -1;
  }

  int socket_fd = socket(AF_INET, SOCK_STREAM, IPPROTO_IP);
  if (socket_fd < 0) {
    return -1;
  }

  esp_netif_t *station = esp_netif_get_handle_from_ifkey("WIFI_STA_DEF");
  if (station != NULL) {
    struct ifreq interface = {0};
    if (esp_netif_get_netif_impl_name(station, interface.ifr_name) == ESP_OK) {
      setsockopt(socket_fd, SOL_SOCKET, SO_BINDTODEVICE, &interface,
                 sizeof(interface));
    }
  }

  configure_tcp_socket(socket_fd, CONFIG_MESH_TCP_CONNECT_TIMEOUT_MS);

  struct timeval timeout = {
      .tv_sec = CONFIG_MESH_TCP_CONNECT_TIMEOUT_MS / 1000,
      .tv_usec = (CONFIG_MESH_TCP_CONNECT_TIMEOUT_MS % 1000) * 1000,
  };

  int flags = fcntl(socket_fd, F_GETFL, 0);
  if (flags >= 0) {
    fcntl(socket_fd, F_SETFL, flags | O_NONBLOCK);
  }

  int result = connect(socket_fd, (struct sockaddr *)&address, sizeof(address));
  if (result != 0 && errno == EINPROGRESS) {
    fd_set write_set;
    FD_ZERO(&write_set);
    FD_SET(socket_fd, &write_set);
    result = select(socket_fd + 1, NULL, &write_set, NULL, &timeout);
    if (result > 0) {
      int socket_error = 0;
      socklen_t error_length = sizeof(socket_error);
      if (getsockopt(socket_fd, SOL_SOCKET, SO_ERROR, &socket_error,
                     &error_length) != 0 ||
          socket_error != 0) {
        result = -1;
        errno = socket_error;
      } else {
        result = 0;
      }
    } else {
      result = -1;
    }
  }

  if (flags >= 0) {
    fcntl(socket_fd, F_SETFL, flags);
  }
  if (result != 0) {
    ESP_LOGW(TAG, "Connect %s:%d failed: errno=%d", root_text,
             CONFIG_MESH_TCP_PORT, errno);
    close_socket(&socket_fd);
    return -1;
  }

  ESP_LOGI(TAG, "Connected to root %s:%d", root_text, CONFIG_MESH_TCP_PORT);
  return socket_fd;
}

static void schedule_reconnect(mesh_tcp_transport_t *transport) {
  uint32_t jitter = esp_random() % 250;
  transport->next_connect_tick =
      xTaskGetTickCount() +
      pdMS_TO_TICKS(transport->reconnect_backoff_ms + jitter);
  if (transport->reconnect_backoff_ms < RECONNECT_MAX_MS) {
    transport->reconnect_backoff_ms *= 2;
    if (transport->reconnect_backoff_ms > RECONNECT_MAX_MS) {
      transport->reconnect_backoff_ms = RECONNECT_MAX_MS;
    }
  }
  transport->counters.reconnects++;
}

static void reset_node_connection(mesh_tcp_transport_t *transport,
                                  bool fast_retry) {
  close_socket(&transport->node_socket);
  transport->connected_sta_ip = 0;
  memset(transport->connected_parent_bssid, 0,
         sizeof(transport->connected_parent_bssid));
  transport->tx_since_ack = 0;
  if (fast_retry) {
    transport->reconnect_backoff_ms = RECONNECT_MIN_MS;
  }
  schedule_reconnect(transport);
}

static mesh_downstream_cb_t s_downstream_cb = NULL;

void mesh_tcp_transport_register_downstream_cb(mesh_downstream_cb_t cb) {
  s_downstream_cb = cb;
}

static bool node_handle_incoming_frame(const uint8_t *frame, size_t length,
                                       void *context) {
  mesh_tcp_transport_t *transport = (mesh_tcp_transport_t *)context;
  if (frame == NULL || length == 0) {
    return false;
  }

  char *json_str = strndup((const char *)frame, length);
  if (json_str == NULL) {
    return false;
  }

  cJSON *root = cJSON_Parse(json_str);
  if (root == NULL) {
    free(json_str);
    return false;
  }

  cJSON *type_item = cJSON_GetObjectItem(root, "type");
  if (type_item != NULL && cJSON_IsString(type_item)) {
    if (strcmp(type_item->valuestring, "ack") == 0) {
      if (transport != NULL) {
        transport->last_root_rx_tick = xTaskGetTickCount();
        transport->tx_since_ack = 0;
      }
    } else if (strcmp(type_item->valuestring, "sync_time") == 0 ||
               strcmp(type_item->valuestring, "time_sync") == 0) {
      cJSON *ts_item = cJSON_GetObjectItem(root, "timestamp");
      cJSON *year_item = cJSON_GetObjectItem(root, "year");
      cJSON *month_item = cJSON_GetObjectItem(root, "month");
      cJSON *day_item = cJSON_GetObjectItem(root, "day");
      cJSON *hour_item = cJSON_GetObjectItem(root, "hour");
      cJSON *min_item = cJSON_GetObjectItem(root, "min");
      cJSON *sec_item = cJSON_GetObjectItem(root, "sec");

      uint32_t timestamp = (ts_item != NULL && cJSON_IsNumber(ts_item))
                               ? (uint32_t)ts_item->valuedouble
                               : 0;
      int year = (year_item != NULL && cJSON_IsNumber(year_item))
                     ? year_item->valueint
                     : 0;
      int month = (month_item != NULL && cJSON_IsNumber(month_item))
                      ? month_item->valueint
                      : 0;
      int day = (day_item != NULL && cJSON_IsNumber(day_item))
                    ? day_item->valueint
                    : 0;
      int hour = (hour_item != NULL && cJSON_IsNumber(hour_item))
                     ? hour_item->valueint
                     : 0;
      int min = (min_item != NULL && cJSON_IsNumber(min_item))
                    ? min_item->valueint
                    : 0;
      int sec = (sec_item != NULL && cJSON_IsNumber(sec_item))
                    ? sec_item->valueint
                    : 0;

      if (year >= 2020 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        TimeManager_SetDateTime(year, month, day, hour, min, sec, timestamp);
        ESP_LOGI(TAG,
                 "Node synced time from Root: %04d-%02d-%02d %02d:%02d:%02d",
                 year, month, day, hour, min, sec);
      } else if (timestamp > 0) {
        TimeManager_SetEpochTime(timestamp);
        ESP_LOGI(TAG, "Node synced timestamp from Root: %" PRIu32, timestamp);
      }
    } else if (strcmp(type_item->valuestring, "set_mode") == 0) {
      cJSON *target_item = cJSON_GetObjectItem(root, "target");
      if (target_item == NULL) target_item = cJSON_GetObjectItem(root, "targetMac");
      if (target_item == NULL) target_item = cJSON_GetObjectItem(root, "mac");
      const char *target = (target_item != NULL && cJSON_IsString(target_item))
                               ? target_item->valuestring
                               : "all";
      if (node_target_matches_self(target)) {
        cJSON *action_item = cJSON_GetObjectItem(root, "action");
        bool is_get_only = (action_item != NULL && cJSON_IsString(action_item) &&
                            strcasecmp(action_item->valuestring, "get") == 0);
        if (!is_get_only) {
          uint16_t freq_hz = mesh_highrate_get_freq_hz();
          mesh_stress_wave_t wave = mesh_highrate_get_stress_wave();
          mesh_highrate_encoding_t enc = mesh_highrate_get_encoding();
          bool valid_freq = true;

          cJSON *freq_item = cJSON_GetObjectItem(root, "freq_hz");
          if (freq_item == NULL) {
            freq_item = cJSON_GetObjectItem(root, "rate_hz");
          }
          if (freq_item != NULL && cJSON_IsNumber(freq_item)) {
            if (freq_item->valueint < 0 ||
                freq_item->valueint > MESH_SEND_FREQ_MAX_HZ) {
              ESP_LOGE(TAG,
                       "Rejected remote freq_hz=%d (must be 0..%d Hz)",
                       freq_item->valueint, MESH_SEND_FREQ_MAX_HZ);
              valid_freq = false;
            } else {
              freq_hz = (uint16_t)freq_item->valueint;
            }
          }

          cJSON *stress_item = cJSON_GetObjectItem(root, "stress_test");
          if (stress_item != NULL && cJSON_IsBool(stress_item)) {
            if (cJSON_IsTrue(stress_item)) {
              if (wave == MESH_STRESS_WAVE_OFF) {
                wave = MESH_STRESS_WAVE_TRIANGLE;
              }
            } else {
              wave = MESH_STRESS_WAVE_OFF;
            }
          }

          cJSON *wave_item = cJSON_GetObjectItem(root, "wave");
          if (wave_item != NULL && cJSON_IsString(wave_item)) {
            if (strcasecmp(wave_item->valuestring, "sine") == 0 ||
                strcasecmp(wave_item->valuestring, "sin") == 0) {
              wave = MESH_STRESS_WAVE_SINE;
            } else if (strcasecmp(wave_item->valuestring, "triangle") == 0 ||
                       strcasecmp(wave_item->valuestring, "tri") == 0) {
              wave = MESH_STRESS_WAVE_TRIANGLE;
            } else if (strcasecmp(wave_item->valuestring, "off") == 0 ||
                       strcasecmp(wave_item->valuestring, "none") == 0) {
              wave = MESH_STRESS_WAVE_OFF;
            }
          }

          cJSON *enc_item = cJSON_GetObjectItem(root, "encoding");
          if (enc_item != NULL && cJSON_IsString(enc_item)) {
            if (strcasecmp(enc_item->valuestring, "binary") == 0 ||
                strcasecmp(enc_item->valuestring, "bin") == 0) {
              enc = MESH_HIGHRATE_ENC_BINARY;
            } else if (strcasecmp(enc_item->valuestring, "json") == 0) {
              enc = MESH_HIGHRATE_ENC_JSON;
            } else if (strcasecmp(enc_item->valuestring, "base64") == 0 ||
                       strcasecmp(enc_item->valuestring, "b64") == 0) {
              enc = MESH_HIGHRATE_ENC_BASE64;
            }
          }

          cJSON *port_item = cJSON_GetObjectItem(root, "port");
          int req_port = (port_item != NULL && cJSON_IsNumber(port_item) &&
                          port_item->valueint >= 0 && port_item->valueint <= 3)
                             ? port_item->valueint
                             : -1;

          cJSON *read_freq_item = cJSON_GetObjectItem(root, "read_freq_hz");
          if (read_freq_item != NULL && cJSON_IsNumber(read_freq_item)) {
            float rf = (float)read_freq_item->valuedouble;
            if (req_port >= 1 && req_port <= 3) {
              SensorManager_SetPortReadFreqHz((PortId_t)(req_port - 1), rf);
            } else {
              for (int pi = 0; pi < NUM_PORTS; pi++) {
                SensorManager_SetPortReadFreqHz((PortId_t)pi, rf);
              }
            }
          }

          bool has_send_cfg =
              (freq_item != NULL) || (stress_item != NULL) ||
              (wave_item != NULL) || (enc_item != NULL);

          cJSON *port_freqs_item = cJSON_GetObjectItem(root, "port_freqs");
          if (port_freqs_item != NULL && cJSON_IsArray(port_freqs_item) &&
              cJSON_GetArraySize(port_freqs_item) >= 3) {
            uint16_t pf[3] = {
                mesh_highrate_get_port_freq_hz(1),
                mesh_highrate_get_port_freq_hz(2),
                mesh_highrate_get_port_freq_hz(3),
            };
            bool all_ok = true;
            for (int pi = 0; pi < 3; pi++) {
              cJSON *el = cJSON_GetArrayItem(port_freqs_item, pi);
              if (el != NULL && cJSON_IsNumber(el)) {
                if (el->valueint < 0 || el->valueint > MESH_SEND_FREQ_MAX_HZ) {
                  all_ok = false;
                  break;
                }
                pf[pi] = (uint16_t)el->valueint;
              }
            }
            if (all_ok) {
              mesh_highrate_set_sensor_port(0);
              (void)mesh_highrate_set_all_port_freqs(pf);
              if (transport != NULL) {
                TickType_t t_now = xTaskGetTickCount();
                for (int pi = 0; pi < NUM_PORTS; pi++) {
                  transport->next_port_send_tick[pi] = t_now;
                }
              }
            }
          } else if (req_port >= 1 && req_port <= 3 && freq_item != NULL &&
                     cJSON_IsNumber(freq_item) && valid_freq &&
                     wave == MESH_STRESS_WAVE_OFF) {
            /* Per-port independent frequency update (keep other ports unchanged) */
            mesh_highrate_set_sensor_port(0);
            (void)mesh_highrate_set_port_freq_hz((uint8_t)req_port, freq_hz);
            if (transport != NULL && (req_port - 1) < NUM_PORTS) {
              transport->next_port_send_tick[req_port - 1] = xTaskGetTickCount();
            }
          } else if (has_send_cfg) {
            if (req_port >= 0 && req_port <= 3) {
              mesh_highrate_set_sensor_port((uint8_t)req_port);
            }
            if (valid_freq) {
              (void)mesh_highrate_configure_wave(freq_hz, wave, enc);
              if (transport != NULL) {
                TickType_t t_now = xTaskGetTickCount();
                transport->next_send_tick = t_now;
                for (int pi = 0; pi < NUM_PORTS; pi++) {
                  transport->next_port_send_tick[pi] = t_now;
                }
              }
            }
          }
        }

        mesh_tcp_transport_notify_freq_status(transport);
      }
    } else if (strcmp(type_item->valuestring, "node_power_cmd") == 0 ||
               strcmp(type_item->valuestring, "node_actuator_cmd") == 0 ||
               strcmp(type_item->valuestring, "sd_cmd") == 0) {
      (void)mesh_tcp_transport_handle_control_cmd(
          transport, transport ? transport->data : NULL, json_str, length);
    } else if (strcmp(type_item->valuestring, "sensor_schema_query") == 0) {
      cJSON *st_item = cJSON_GetObjectItem(root, "sensor_type");
      int req_type =
          (st_item != NULL && cJSON_IsNumber(st_item)) ? st_item->valueint : -1;
      char resp[512];
      if (req_type >= 0) {
        int resp_len = sensor_registry_build_schema_json(
            (SensorType_t)req_type, resp, sizeof(resp));
        if (resp_len > 0 && (size_t)resp_len < sizeof(resp)) {
          (void)mesh_tcp_transport_send_node_frame(
              transport, (const uint8_t *)resp, (size_t)resp_len);
          ESP_LOGI(TAG, "Node replied sensor_schema_info for sensor_type=%d",
                   req_type);
        }
      } else {
        size_t count = sensor_registry_get_count();
        for (size_t i = 0; i < count; i++) {
          sensor_descriptor_t desc;
          if (!sensor_registry_get_descriptor_at(i, &desc)) {
            continue;
          }
          int resp_len = sensor_registry_build_schema_json(
              desc.type, resp, sizeof(resp));
          if (resp_len > 0 && (size_t)resp_len < sizeof(resp)) {
            (void)mesh_tcp_transport_send_node_frame(
                transport, (const uint8_t *)resp, (size_t)resp_len);
          }
        }
      }
    } else {
      if (s_downstream_cb != NULL) {
        s_downstream_cb(transport ? transport->data : NULL, json_str, length);
      }
    }
  }

  free(json_str);
  cJSON_Delete(root);
  return true;
}

static bool drain_node_tx_queue(mesh_tcp_transport_t *transport) {
  if (transport->node_tx_queue == NULL || transport->node_socket < 0) {
    return true;
  }
  mesh_tx_frame_t item;
  while (xQueueReceive(transport->node_tx_queue, &item, 0) == pdTRUE) {
    if (!send_frame_with_newline(transport->node_socket, item.data, item.len)) {
      ESP_LOGW(TAG, "Node queued frame send failed: errno=%d", errno);
      reset_node_connection(transport, true);
      return false;
    }
  }
  return true;
}

static bool drain_node_highrate_batches(mesh_tcp_transport_t *transport) {
  if (MeshManager_IsTelemetryPaused() || !mesh_highrate_is_stream_active()) {
    return true;
  }
  mesh_highrate_check_health();

  bool link_online = (transport->node_socket >= 0);
  bool sd_ready = StorageManager_IsMounted();
  if (!link_online && !sd_ready) {
    mesh_highrate_clear_queue();
    return true;
  }

  mesh_highrate_batch_t batch;
  uint8_t frame[MESH_TELEMETRY_FRAME_SIZE + 2];
  int sent_batches = 0;
  while (sent_batches < 12 && mesh_highrate_pop_batch(&batch)) {
    bool is_binary = false;
    int frame_length = mesh_highrate_encode_batch(
        frame, MESH_TELEMETRY_FRAME_SIZE, &batch, &is_binary);
    if (frame_length <= 0) {
      continue;
    }

    /* Persist real multi-field high-rate MSBIN v4 batches directly to SD card (10..20 pkt/s) */
    if (sd_ready && is_binary && !batch.stress_test) {
      (void)StorageManager_EnqueueFrame(frame, (size_t)frame_length, link_online);
    }

    if (!link_online) {
      sent_batches++;
      continue;
    }

    size_t send_len = (size_t)frame_length;
    if (!is_binary) {
      frame[send_len++] = '\n';
    }
    if (!send_all(transport->node_socket, frame, send_len)) {
      ESP_LOGW(TAG, "High-rate TCP send failed: errno=%d", errno);
      reset_node_connection(transport, true);
      return false;
    }
    transport->counters.tx_frames++;
    transport->tx_since_ack++;
    sent_batches++;
    s_node_tx_win_pkts++;
    s_node_tx_win_samples += (uint32_t)batch.count;
    s_node_tx_win_bytes += (uint32_t)send_len;
  }
  return true;
}

static void run_node(mesh_tcp_transport_t *transport) {
  if (esp_mesh_lite_get_level() <= 1) {
    close_socket(&transport->node_socket);
    /* Still drain real high-rate batches into SD black-box when Mesh link is temporarily down */
    (void)drain_node_highrate_batches(transport);
    transport->connected_sta_ip = 0;
    memset(transport->connected_parent_bssid, 0,
           sizeof(transport->connected_parent_bssid));
    transport->tx_since_ack = 0;
    transport->network_changed = false;
    wait_transport_poll(transport, TRANSPORT_POLL_MS);
    return;
  }

  if (transport->node_socket >= 0) {
    bool link_changed = false;
    if (transport->network_changed) {
      transport->network_changed = false;
      link_changed = true;
    } else {
      uint32_t current_ip = get_current_sta_ip();
      uint8_t current_bssid[6] = {0};
      bool has_parent = get_current_parent_bssid(current_bssid);
      if (current_ip == 0 ||
          (transport->connected_sta_ip != 0 &&
           current_ip != transport->connected_sta_ip) ||
          !has_parent ||
          memcmp(current_bssid, transport->connected_parent_bssid, 6) != 0) {
        link_changed = true;
      }
    }

    if (link_changed) {
      ESP_LOGW(TAG, "Mesh STA link/IP/parent changed, resetting TCP socket");
      reset_node_connection(transport, true);
      return;
    }
  } else {
    transport->network_changed = false;
  }

  TickType_t now = xTaskGetTickCount();
  if (transport->node_socket < 0) {
    if ((int32_t)(now - transport->next_connect_tick) < 0) {
      wait_transport_poll(transport, TRANSPORT_POLL_MS);
      return;
    }
    transport->node_socket = connect_node_socket();
    if (transport->node_socket < 0) {
      schedule_reconnect(transport);
      wait_transport_poll(transport, TRANSPORT_POLL_MS);
      return;
    }
    mesh_stream_parser_init(&transport->node_parser);
    transport->connected_sta_ip = get_current_sta_ip();
    (void)get_current_parent_bssid(transport->connected_parent_bssid);
    transport->network_changed = false;
    transport->last_root_rx_tick = now;
    transport->tx_since_ack = 0;
    transport->reconnect_backoff_ms = RECONNECT_MIN_MS;
    transport->next_send_tick = now;
    for (int pi = 0; pi < NUM_PORTS; pi++) {
      transport->next_port_send_tick[pi] = now;
    }
    transport->next_node_status_tick = now;
    transport->has_status_sig = false;
    /* Proactively sync active send/read frequencies upstream right after TCP connect/reboot */
    mesh_tcp_transport_notify_freq_status(transport);
  }

  /* Drain all pending downstream data (ACKs, sync_time, OTA commands). */
  uint8_t rx_bytes[256];
  for (int i = 0; i < 8; i++) {
    int received =
        recv(transport->node_socket, rx_bytes, sizeof(rx_bytes), MSG_DONTWAIT);
    if (received > 0) {
      transport->last_root_rx_tick = xTaskGetTickCount();
      transport->tx_since_ack = 0;
      mesh_stream_parser_push(&transport->node_parser, rx_bytes,
                              (size_t)received, node_handle_incoming_frame,
                              transport);
      if ((size_t)received < sizeof(rx_bytes)) {
        break;
      }
      continue;
    }
    if (received == 0 || (received < 0 && errno != EAGAIN &&
                          errno != EWOULDBLOCK && errno != EINTR)) {
      ESP_LOGW(TAG, "TCP connection closed by Root: errno=%d", errno);
      reset_node_connection(transport, true);
      return;
    }
    break;
  }

  if (!drain_node_tx_queue(transport)) {
    return;
  }
  if (!drain_node_highrate_batches(transport)) {
    return;
  }

  now = xTaskGetTickCount();
  if (!MeshManager_IsTelemetryPaused() &&
      transport->tx_since_ack >= NODE_ACK_TIMEOUT_MIN_FRAMES &&
      (now - transport->last_root_rx_tick) >=
          pdMS_TO_TICKS(NODE_ACK_TIMEOUT_MS)) {
    ESP_LOGW(TAG,
             "No ACK from Root for >%d ms (unacked tx=%" PRIu32
             "), reconnecting",
             NODE_ACK_TIMEOUT_MS, transport->tx_since_ack);
    reset_node_connection(transport, true);
    return;
  }

  /* Channel 4: Node Status & Health (MSBIN v5, 0.5 Hz periodic + instant event-driven) */
  if (!MeshManager_IsTelemetryPaused() && !mesh_highrate_is_stress_test() &&
      transport->data != NULL) {
    bool rail_5v = PowerManager_GetState(POWER_CHANNEL_5V);
    bool rail_3v3 = PowerManager_GetState(POWER_CHANNEL_3V3);
    bool act1 = false, act2 = false, act3 = false;
    int g1 = actuator_channel_to_gpio(1);
    int g2 = actuator_channel_to_gpio(2);
    int g3 = actuator_channel_to_gpio(3);
    if (g1 >= 0) (void)ActuatorManager_GetLevel(g1, &act1);
    if (g2 >= 0) (void)ActuatorManager_GetLevel(g2, &act2);
    if (g3 >= 0) (void)ActuatorManager_GetLevel(g3, &act3);

    mesh_telemetry_port_entry_t st_entries[NUM_PORTS];
    size_t st_entry_count = 0;
    uint8_t io_mask = 0;
    if (MeshManager_GetTelemetryEntries(st_entries, NUM_PORTS, &st_entry_count)) {
      for (size_t i = 0; i < st_entry_count; i++) {
        if (st_entries[i].valid && st_entries[i].port < 3) {
          io_mask |= (uint8_t)(1U << st_entries[i].port);
        }
      }
    }
    if (act1) io_mask |= (1U << 3);
    if (act2) io_mask |= (1U << 4);
    if (act3) io_mask |= (1U << 5);

    uint32_t err_hash = 0;
    for (size_t i = 0; i < DATA_MANAGER_ERROR_CAPACITY; i++) {
      if (transport->data->error_code[i] != MRS_OK) {
        err_hash = (err_hash * 33U) ^ (uint32_t)transport->data->error_code[i];
      }
    }
    uint32_t sig =
        (((uint32_t)transport->data->objectInfo.batteryInfo.levelPercent) |
         ((uint32_t)(transport->data->objectInfo.batteryInfo.is_charging ? 1U : 0U) << 8) |
         ((uint32_t)(rail_5v ? 1U : 0U) << 9) |
         ((uint32_t)(rail_3v3 ? 1U : 0U) << 10) |
         ((uint32_t)(esp_mesh_lite_get_level() & 0xFF) << 11) |
         ((uint32_t)io_mask << 19)) ^
        (err_hash << 1);

    bool event_changed = transport->has_status_sig && (sig != transport->last_status_sig);
    bool status_due = !transport->has_status_sig ||
                      ((int32_t)(now - transport->next_node_status_tick) >= 0);

    if (event_changed || status_due) {
      int8_t parent_rssi = 0;
      wifi_ap_record_t ap_info = {0};
      if (esp_wifi_sta_get_ap_info(&ap_info) == ESP_OK) {
        parent_rssi = ap_info.rssi;
      }
      uint32_t uptime_s = (uint32_t)(esp_timer_get_time() / 1000000LL);
      uint32_t free_heap_kb = (uint32_t)(esp_get_free_heap_size() / 1024U);
      uint8_t status_frame[96];
      uint32_t st_seq = transport->node_status_seq + 1U;
      int st_len = mesh_telemetry_build_node_status_v5(
          status_frame, sizeof(status_frame), transport->data, rail_5v,
          rail_3v3, event_changed, parent_rssi, io_mask, st_seq, uptime_s,
          free_heap_kb);
      if (st_len > 0) {
        if (!send_all(transport->node_socket, status_frame, (size_t)st_len)) {
          ESP_LOGW(TAG, "TCP connection lost on node_status: errno=%d", errno);
          reset_node_connection(transport, true);
          return;
        }
        transport->node_status_seq = st_seq;
        transport->last_status_sig = sig;
        transport->has_status_sig = true;
        transport->next_node_status_tick =
            now + pdMS_TO_TICKS(NODE_STATUS_INTERVAL_MS);
        transport->counters.tx_frames++;
        transport->tx_since_ack++;
      }
    }

    /* Proactive SD state sync upstream on connect, state change, or every 5 min while mounted */
    sd_storage_status_t sd_st;
    StorageManager_GetStatus(&sd_st);
    static int64_t s_last_sd_sync_us = 0;
    int64_t now_sd_us = esp_timer_get_time();
    bool periodic_sd_sync =
        (!transport->has_sd_state) ||
        ((uint8_t)sd_st.state != transport->last_sd_state) ||
        (sd_st.mounted && (now_sd_us - s_last_sd_sync_us) >= (300LL * 1000000LL));
    if (periodic_sd_sync) {
      char self_mac[18] = {0};
      get_self_sta_mac_str(self_mac);
      char sd_sync[512];
      int sn = snprintf(
          sd_sync, sizeof(sd_sync),
          "{\"type\":\"sd_resp\",\"scope\":\"node\",\"mac\":\"%s\",\"req_id\":\"\","
          "\"action\":\"sync\",\"ok\":true,\"state\":\"%s\",\"mounted\":%s,"
          "\"total_kb\":%" PRIu32 ",\"free_kb\":%" PRIu32 ",\"used_pct\":%u,"
          "\"boot_cnt\":%" PRIu32 ",\"outage_count\":%" PRIu32 ",\"replayed_frames\":%" PRIu32
          ",\"ram_drops\":%" PRIu32 ",\"cur_dir\":\"%s\",\"cur_file\":\"%s\"}\n",
          self_mac, StorageManager_StateToStr(sd_st.state),
          sd_st.mounted ? "true" : "false", sd_st.total_kb, sd_st.free_kb,
          (unsigned)sd_st.used_pct, sd_st.boot_cnt, sd_st.outage_count,
          sd_st.replayed_frames, sd_st.ram_overflow_drops, sd_st.cur_dir,
          sd_st.cur_file);
      if (sn > 0 && (size_t)sn < sizeof(sd_sync)) {
        (void)send_all(transport->node_socket, (const uint8_t *)sd_sync, (size_t)sn);
        s_last_sd_sync_us = now_sd_us;
      }
    }
    transport->last_sd_state = (uint8_t)sd_st.state;
    transport->has_sd_state = true;
  }

  /* In Stress Test mode, send ONLY the pure stress waveform stream. */
  if (MeshManager_IsTelemetryPaused() || mesh_highrate_is_stress_test()) {
    wait_transport_poll(transport, TRANSPORT_POLL_MS);
    return;
  }

  /* Channels 1..3: Per-port independent direct sensor mode (1..10 Hz -> MSBIN v4 float32).
   * Ports configured >10 Hz are handled concurrently by gptimer + drain_node_highrate_batches(). */
  mesh_telemetry_port_entry_t entries[NUM_PORTS];
  size_t entry_count = 0;
  uint8_t frame[MESH_TELEMETRY_FRAME_SIZE];
  bool cached_updated = false;
  uint32_t min_wait_ms = TRANSPORT_POLL_MS;
  bool any_direct_port = false;

  if (MeshManager_GetTelemetryEntries(entries, NUM_PORTS, &entry_count)) {
    for (size_t i = 0; i < entry_count; i++) {
      if (!entries[i].valid || entries[i].field_count == 0U) {
        continue;
      }
      uint8_t port_wire = (uint8_t)(entries[i].port + 1U);
      uint8_t port_idx = (entries[i].port < NUM_PORTS) ? (uint8_t)entries[i].port : 0U;
      mesh_highrate_update_cached_sensor_multi(
          port_wire, (uint8_t)entries[i].type, entries[i].field_count,
          entries[i].values, true);
      cached_updated = true;

      uint16_t p_freq = mesh_highrate_get_port_freq_hz(port_wire);
      if (p_freq < 1U || p_freq > MESH_BATCH_THRESHOLD_HZ) {
        continue; /* Stopped (0 Hz) or handled by high-rate gptimer (>10 Hz) */
      }
      any_direct_port = true;

      if ((int32_t)(now - transport->next_port_send_tick[port_idx]) < 0) {
        int32_t rem_ticks = (int32_t)(transport->next_port_send_tick[port_idx] - now);
        uint32_t rem_ms = (rem_ticks > 0)
                              ? (uint32_t)rem_ticks * (uint32_t)portTICK_PERIOD_MS
                              : 1U;
        if (rem_ms < min_wait_ms) {
          min_wait_ms = rem_ms > 0U ? rem_ms : 1U;
        }
        continue;
      }

      uint32_t p_seq = transport->port_seq[port_idx] + 1U;
      int frame_length = mesh_telemetry_build_sensor_v4_float(
          frame, sizeof(frame), port_wire, (uint8_t)entries[i].type,
          entries[i].field_count, entries[i].values, p_freq, p_seq);
      if (frame_length <= 0) {
        continue;
      }
      if (!send_all(transport->node_socket, frame, (size_t)frame_length)) {
        ESP_LOGW(TAG, "TCP connection lost on sensor v4: errno=%d", errno);
        reset_node_connection(transport, true);
        return;
      }
      transport->port_seq[port_idx] = p_seq;
      transport->sequence++;
      transport->counters.tx_frames++;
      transport->tx_since_ack++;
      s_node_tx_win_pkts++;
      s_node_tx_win_samples++;
      s_node_tx_win_bytes += (uint32_t)frame_length;
      uint32_t p_interval_ms = 1000U / (uint32_t)p_freq;
      transport->next_port_send_tick[port_idx] = now + pdMS_TO_TICKS(p_interval_ms);
      if (p_interval_ms < min_wait_ms) {
        min_wait_ms = p_interval_ms;
      }
    }
  }
  if (!cached_updated) {
    mesh_highrate_update_cached_sensor(0, 0.0f, false);
  }
  wait_transport_poll(transport, any_direct_port ? min_wait_ms : TRANSPORT_POLL_MS);
}

static int open_server_socket(void) {
  int socket_fd = socket(AF_INET, SOCK_STREAM, IPPROTO_IP);
  if (socket_fd < 0) {
    return -1;
  }
  int reuse = 1;
  setsockopt(socket_fd, SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof(reuse));

  struct sockaddr_in address = {
      .sin_family = AF_INET,
      .sin_port = htons(CONFIG_MESH_TCP_PORT),
      .sin_addr.s_addr = htonl(INADDR_ANY),
  };
  if (bind(socket_fd, (struct sockaddr *)&address, sizeof(address)) != 0 ||
      listen(socket_fd, CONFIG_MESH_TCP_MAX_CLIENTS) != 0) {
    ESP_LOGE(TAG, "Open server failed: errno=%d", errno);
    close_socket(&socket_fd);
    return -1;
  }
  ESP_LOGI(TAG, "Root listening on TCP port %d", CONFIG_MESH_TCP_PORT);
  return socket_fd;
}

static int find_free_client(mesh_tcp_transport_t *transport) {
  if (transport == NULL || transport->clients == NULL) {
    return -1;
  }
  for (int i = 0; i < CONFIG_MESH_TCP_MAX_CLIENTS; i++) {
    if (!transport->clients[i].active) {
      return i;
    }
  }
  return -1;
}

static void accept_client(mesh_tcp_transport_t *transport) {
  struct sockaddr_in peer = {0};
  socklen_t peer_length = sizeof(peer);
  int client_fd = accept(transport->listen_socket, (struct sockaddr *)&peer,
                         &peer_length);
  if (client_fd < 0) {
    return;
  }
  if (client_fd >= FD_SETSIZE) {
    ESP_LOGW(TAG, "Client fd exceeds FD_SETSIZE");
    close_socket(&client_fd);
    return;
  }

  int slot = find_free_client(transport);
  if (slot < 0) {
    ESP_LOGW(TAG, "TCP client limit reached");
    close_socket(&client_fd);
    return;
  }

  configure_tcp_socket(client_fd, ROOT_CLIENT_SNDTIMEO_MS);

  mesh_tcp_client_t *client = &transport->clients[slot];
  memset(client, 0, sizeof(*client));
  client->active = true;
  client->fd = client_fd;
  client->peer_ip = peer.sin_addr.s_addr;
  client->last_rx_tick = xTaskGetTickCount();
  client->last_ack_tick = 0;
  mesh_stream_parser_init(&client->parser);
  ESP_LOGI(TAG, "Accepted TCP node in slot %d", slot);
}

static void deduplicate_client(mesh_tcp_transport_t *transport,
                               int current_index, const char *mac) {
  if (mac == NULL || mac[0] == '\0') {
    return;
  }
  mesh_tcp_client_t *current = &transport->clients[current_index];
  for (int i = 0; i < CONFIG_MESH_TCP_MAX_CLIENTS; i++) {
    mesh_tcp_client_t *other = &transport->clients[i];
    if (i == current_index || !other->active || other->mac[0] == '\0' ||
        strcmp(other->mac, mac) != 0) {
      continue;
    }
    ESP_LOGI(TAG, "Replace old connection for node %s", mac);
    close_client(other);
  }
  strlcpy(current->mac, mac, sizeof(current->mac));
}

static void send_client_ack_if_due(mesh_tcp_client_t *client, int slot_index,
                                   uint32_t sequence) {
  if (client == NULL || !client->active || client->fd < 0) {
    return;
  }
  TickType_t now = xTaskGetTickCount();
  if (client->last_ack_tick != 0 &&
      (now - client->last_ack_tick) < pdMS_TO_TICKS(ROOT_ACK_MIN_INTERVAL_MS)) {
    return;
  }
  char ack_buf[48];
  int ack_len = snprintf(ack_buf, sizeof(ack_buf),
                         "{\"type\":\"ack\",\"seq\":%" PRIu32 "}\n", sequence);
  if (ack_len <= 0 || (size_t)ack_len >= sizeof(ack_buf)) {
    return;
  }
  if (send_all(client->fd, (const uint8_t *)ack_buf, (size_t)ack_len)) {
    client->last_ack_tick = now;
  } else {
    ESP_LOGW(TAG, "Failed to send ACK to node slot %d: errno=%d, closing",
             slot_index, errno);
    close_client(client);
  }
}

static bool enqueue_frame(const uint8_t *frame, size_t length, void *context) {
  bool is_binary = mesh_highrate_is_binary_frame(frame, length);
  if (MeshManager_IsTelemetryPaused()) {
    if (is_binary || frame == NULL ||
        strstr((const char *)frame, "\"ota_progress\"") == NULL) {
      return false;
    }
  }
  frame_callback_context_t *callback = context;
  mesh_tcp_transport_t *transport = callback->transport;
  mesh_tcp_client_t *client = &transport->clients[callback->client_index];
  if (!client->active || length == 0 || length > MESH_TELEMETRY_FRAME_SIZE) {
    return false;
  }

  char mac[18] = {0};
  uint32_t sequence = 0;
  int level = -1;

  if (is_binary) {
    uint8_t bin_ver = 0;
    if (!mesh_highrate_parse_binary_origin(frame, length, &bin_ver, mac,
                                           sizeof(mac), &sequence, &level)) {
      ESP_LOGW(TAG, "Dropped corrupt MSBIN frame (len=%u)", (unsigned)length);
      return false;
    }
    deduplicate_client(transport, callback->client_index, mac);
    if (!client->active) {
      return false;
    }
    client->last_sequence = sequence;
    if (bin_ver == MESH_BIN_VER_BURST || bin_ver == MESH_BIN_VER_SENSOR) {
      mesh_bin_header_t hdr;
      if (mesh_highrate_parse_binary_header(frame, length, &hdr) &&
          (hdr.flags & MESH_BIN_FLAG_STRESS) != 0) {
        root_stress_record(mac, sequence, level, hdr.rate_hz, hdr.sample_count);
      }
    }
  } else {
    mesh_telemetry_extract_origin(frame, length, mac, sizeof(mac), &sequence,
                                  &level);
    deduplicate_client(transport, callback->client_index, mac);
    if (!client->active) {
      return false;
    }
    client->last_sequence = sequence;
    root_stress_ingest_frame(frame, length, mac, sequence, level);
  }

  mesh_gateway_frame_t message = {
      .src_ip = client->peer_ip,
      .len = (uint16_t)length,
  };
  memcpy(message.data, frame, length);
  transport->counters.rx_frames++;
  bool queued = (transport->gateway_queue != NULL) &&
                (xQueueSend(transport->gateway_queue, &message, 0) == pdPASS);
  if (queued) {
    transport->counters.queued_frames++;
  } else {
    transport->counters.dropped_frames++;
  }
  ESP_LOGD(TAG, "RX node=%s level=%d seq=%lu queued=%d", mac, level,
           (unsigned long)sequence, queued);

  send_client_ack_if_due(client, callback->client_index, sequence);
  return queued;
}

static void receive_client(mesh_tcp_transport_t *transport, int index) {
  mesh_tcp_client_t *client = &transport->clients[index];
  uint8_t bytes[256];
  int received = recv(client->fd, bytes, sizeof(bytes), 0);
  if (received <= 0) {
    ESP_LOGI(TAG, "TCP node slot %d disconnected", index);
    close_client(client);
    return;
  }

  client->last_rx_tick = xTaskGetTickCount();
  frame_callback_context_t callback = {
      .transport = transport,
      .client_index = index,
  };
  if (!mesh_stream_parser_push(&client->parser, bytes, (size_t)received,
                               enqueue_frame, &callback)) {
    if (client->active && client->parser.discarding_oversized_frame) {
      ESP_LOGW(TAG, "Oversized TCP frame from slot %d", index);
      transport->counters.dropped_frames++;
    }
  }
}

static void drain_root_broadcasts(mesh_tcp_transport_t *transport) {
  if (transport->broadcast_queue == NULL || transport->clients == NULL) {
    return;
  }
  mesh_tx_frame_t item;
  while (xQueueReceive(transport->broadcast_queue, &item, 0) == pdTRUE) {
    int sent_count = 0;
    for (int i = 0; i < CONFIG_MESH_TCP_MAX_CLIENTS; i++) {
      mesh_tcp_client_t *client = &transport->clients[i];
      if (client->active && client->fd >= 0) {
        if (send_frame_with_newline(client->fd, item.data, item.len)) {
          sent_count++;
        } else {
          ESP_LOGW(TAG, "Failed to broadcast to node slot %d: errno=%d, closing",
                   i, errno);
          close_client(client);
        }
      }
    }
    ESP_LOGI(TAG, "Broadcasted %u bytes to %d connected nodes",
             (unsigned)item.len, sent_count);
  }
}

static void reap_idle_clients(mesh_tcp_transport_t *transport) {
  if (MeshManager_IsTelemetryPaused() || transport->clients == NULL) {
    return;
  }
  TickType_t now = xTaskGetTickCount();
  for (int i = 0; i < CONFIG_MESH_TCP_MAX_CLIENTS; i++) {
    mesh_tcp_client_t *client = &transport->clients[i];
    if (client->active && client->fd >= 0 &&
        (now - client->last_rx_tick) >=
            pdMS_TO_TICKS(ROOT_CLIENT_IDLE_TIMEOUT_MS)) {
      ESP_LOGW(TAG, "TCP node slot %d (%s) idle >%d ms, closing zombie socket",
               i, client->mac[0] ? client->mac : "unknown",
               ROOT_CLIENT_IDLE_TIMEOUT_MS);
      close_client(client);
    }
  }
}

static void maybe_enqueue_root_status(mesh_tcp_transport_t *transport) {
  if (transport == NULL || transport->data == NULL ||
      transport->gateway_queue == NULL || MeshManager_IsTelemetryPaused()) {
    return;
  }
  /* Skip Root status while active high-rate stress test streams saturate UART. */
  if (mesh_tcp_transport_get_root_stress_count() > 0) {
    return;
  }
  TickType_t now = xTaskGetTickCount();
  if (transport->next_root_telemetry_tick != 0 &&
      (int32_t)(now - transport->next_root_telemetry_tick) < 0) {
    return;
  }
  transport->next_root_telemetry_tick =
      now + pdMS_TO_TICKS(ROOT_STATUS_INTERVAL_MS);

  uint8_t primary_ch = 0;
  wifi_second_chan_t second_ch = WIFI_SECOND_CHAN_NONE;
  (void)esp_wifi_get_channel(&primary_ch, &second_ch);

  uint8_t connected_nodes = mesh_tcp_transport_client_count(transport);
  UBaseType_t q_used = uxQueueMessagesWaiting(transport->gateway_queue);
  UBaseType_t q_total = q_used + uxQueueSpacesAvailable(transport->gateway_queue);
  uint32_t uptime_s = (uint32_t)(esp_timer_get_time() / 1000000LL);
  uint32_t free_heap_kb = (uint32_t)(esp_get_free_heap_size() / 1024U);

  mesh_gateway_frame_t message = {0};
  int pos = mesh_telemetry_build_root_status_binary(
      message.data, sizeof(message.data), transport->data, primary_ch,
      connected_nodes, (uint8_t)(q_used > 255U ? 255U : q_used),
      (uint8_t)(q_total > 255U ? 255U : q_total), uptime_s,
      transport->last_stats.rx_frames, transport->last_stats.queued_frames,
      transport->last_stats.dropped_frames, free_heap_kb);
  if (pos <= 0 || (size_t)pos > sizeof(message.data)) {
    return;
  }

  message.len = (uint16_t)pos;
  if (xQueueSend(transport->gateway_queue, &message, 0) == pdPASS) {
    transport->counters.queued_frames++;
  } else {
    transport->counters.dropped_frames++;
  }
}

static void run_root(mesh_tcp_transport_t *transport) {
  if (!ensure_root_resources(transport)) {
    wait_transport_poll(transport, 1000);
    return;
  }
  if (transport->listen_socket < 0) {
    transport->listen_socket = open_server_socket();
    if (transport->listen_socket < 0) {
      wait_transport_poll(transport, 1000);
      return;
    }
  }

  drain_root_broadcasts(transport);
  reap_idle_clients(transport);
  maybe_enqueue_root_status(transport);

  fd_set read_set;
  FD_ZERO(&read_set);
  FD_SET(transport->listen_socket, &read_set);
  int max_fd = transport->listen_socket;
  for (int i = 0; i < CONFIG_MESH_TCP_MAX_CLIENTS; i++) {
    int fd = transport->clients[i].fd;
    if (transport->clients[i].active && fd >= 0) {
      FD_SET(fd, &read_set);
      if (fd > max_fd) {
        max_fd = fd;
      }
    }
  }

  struct timeval timeout = {.tv_sec = 0,
                            .tv_usec = ROOT_SELECT_POLL_MS * 1000};
  int ready = select(max_fd + 1, &read_set, NULL, NULL, &timeout);
  if (ready < 0) {
    if (errno != EINTR) {
      ESP_LOGW(TAG, "select failed: errno=%d", errno);
      close_all_sockets(transport);
    }
    return;
  }
  if (ready > 0) {
    if (FD_ISSET(transport->listen_socket, &read_set)) {
      accept_client(transport);
    }
    for (int i = 0; i < CONFIG_MESH_TCP_MAX_CLIENTS; i++) {
      mesh_tcp_client_t *client = &transport->clients[i];
      if (client->active && client->fd >= 0 && FD_ISSET(client->fd, &read_set)) {
        receive_client(transport, i);
      }
    }
  }

  drain_root_broadcasts(transport);
}

static void transport_task(void *parameter) {
  mesh_tcp_transport_t *transport = parameter;
  transport->active_role = transport->desired_role;

  while ((xEventGroupGetBits(transport->events) & TRANSPORT_EVENT_STOP) == 0) {
    if (transport->active_role != transport->desired_role) {
      close_all_sockets(transport);
      if (transport->desired_role == MESH_ROLE_ROOT) {
        (void)ensure_root_resources(transport);
        (void)mesh_highrate_configure(0, false, mesh_highrate_get_encoding());
      } else {
        mesh_highrate_encoding_t def_enc =
#if defined(CONFIG_MESH_BATCH_ENCODING_JSON) && CONFIG_MESH_BATCH_ENCODING_JSON
            MESH_HIGHRATE_ENC_JSON;
#elif defined(CONFIG_MESH_BATCH_ENCODING_BASE64) && CONFIG_MESH_BATCH_ENCODING_BASE64
            MESH_HIGHRATE_ENC_BASE64;
#else
            MESH_HIGHRATE_ENC_BINARY;
#endif
        bool init_stress =
#if CONFIG_MESH_STRESS_TEST_ENABLE
            true;
#else
            false;
#endif
        (void)mesh_highrate_apply_saved_or_default(def_enc, init_stress);
      }
      mesh_highrate_clear_queue();
      if (transport->broadcast_queue != NULL) {
        xQueueReset(transport->broadcast_queue);
      }
      if (transport->node_tx_queue != NULL) {
        xQueueReset(transport->node_tx_queue);
      }
      transport->active_role = transport->desired_role;
      transport->reconnect_backoff_ms = RECONNECT_MIN_MS;
      transport->next_connect_tick = 0;
      ESP_LOGI(TAG, "Transport role is now %s",
               transport->active_role == MESH_ROLE_ROOT ? "root" : "node");
    }

    bool link_up = esp_mesh_lite_get_level() > 0;
    transport->data->meshIo.link_up = link_up;
    mesh_pairing_poll();
    if (transport->active_role == MESH_ROLE_ROOT) {
      run_root(transport);
    } else {
      run_node(transport);
    }
    roll_stats(transport);
  }

  close_all_sockets(transport);
  transport->data->meshIo.link_up = false;
  transport->running = false;
  transport->task = NULL;
  xEventGroupSetBits(transport->events, TRANSPORT_EVENT_STOPPED);
  vTaskDelete(NULL);
}

esp_err_t mesh_tcp_transport_start(mesh_tcp_transport_t *transport,
                                   DataManager_t *data,
                                   QueueHandle_t gateway_queue,
                                   mesh_role_t initial_role) {
  if (transport == NULL || data == NULL ||
      (initial_role == MESH_ROLE_ROOT && gateway_queue == NULL)) {
    return ESP_ERR_INVALID_ARG;
  }

  memset(transport, 0, sizeof(*transport));
  transport->data = data;
  transport->gateway_queue = gateway_queue;
  transport->desired_role = initial_role;
  transport->active_role = initial_role;
  transport->node_socket = -1;
  transport->listen_socket = -1;
  transport->reconnect_backoff_ms = RECONNECT_MIN_MS;
  transport->stats_tick = xTaskGetTickCount();

  transport->events = xEventGroupCreate();
  if (transport->events == NULL) {
    return ESP_ERR_NO_MEM;
  }
  /* Root-only broadcast queue (7.2 KB) & client slots (4.8 KB) are allocated
   * lazily only on ROOT so Child Nodes reclaim ~12 KB of heap. */
  if (initial_role == MESH_ROLE_ROOT) {
    if (!ensure_root_resources(transport)) {
      if (transport->broadcast_queue != NULL) {
        vQueueDelete(transport->broadcast_queue);
        transport->broadcast_queue = NULL;
      }
      if (transport->clients != NULL) {
        free(transport->clients);
        transport->clients = NULL;
      }
      vEventGroupDelete(transport->events);
      transport->events = NULL;
      return ESP_ERR_NO_MEM;
    }
  }
  transport->node_tx_queue =
      xQueueCreate(NODE_TX_QUEUE_DEPTH, sizeof(mesh_tx_frame_t));
  if (transport->node_tx_queue == NULL) {
    if (transport->broadcast_queue != NULL) {
      vQueueDelete(transport->broadcast_queue);
      transport->broadcast_queue = NULL;
    }
    if (transport->clients != NULL) {
      free(transport->clients);
      transport->clients = NULL;
    }
    vEventGroupDelete(transport->events);
    transport->events = NULL;
    return ESP_ERR_NO_MEM;
  }

  transport->running = true;
  mesh_pairing_set_upstream_emitter(pairing_upstream_emit_cb, transport);
  if (mesh_highrate_init(highrate_wake_transport_cb,
                         highrate_wake_transport_isr_cb, transport) == ESP_OK) {
    if (initial_role == MESH_ROLE_NODE) {
      mesh_highrate_encoding_t def_enc =
#if defined(CONFIG_MESH_BATCH_ENCODING_JSON) && CONFIG_MESH_BATCH_ENCODING_JSON
          MESH_HIGHRATE_ENC_JSON;
#elif defined(CONFIG_MESH_BATCH_ENCODING_BASE64) && CONFIG_MESH_BATCH_ENCODING_BASE64
          MESH_HIGHRATE_ENC_BASE64;
#else
          MESH_HIGHRATE_ENC_BINARY;
#endif
      bool init_stress =
#if CONFIG_MESH_STRESS_TEST_ENABLE
          true;
#else
          false;
#endif
      (void)mesh_highrate_apply_saved_or_default(def_enc, init_stress);
    }
  }
  (void)esp_event_handler_instance_register(
      WIFI_EVENT, WIFI_EVENT_STA_DISCONNECTED, network_change_event_handler,
      transport, &transport->sta_disc_handler);
  (void)esp_event_handler_instance_register(
      IP_EVENT, IP_EVENT_STA_GOT_IP, network_change_event_handler, transport,
      &transport->sta_ip_handler);

  if (xTaskCreatePinnedToCore(transport_task, "mesh_tcp", 8192, transport, 5,
                              &transport->task, 0) != pdPASS) {
    transport->running = false;
    if (transport->sta_disc_handler != NULL) {
      (void)esp_event_handler_instance_unregister(
          WIFI_EVENT, WIFI_EVENT_STA_DISCONNECTED, transport->sta_disc_handler);
      transport->sta_disc_handler = NULL;
    }
    if (transport->sta_ip_handler != NULL) {
      (void)esp_event_handler_instance_unregister(
          IP_EVENT, IP_EVENT_STA_GOT_IP, transport->sta_ip_handler);
      transport->sta_ip_handler = NULL;
    }
    if (transport->broadcast_queue != NULL) {
      vQueueDelete(transport->broadcast_queue);
      transport->broadcast_queue = NULL;
    }
    if (transport->clients != NULL) {
      free(transport->clients);
      transport->clients = NULL;
    }
    vQueueDelete(transport->node_tx_queue);
    transport->node_tx_queue = NULL;
    vEventGroupDelete(transport->events);
    transport->events = NULL;
    return ESP_ERR_NO_MEM;
  }
  return ESP_OK;
}

esp_err_t mesh_tcp_transport_stop(mesh_tcp_transport_t *transport,
                                  TickType_t timeout) {
  if (transport == NULL || transport->events == NULL) {
    return ESP_OK;
  }
  if (transport->sta_disc_handler != NULL) {
    (void)esp_event_handler_instance_unregister(
        WIFI_EVENT, WIFI_EVENT_STA_DISCONNECTED, transport->sta_disc_handler);
    transport->sta_disc_handler = NULL;
  }
  if (transport->sta_ip_handler != NULL) {
    (void)esp_event_handler_instance_unregister(
        IP_EVENT, IP_EVENT_STA_GOT_IP, transport->sta_ip_handler);
    transport->sta_ip_handler = NULL;
  }
  if (transport->running) {
    xEventGroupSetBits(transport->events,
                       TRANSPORT_EVENT_STOP | TRANSPORT_EVENT_WAKE);
    EventBits_t result = xEventGroupWaitBits(
        transport->events, TRANSPORT_EVENT_STOPPED, pdFALSE, pdTRUE, timeout);
    if ((result & TRANSPORT_EVENT_STOPPED) == 0) {
      return ESP_ERR_TIMEOUT;
    }
  }
  mesh_pairing_set_upstream_emitter(NULL, NULL);
  mesh_highrate_deinit();
  if (transport->broadcast_queue != NULL) {
    vQueueDelete(transport->broadcast_queue);
    transport->broadcast_queue = NULL;
  }
  if (transport->clients != NULL) {
    free(transport->clients);
    transport->clients = NULL;
  }
  if (transport->node_tx_queue != NULL) {
    vQueueDelete(transport->node_tx_queue);
    transport->node_tx_queue = NULL;
  }
  vEventGroupDelete(transport->events);
  transport->events = NULL;
  return ESP_OK;
}

void mesh_tcp_transport_set_role(mesh_tcp_transport_t *transport,
                                 mesh_role_t role) {
  if (transport == NULL) {
    return;
  }
  transport->desired_role = role;
  if (transport->events != NULL) {
    xEventGroupSetBits(transport->events, TRANSPORT_EVENT_WAKE);
  }
}

void mesh_tcp_transport_set_gateway_queue(mesh_tcp_transport_t *transport,
                                          QueueHandle_t gateway_queue) {
  if (transport == NULL) {
    return;
  }
  transport->gateway_queue = gateway_queue;
}

uint8_t mesh_tcp_transport_client_count(const mesh_tcp_transport_t *transport) {
  if (transport == NULL || transport->clients == NULL) {
    return 0;
  }
  uint8_t count = 0;
  for (int i = 0; i < CONFIG_MESH_TCP_MAX_CLIENTS; i++) {
    if (transport->clients[i].active) {
      count++;
    }
  }
  return count;
}

void mesh_tcp_transport_get_stats(const mesh_tcp_transport_t *transport,
                                  mesh_gateway_stats_t *stats) {
  if (stats == NULL) {
    return;
  }
  if (transport == NULL) {
    memset(stats, 0, sizeof(*stats));
    return;
  }
  *stats = transport->last_stats;
}

esp_err_t mesh_tcp_transport_broadcast(mesh_tcp_transport_t *transport,
                                       const uint8_t *data, size_t length) {
  if (transport == NULL || data == NULL || length == 0 ||
      length > MESH_TELEMETRY_FRAME_SIZE) {
    return ESP_ERR_INVALID_ARG;
  }
  if (!transport->running || transport->active_role != MESH_ROLE_ROOT ||
      transport->broadcast_queue == NULL) {
    return ESP_ERR_INVALID_STATE;
  }

  mesh_tx_frame_t item = {.len = (uint16_t)length};
  memcpy(item.data, data, length);
  if (xQueueSend(transport->broadcast_queue, &item, pdMS_TO_TICKS(50)) !=
      pdTRUE) {
    ESP_LOGW(TAG, "Broadcast queue full, dropping %u bytes", (unsigned)length);
    return ESP_ERR_TIMEOUT;
  }
  if (transport->events != NULL) {
    xEventGroupSetBits(transport->events, TRANSPORT_EVENT_WAKE);
  }
  return ESP_OK;
}

esp_err_t mesh_tcp_transport_send_node_frame(mesh_tcp_transport_t *transport,
                                             const uint8_t *data,
                                             size_t length) {
  if (transport == NULL || data == NULL || length == 0 ||
      length > MESH_TELEMETRY_FRAME_SIZE) {
    return ESP_ERR_INVALID_ARG;
  }
  if (!transport->running || transport->node_socket < 0 ||
      transport->node_tx_queue == NULL) {
    return ESP_ERR_INVALID_STATE;
  }

  mesh_tx_frame_t item = {.len = (uint16_t)length};
  memcpy(item.data, data, length);
  if (xQueueSend(transport->node_tx_queue, &item, pdMS_TO_TICKS(50)) !=
      pdTRUE) {
    return ESP_ERR_TIMEOUT;
  }
  if (transport->events != NULL) {
    xEventGroupSetBits(transport->events, TRANSPORT_EVENT_WAKE);
  }
  return ESP_OK;
}
