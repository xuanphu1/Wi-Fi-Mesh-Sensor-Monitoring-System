#ifndef MESH_PAIRING_H
#define MESH_PAIRING_H

#include "DataManager.h"
#include "MeshManager.h"
#include "esp_err.h"
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define MESH_PAIR_SSID_PREFIX "MSMS_"
#define MESH_PAIR_MAX_NEARBY_NODES 6

typedef struct {
  bool is_bound;          /*!< True for Root (own creds) or Bound Node; False for Unbound Node */
  uint8_t mesh_id;        /*!< 1..254 unique per Root; 0xFE for unbound isolation */
  uint8_t channel;        /*!< Wi-Fi primary channel (1..13) */
  uint32_t argot;         /*!< 32-bit ESP-Mesh-Lite secret argot */
  uint8_t root_mac[6];    /*!< Owning Root STA MAC */
  char ssid[33];          /*!< MSMS_<ID_HEX>_<MAC3> */
  char password[24];      /*!< 16-char WPA2-PSK SoftAP password */
} mesh_pair_net_cfg_t;

typedef void (*mesh_pair_upstream_emit_fn)(const char *json, size_t len, void *ctx);

/** Load/generate NVS credentials ("mesh_bind") for Root and Node. Safe to call multiple times. */
esp_err_t mesh_pairing_init(DataManager_t *data);

/** Register callback used by Root to push `mesh_pair_status` JSON upstream to Gateway/Web. */
void mesh_pairing_set_upstream_emitter(mesh_pair_upstream_emit_fn fn, void *ctx);

/** Get active Mesh-Lite network credentials for the requested role. */
void mesh_pairing_get_active_net_cfg(mesh_role_t role, mesh_pair_net_cfg_t *out_cfg);

/** Notify pairing engine when ESP-Mesh-Lite + Wi-Fi has started or role changed. */
esp_err_t mesh_pairing_start_runtime(mesh_role_t role);
void mesh_pairing_set_role(mesh_role_t role);
void mesh_pairing_stop_runtime(void);

/** Run deferred pairing work (crypto/NVS/ESP-NOW TX/status emit) safely on mesh_tcp stack. */
void mesh_pairing_poll(void);

/** True if this Node has been cryptographically bound to a specific Root/Gateway. */
bool mesh_pairing_is_node_bound(void);

/** Copy the bound Gateway SSID (or "UNBOUND") into out_buf. */
void mesh_pairing_get_bound_ssid(char *out_buf, size_t cap);

/** Root-side Web Dashboard controls */
void mesh_pairing_open_window(uint32_t duration_s);
void mesh_pairing_close_window(void);
bool mesh_pairing_is_window_open(uint32_t *out_remaining_s);
esp_err_t mesh_pairing_send_bind_offer_to_mac(const char *mac_str);
void mesh_pairing_emit_status_now(void);

/** Node-side 2-way actions (OLED Menu & Remote Unbind) */
esp_err_t mesh_pairing_scan_gateways(mesh_scanned_gw_t *out_list,
                                     size_t max_count,
                                     size_t *out_count);
esp_err_t mesh_pairing_request_join_gateway(const mesh_scanned_gw_t *gw);
void mesh_pairing_unbind_and_reboot(uint32_t delay_ms);

#ifdef __cplusplus
}
#endif

#endif /* MESH_PAIRING_H */
