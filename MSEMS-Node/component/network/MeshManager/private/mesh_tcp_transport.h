#ifndef MESH_TCP_TRANSPORT_H
#define MESH_TCP_TRANSPORT_H

#include "MeshManager.h"
#include "esp_event.h"
#include "freertos/event_groups.h"
#include "freertos/queue.h"
#include "mesh_stream_parser.h"

#ifndef CONFIG_MESH_TCP_MAX_CLIENTS
#define CONFIG_MESH_TCP_MAX_CLIENTS 5
#endif

typedef struct {
  bool active;
  int fd;
  uint32_t peer_ip;
  char mac[18];
  uint32_t last_sequence;
  TickType_t last_rx_tick;
  TickType_t last_ack_tick;
  mesh_stream_parser_t parser;
} mesh_tcp_client_t;

typedef struct {
  DataManager_t *data;
  QueueHandle_t gateway_queue;
  QueueHandle_t broadcast_queue;
  QueueHandle_t node_tx_queue;
  EventGroupHandle_t events;
  TaskHandle_t task;
  esp_event_handler_instance_t sta_disc_handler;
  esp_event_handler_instance_t sta_ip_handler;

  volatile mesh_role_t desired_role;
  mesh_role_t active_role;
  volatile bool running;
  volatile bool network_changed;

  int node_socket;
  uint32_t connected_sta_ip;
  uint8_t connected_parent_bssid[6];
  TickType_t last_root_rx_tick;
  uint32_t tx_since_ack;
  mesh_stream_parser_t node_parser;
  int listen_socket;
  mesh_tcp_client_t *clients;

  uint32_t sequence;
  uint32_t port_seq[NUM_PORTS];
  uint32_t node_status_seq;
  uint32_t last_status_sig;
  bool has_status_sig;
  uint8_t last_sd_state;
  bool has_sd_state;
  uint32_t reconnect_backoff_ms;
  TickType_t next_connect_tick;
  TickType_t next_send_tick;
  TickType_t next_port_send_tick[NUM_PORTS];
  TickType_t next_node_status_tick;
  TickType_t next_root_telemetry_tick;

  mesh_gateway_stats_t counters;
  mesh_gateway_stats_t last_stats;
  TickType_t stats_tick;
} mesh_tcp_transport_t;

esp_err_t mesh_tcp_transport_start(mesh_tcp_transport_t *transport,
                                   DataManager_t *data,
                                   QueueHandle_t gateway_queue,
                                   mesh_role_t initial_role);
esp_err_t mesh_tcp_transport_stop(mesh_tcp_transport_t *transport,
                                  TickType_t timeout);
void mesh_tcp_transport_set_role(mesh_tcp_transport_t *transport,
                                 mesh_role_t role);
void mesh_tcp_transport_set_gateway_queue(mesh_tcp_transport_t *transport,
                                          QueueHandle_t gateway_queue);
uint8_t mesh_tcp_transport_client_count(const mesh_tcp_transport_t *transport);
void mesh_tcp_transport_get_stats(const mesh_tcp_transport_t *transport,
                                  mesh_gateway_stats_t *stats);
esp_err_t mesh_tcp_transport_broadcast(mesh_tcp_transport_t *transport,
                                       const uint8_t *data, size_t length);
esp_err_t mesh_tcp_transport_send_node_frame(mesh_tcp_transport_t *transport,
                                             const uint8_t *data,
                                             size_t length);
void mesh_tcp_transport_register_downstream_cb(mesh_downstream_cb_t cb);
bool mesh_tcp_transport_handle_control_cmd(mesh_tcp_transport_t *transport,
                                           DataManager_t *data,
                                           const char *json_str, size_t len);
void mesh_tcp_transport_notify_freq_status(mesh_tcp_transport_t *transport);

size_t mesh_tcp_transport_get_root_stress_count(void);
bool mesh_tcp_transport_get_root_stress_node(size_t active_index,
                                             mesh_root_stress_node_t *out);
void mesh_tcp_transport_reset_root_stress(void);

#endif /* MESH_TCP_TRANSPORT_H */
