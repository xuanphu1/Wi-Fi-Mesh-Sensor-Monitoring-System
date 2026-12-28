#include "mesh_pairing.h"

#include "esp_app_desc.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_mesh_lite_espnow.h"
#include "esp_now.h"
#include "esp_random.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "mbedtls/aes.h"
#include "mbedtls/md.h"
#include "nvs.h"
#include "sdkconfig.h"
#include <ctype.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static const char *TAG = "MeshPair";

#define PAIR_NVS_NS "mesh_bind"
#define PAIR_MAGIC0 'M'
#define PAIR_MAGIC1 'S'
#define PAIR_MAGIC2 'M'
#define PAIR_MAGIC3 'P'
#define PAIR_PROTO_VER 1U

#define PAIR_MSG_DISCOVER 1U
#define PAIR_MSG_JOIN_REQ 2U
#define PAIR_MSG_BIND_OFFER 3U
#define PAIR_MSG_BIND_ACK 4U

#define PAIR_UNBOUND_MESH_ID 0xFEU
#define PAIR_NEARBY_TTL_MS 30000LL
#define PAIR_DISCOVER_INTERVAL_US (2500LL * 1000LL)
#define PAIR_STATUS_THROTTLE_US (1500LL * 1000LL)

#ifndef CONFIG_MESH_CHANNEL
#define CONFIG_MESH_CHANNEL 11
#endif

#ifndef CONFIG_MESH_PAIRING_MASTER_KEY
#define CONFIG_MESH_PAIRING_MASTER_KEY "4D534D535F504149525F4B45595F3031"
#endif

#ifndef CONFIG_MESH_PAIRING_DEFAULT_WINDOW_S
#define CONFIG_MESH_PAIRING_DEFAULT_WINDOW_S 60
#endif

typedef struct __attribute__((packed)) {
  uint8_t magic[4];
  uint8_t version;
  uint8_t msg_type;
  uint8_t flags;
  uint8_t payload_len;
  uint8_t nonce[8];
} pair_hdr_t;

typedef struct __attribute__((packed)) {
  uint8_t node_mac[6];
  uint8_t bat_pct;
  uint8_t fw_maj;
  uint8_t fw_min;
  uint8_t fw_pat;
  uint8_t sensor_count;
  uint8_t reserved;
  char name[16];
} pair_discover_payload_t;

typedef struct __attribute__((packed)) {
  uint8_t mesh_id;
  uint8_t channel;
  uint8_t root_mac[6];
  uint32_t argot;
  char ssid[32];
  char pass[20];
} pair_bind_payload_t;

typedef struct __attribute__((packed)) {
  pair_hdr_t hdr;
  uint8_t ciphertext[sizeof(pair_bind_payload_t)];
  uint8_t hmac_tag[8];
} pair_bind_packet_t;

typedef struct {
  bool used;
  uint8_t mac[6];
  char name[16];
  int8_t rssi;
  uint8_t bat_pct;
  uint8_t fw_maj;
  uint8_t fw_min;
  uint8_t fw_pat;
  bool join_req;
  int64_t last_seen_us;
} nearby_node_entry_t;

static DataManager_t *s_data = NULL;
static bool s_inited = false;
static bool s_espnow_registered = false;
static mesh_role_t s_role = MESH_ROLE_NODE;

/* Root own identity & Node bound identity (kept tiny in static BSS) */
static mesh_pair_net_cfg_t s_root_cfg = {0};
static mesh_pair_net_cfg_t s_node_cfg = {0};

/* Pairing window & nearby table on Root (~360 bytes total) */
static int64_t s_window_expire_us = 0;
static int64_t s_last_status_emit_us = 0;
static nearby_node_entry_t s_nearby[MESH_PAIR_MAX_NEARBY_NODES];
static portMUX_TYPE s_pair_lock = portMUX_INITIALIZER_UNLOCKED;

static mesh_pair_upstream_emit_fn s_emit_fn = NULL;
static void *s_emit_ctx = NULL;

static esp_timer_handle_t s_discover_timer = NULL;
static esp_timer_handle_t s_reboot_timer = NULL;
static uint8_t s_discover_chan_idx = 0;
static const uint8_t k_discover_channels[5] = {
    CONFIG_MESH_CHANNEL, CONFIG_MESH_CHANNEL, 1, CONFIG_MESH_CHANNEL, 6};

/* Deferred work queues so pairing_espnow_recv_cb (Wi-Fi task) and
 * uart_gateway_rx (4KB stack) never run AES/HMAC or snprintf directly! */
static volatile bool s_pending_status_emit = false;
static volatile bool s_pending_status_force = false;
static volatile bool s_has_pending_auto_bind = false;
static uint8_t s_pending_auto_bind_mac[6] = {0};

/* 15s armed bind target so if Node was on ch 1/6 when Web clicked Bind,
 * Root immediately re-sends BIND_OFFER on the Node's very next DISCOVER on Root's channel */
static uint8_t s_armed_bind_mac[6] = {0};
static int64_t s_armed_bind_expire_us = 0;

static volatile bool s_has_pending_bind_pkt = false;
static pair_bind_packet_t s_pending_bind_pkt;
static uint8_t s_pending_bind_src_mac[6] = {0};

static bool s_was_window_open = false;
static int64_t s_pin_channel_until_us = 0;
static uint8_t s_pinned_channel = 0;
static uint8_t s_pinned_gw_bssid[6] = {0};

static esp_err_t ensure_espnow_peer_and_send(const uint8_t peer_mac[6],
                                             const uint8_t *buf,
                                             size_t len,
                                             bool is_broadcast) {
  if (!esp_now_is_peer_exist(peer_mac)) {
    esp_now_peer_info_t peer;
    memset(&peer, 0, sizeof(peer));
    memcpy(peer.peer_addr, peer_mac, 6);
    peer.channel = 0; /* Always follow active Wi-Fi channel */
    peer.ifidx = WIFI_IF_STA;
    peer.encrypt = false;
    esp_err_t add_err = esp_now_add_peer(&peer);
    if (add_err != ESP_OK && add_err != ESP_ERR_ESPNOW_EXIST) {
      ESP_LOGW(TAG, "esp_now_add_peer failed (%s) for " MACSTR,
               esp_err_to_name(add_err), MAC2STR(peer_mac));
      return add_err;
    }
  }
  uint8_t dst[6];
  memcpy(dst, peer_mac, 6);
  if (is_broadcast) {
    return esp_mesh_lite_espnow_send(ESPNOW_DATA_TYPE_RESERVE, dst, buf, len);
  }
  return esp_mesh_lite_espnow_send_and_del_peer(ESPNOW_DATA_TYPE_RESERVE, dst, buf, len);
}

static void load_master_key(uint8_t out_key[16]) {
  const char *hex = CONFIG_MESH_PAIRING_MASTER_KEY;
  memset(out_key, 0x5A, 16);
  if (hex == NULL) {
    return;
  }
  size_t len = strlen(hex);
  for (size_t i = 0; i < 16 && (i * 2 + 1) < len; i++) {
    char pair[3] = {hex[i * 2], hex[i * 2 + 1], '\0'};
    out_key[i] = (uint8_t)strtoul(pair, NULL, 16);
  }
}

static bool compute_hmac_tag8(const uint8_t key[16], const uint8_t *msg,
                              size_t msg_len, uint8_t out_tag[8]) {
  uint8_t full_mac[32];
  const mbedtls_md_info_t *md_info = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  if (md_info == NULL) {
    return false;
  }
  if (mbedtls_md_hmac(md_info, key, 16, msg, msg_len, full_mac) != 0) {
    return false;
  }
  memcpy(out_tag, full_mac, 8);
  return true;
}

static bool encrypt_bind_offer(const pair_bind_payload_t *plain,
                               pair_bind_packet_t *out_pkt) {
  uint8_t key[16];
  load_master_key(key);

  memset(out_pkt, 0, sizeof(*out_pkt));
  out_pkt->hdr.magic[0] = PAIR_MAGIC0;
  out_pkt->hdr.magic[1] = PAIR_MAGIC1;
  out_pkt->hdr.magic[2] = PAIR_MAGIC2;
  out_pkt->hdr.magic[3] = PAIR_MAGIC3;
  out_pkt->hdr.version = PAIR_PROTO_VER;
  out_pkt->hdr.msg_type = PAIR_MSG_BIND_OFFER;
  out_pkt->hdr.flags = 0x01; /* AES-128-CTR + HMAC-SHA256-64 */
  out_pkt->hdr.payload_len = (uint8_t)sizeof(pair_bind_payload_t);
  esp_fill_random(out_pkt->hdr.nonce, sizeof(out_pkt->hdr.nonce));

  /* Zero-heap stack-allocated hardware AES-128-CTR context (~280 B) */
  mbedtls_aes_context aes;
  mbedtls_aes_init(&aes);
  bool ok = false;
  if (mbedtls_aes_setkey_enc(&aes, key, 128) == 0) {
    size_t nc_off = 0;
    uint8_t nonce_counter[16] = {0};
    uint8_t stream_block[16] = {0};
    memcpy(nonce_counter, out_pkt->hdr.nonce, 8);
    if (mbedtls_aes_crypt_ctr(&aes, sizeof(pair_bind_payload_t), &nc_off,
                              nonce_counter, stream_block,
                              (const uint8_t *)plain,
                              out_pkt->ciphertext) == 0) {
      ok = compute_hmac_tag8(key, (const uint8_t *)out_pkt,
                             sizeof(pair_hdr_t) + sizeof(out_pkt->ciphertext),
                             out_pkt->hmac_tag);
    }
  }
  mbedtls_aes_free(&aes);
  return ok;
}

static bool decrypt_bind_offer(const pair_bind_packet_t *pkt,
                               pair_bind_payload_t *out_plain) {
  if (pkt->hdr.magic[0] != PAIR_MAGIC0 || pkt->hdr.magic[1] != PAIR_MAGIC1 ||
      pkt->hdr.magic[2] != PAIR_MAGIC2 || pkt->hdr.magic[3] != PAIR_MAGIC3 ||
      pkt->hdr.version != PAIR_PROTO_VER ||
      pkt->hdr.msg_type != PAIR_MSG_BIND_OFFER ||
      pkt->hdr.payload_len != sizeof(pair_bind_payload_t)) {
    return false;
  }

  uint8_t key[16];
  load_master_key(key);

  uint8_t expected_tag[8];
  if (!compute_hmac_tag8(key, (const uint8_t *)pkt,
                         sizeof(pair_hdr_t) + sizeof(pkt->ciphertext),
                         expected_tag)) {
    return false;
  }

  /* Constant-time HMAC tag verification */
  uint8_t diff = 0;
  for (int i = 0; i < 8; i++) {
    diff |= (uint8_t)(expected_tag[i] ^ pkt->hmac_tag[i]);
  }
  if (diff != 0) {
    ESP_LOGW(TAG, "Rejected BIND_OFFER: HMAC authentication failed!");
    return false;
  }

  mbedtls_aes_context aes;
  mbedtls_aes_init(&aes);
  bool ok = false;
  if (mbedtls_aes_setkey_enc(&aes, key, 128) == 0) {
    size_t nc_off = 0;
    uint8_t nonce_counter[16] = {0};
    uint8_t stream_block[16] = {0};
    memcpy(nonce_counter, pkt->hdr.nonce, 8);
    if (mbedtls_aes_crypt_ctr(&aes, sizeof(pair_bind_payload_t), &nc_off,
                              nonce_counter, stream_block, pkt->ciphertext,
                              (uint8_t *)out_plain) == 0) {
      ok = true;
    }
  }
  mbedtls_aes_free(&aes);
  return ok;
}

static void generate_random_pass16(char out[24]) {
  static const char k_alphabet[] =
      "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  uint8_t rnd[16];
  esp_fill_random(rnd, sizeof(rnd));
  for (int i = 0; i < 16; i++) {
    out[i] = k_alphabet[rnd[i] % (sizeof(k_alphabet) - 1U)];
  }
  out[16] = '\0';
}

static uint8_t derive_root_mesh_id(const uint8_t mac[6]) {
  uint8_t id = (uint8_t)((mac[3] ^ mac[4] ^ mac[5]) & 0xFFU);
  if (id == 0U || id == 0xFEU || id == 0xFFU) {
    id = 0x42U;
  }
  return id;
}

static void init_or_load_root_identity(void) {
  uint8_t mac[6] = {0};
  (void)esp_read_mac(mac, ESP_MAC_WIFI_STA);

  memset(&s_root_cfg, 0, sizeof(s_root_cfg));
  s_root_cfg.is_bound = true;
  memcpy(s_root_cfg.root_mac, mac, 6);
  s_root_cfg.channel = CONFIG_MESH_CHANNEL;

  bool loaded = false;
  nvs_handle_t h = 0;
  if (nvs_open(PAIR_NVS_NS, NVS_READONLY, &h) == ESP_OK) {
    uint8_t mid = 0;
    uint8_t ch = CONFIG_MESH_CHANNEL;
    uint32_t argot = 0;
    size_t ssid_len = sizeof(s_root_cfg.ssid);
    size_t pass_len = sizeof(s_root_cfg.password);
    if (nvs_get_u8(h, "r_mid", &mid) == ESP_OK && mid >= 1 && mid <= 253 &&
        nvs_get_u32(h, "r_argot", &argot) == ESP_OK && argot != 0 &&
        nvs_get_str(h, "r_ssid", s_root_cfg.ssid, &ssid_len) == ESP_OK &&
        nvs_get_str(h, "r_pass", s_root_cfg.password, &pass_len) == ESP_OK &&
        strlen(s_root_cfg.password) >= 8) {
      if (nvs_get_u8(h, "r_ch", &ch) == ESP_OK && ch >= 1 && ch <= 13) {
        s_root_cfg.channel = ch;
      }
      s_root_cfg.mesh_id = mid;
      s_root_cfg.argot = argot;
      loaded = true;
    }
    nvs_close(h);
  }

  if (!loaded) {
    s_root_cfg.mesh_id = derive_root_mesh_id(mac);
    s_root_cfg.argot = esp_random() | 0x01010101UL;
    snprintf(s_root_cfg.ssid, sizeof(s_root_cfg.ssid), "%s%02X_%02X%02X%02X",
             MESH_PAIR_SSID_PREFIX, (unsigned)s_root_cfg.mesh_id,
             mac[3], mac[4], mac[5]);
    generate_random_pass16(s_root_cfg.password);
    s_root_cfg.channel = CONFIG_MESH_CHANNEL;

    if (nvs_open(PAIR_NVS_NS, NVS_READWRITE, &h) == ESP_OK) {
      (void)nvs_set_u8(h, "r_mid", s_root_cfg.mesh_id);
      (void)nvs_set_u8(h, "r_ch", s_root_cfg.channel);
      (void)nvs_set_u32(h, "r_argot", s_root_cfg.argot);
      (void)nvs_set_str(h, "r_ssid", s_root_cfg.ssid);
      (void)nvs_set_str(h, "r_pass", s_root_cfg.password);
      (void)nvs_commit(h);
      nvs_close(h);
    }
    ESP_LOGI(TAG, "Generated unique Root Mesh identity: SSID=%s, mesh_id=%u, ch=%u",
             s_root_cfg.ssid, (unsigned)s_root_cfg.mesh_id, (unsigned)s_root_cfg.channel);
  } else {
    ESP_LOGI(TAG, "Loaded Root Mesh identity: SSID=%s, mesh_id=%u, ch=%u",
             s_root_cfg.ssid, (unsigned)s_root_cfg.mesh_id, (unsigned)s_root_cfg.channel);
  }
}

static void load_node_binding(void) {
  memset(&s_node_cfg, 0, sizeof(s_node_cfg));
  s_node_cfg.is_bound = false;
  s_node_cfg.mesh_id = PAIR_UNBOUND_MESH_ID;
  s_node_cfg.channel = CONFIG_MESH_CHANNEL;
  s_node_cfg.argot = 0x55AA55AAUL;
  strlcpy(s_node_cfg.ssid, "MSMS_UNBOUND", sizeof(s_node_cfg.ssid));
  strlcpy(s_node_cfg.password, "msms_unbound_000", sizeof(s_node_cfg.password));

  nvs_handle_t h = 0;
  if (nvs_open(PAIR_NVS_NS, NVS_READONLY, &h) == ESP_OK) {
    uint8_t bound = 0;
    uint8_t mid = 0;
    uint8_t ch = CONFIG_MESH_CHANNEL;
    uint32_t argot = 0;
    size_t mac_len = 6;
    size_t ssid_len = sizeof(s_node_cfg.ssid);
    size_t pass_len = sizeof(s_node_cfg.password);
    if (nvs_get_u8(h, "n_bound", &bound) == ESP_OK && bound == 1U &&
        nvs_get_u8(h, "n_mid", &mid) == ESP_OK && mid >= 1 && mid <= 253 &&
        nvs_get_u32(h, "n_argot", &argot) == ESP_OK && argot != 0 &&
        nvs_get_str(h, "n_ssid", s_node_cfg.ssid, &ssid_len) == ESP_OK &&
        nvs_get_str(h, "n_pass", s_node_cfg.password, &pass_len) == ESP_OK &&
        strlen(s_node_cfg.password) >= 8) {
      (void)nvs_get_u8(h, "n_ch", &ch);
      (void)nvs_get_blob(h, "n_rmac", s_node_cfg.root_mac, &mac_len);
      s_node_cfg.is_bound = true;
      s_node_cfg.mesh_id = mid;
      s_node_cfg.channel = (ch >= 1 && ch <= 13) ? ch : CONFIG_MESH_CHANNEL;
      s_node_cfg.argot = argot;
      ESP_LOGI(TAG, "Node is BOUND to Gateway SSID=%s (mesh_id=%u, ch=%u)",
               s_node_cfg.ssid, (unsigned)s_node_cfg.mesh_id,
               (unsigned)s_node_cfg.channel);
    } else {
      ESP_LOGI(TAG, "Node is UNBOUND -> will broadcast ESP-NOW discovery until claimed");
    }
    nvs_close(h);
  }
}

static esp_err_t save_node_binding(const pair_bind_payload_t *bind) {
  nvs_handle_t h = 0;
  esp_err_t err = nvs_open(PAIR_NVS_NS, NVS_READWRITE, &h);
  if (err != ESP_OK) {
    return err;
  }
  char ssid_safe[33] = {0};
  char pass_safe[21] = {0};
  memcpy(ssid_safe, bind->ssid, 32);
  memcpy(pass_safe, bind->pass, 20);

  (void)nvs_set_u8(h, "n_bound", 1U);
  (void)nvs_set_u8(h, "n_mid", bind->mesh_id);
  (void)nvs_set_u8(h, "n_ch", bind->channel);
  (void)nvs_set_u32(h, "n_argot", bind->argot);
  (void)nvs_set_blob(h, "n_rmac", bind->root_mac, 6);
  (void)nvs_set_str(h, "n_ssid", ssid_safe);
  (void)nvs_set_str(h, "n_pass", pass_safe);
  err = nvs_commit(h);
  nvs_close(h);

  if (err == ESP_OK) {
    s_node_cfg.is_bound = true;
    s_node_cfg.mesh_id = bind->mesh_id;
    s_node_cfg.channel = bind->channel;
    s_node_cfg.argot = bind->argot;
    memcpy(s_node_cfg.root_mac, bind->root_mac, 6);
    strlcpy(s_node_cfg.ssid, ssid_safe, sizeof(s_node_cfg.ssid));
    strlcpy(s_node_cfg.password, pass_safe, sizeof(s_node_cfg.password));
  }
  return err;
}

static void clear_node_binding_nvs(void) {
  nvs_handle_t h = 0;
  if (nvs_open(PAIR_NVS_NS, NVS_READWRITE, &h) == ESP_OK) {
    (void)nvs_set_u8(h, "n_bound", 0U);
    (void)nvs_erase_key(h, "n_mid");
    (void)nvs_erase_key(h, "n_argot");
    (void)nvs_erase_key(h, "n_ssid");
    (void)nvs_erase_key(h, "n_pass");
    (void)nvs_commit(h);
    nvs_close(h);
  }
  s_node_cfg.is_bound = false;
  s_node_cfg.mesh_id = PAIR_UNBOUND_MESH_ID;
  strlcpy(s_node_cfg.ssid, "MSMS_UNBOUND", sizeof(s_node_cfg.ssid));
}

static void reboot_timer_cb(void *arg) {
  (void)arg;
  ESP_LOGI(TAG, "Restarting to apply new Mesh binding...");
  esp_restart();
}

static void schedule_reboot(uint32_t delay_ms) {
  if (s_reboot_timer == NULL) {
    const esp_timer_create_args_t args = {
        .callback = reboot_timer_cb,
        .name = "pair_reboot",
    };
    (void)esp_timer_create(&args, &s_reboot_timer);
  }
  if (s_reboot_timer != NULL) {
    (void)esp_timer_stop(s_reboot_timer);
    (void)esp_timer_start_once(s_reboot_timer, (int64_t)delay_ms * 1000LL);
  } else {
    esp_restart();
  }
}

static bool parse_mac_string(const char *str, uint8_t out_mac[6]) {
  if (str == NULL) {
    return false;
  }
  unsigned int b[6];
  if (sscanf(str, "%2x:%2x:%2x:%2x:%2x:%2x",
             &b[0], &b[1], &b[2], &b[3], &b[4], &b[5]) != 6) {
    return false;
  }
  for (int i = 0; i < 6; i++) {
    out_mac[i] = (uint8_t)b[i];
  }
  return true;
}

static void send_bind_offer_to_mac_raw(const uint8_t peer_mac[6]) {
  pair_bind_payload_t plain;
  memset(&plain, 0, sizeof(plain));
  plain.mesh_id = s_root_cfg.mesh_id;
  plain.channel = s_root_cfg.channel;
  memcpy(plain.root_mac, s_root_cfg.root_mac, 6);
  plain.argot = s_root_cfg.argot;
  strlcpy(plain.ssid, s_root_cfg.ssid, sizeof(plain.ssid));
  strlcpy(plain.pass, s_root_cfg.password, sizeof(plain.pass));

  pair_bind_packet_t pkt;
  if (!encrypt_bind_offer(&plain, &pkt)) {
    ESP_LOGE(TAG, "Failed to encrypt BIND_OFFER");
    return;
  }

  /* Send twice for wireless reliability, immediately deleting peer to keep 0 peer leak */
  (void)ensure_espnow_peer_and_send(peer_mac, (const uint8_t *)&pkt, sizeof(pkt), false);
  vTaskDelay(pdMS_TO_TICKS(60));
  (void)ensure_espnow_peer_and_send(peer_mac, (const uint8_t *)&pkt, sizeof(pkt), false);

  ESP_LOGI(TAG, "Sent AES-128+HMAC BIND_OFFER to " MACSTR " (SSID=%s, mesh_id=%u)",
           MAC2STR(peer_mac), s_root_cfg.ssid, (unsigned)s_root_cfg.mesh_id);
}

static void emit_pair_status_internal(bool force) {
  if (s_role != MESH_ROLE_ROOT || s_emit_fn == NULL) {
    return;
  }
  int64_t now_us = esp_timer_get_time();
  if (!force && (now_us - s_last_status_emit_us) < PAIR_STATUS_THROTTLE_US) {
    return;
  }
  s_last_status_emit_us = now_us;

  uint32_t rem_s = 0;
  bool open = mesh_pairing_is_window_open(&rem_s);

  static nearby_node_entry_t snap[MESH_PAIR_MAX_NEARBY_NODES];
  portENTER_CRITICAL(&s_pair_lock);
  memcpy(snap, s_nearby, sizeof(snap));
  portEXIT_CRITICAL(&s_pair_lock);

  static char json[768];
  int off = snprintf(
      json, sizeof(json),
      "{\"type\":\"mesh_pair_status\",\"root_mac\":\"%02X:%02X:%02X:%02X:%02X:%02X\","
      "\"mesh_id\":%u,\"ssid\":\"%s\",\"channel\":%u,"
      "\"pairing_open\":%s,\"remaining_s\":%" PRIu32 ",\"nearby\":[",
      s_root_cfg.root_mac[0], s_root_cfg.root_mac[1], s_root_cfg.root_mac[2],
      s_root_cfg.root_mac[3], s_root_cfg.root_mac[4], s_root_cfg.root_mac[5],
      (unsigned)s_root_cfg.mesh_id, s_root_cfg.ssid, (unsigned)s_root_cfg.channel,
      open ? "true" : "false", rem_s);

  if (off < 0 || (size_t)off >= sizeof(json) - 4U) {
    return;
  }

  bool first = true;
  for (int i = 0; i < MESH_PAIR_MAX_NEARBY_NODES; i++) {
    if (!snap[i].used) {
      continue;
    }
    int64_t age_ms = (now_us - snap[i].last_seen_us) / 1000LL;
    if (age_ms < 0) age_ms = 0;
    if (age_ms > PAIR_NEARBY_TTL_MS) {
      continue;
    }
    int n = snprintf(
        json + off, sizeof(json) - (size_t)off,
        "%s{\"mac\":\"%02X:%02X:%02X:%02X:%02X:%02X\",\"name\":\"%s\","
        "\"rssi\":%d,\"bat\":%u,\"fw\":\"%u.%u.%u\",\"join_req\":%s,\"age_s\":%d}",
        first ? "" : ",",
        snap[i].mac[0], snap[i].mac[1], snap[i].mac[2],
        snap[i].mac[3], snap[i].mac[4], snap[i].mac[5],
        snap[i].name, (int)snap[i].rssi, (unsigned)snap[i].bat_pct,
        (unsigned)snap[i].fw_maj, (unsigned)snap[i].fw_min, (unsigned)snap[i].fw_pat,
        snap[i].join_req ? "true" : "false", (int)(age_ms / 1000LL));
    if (n <= 0 || (size_t)(off + n) >= sizeof(json) - 4U) {
      break;
    }
    off += n;
    first = false;
  }

  int tail = snprintf(json + off, sizeof(json) - (size_t)off, "]}");
  if (tail > 0 && (size_t)(off + tail) < sizeof(json)) {
    off += tail;
    s_emit_fn(json, (size_t)off, s_emit_ctx);
  }
}

static void record_nearby_node(const uint8_t src_mac[6],
                               const pair_discover_payload_t *p,
                               int8_t rssi,
                               bool is_join_req) {
  int64_t now_us = esp_timer_get_time();
  portENTER_CRITICAL(&s_pair_lock);
  int slot = -1;
  int oldest_slot = 0;
  int64_t oldest_ts = INT64_MAX;
  for (int i = 0; i < MESH_PAIR_MAX_NEARBY_NODES; i++) {
    if (s_nearby[i].used && memcmp(s_nearby[i].mac, src_mac, 6) == 0) {
      slot = i;
      break;
    }
    if (!s_nearby[i].used && slot < 0) {
      slot = i;
    }
    if (s_nearby[i].used && s_nearby[i].last_seen_us < oldest_ts) {
      oldest_ts = s_nearby[i].last_seen_us;
      oldest_slot = i;
    }
  }
  if (slot < 0) {
    slot = oldest_slot;
  }
  s_nearby[slot].used = true;
  memcpy(s_nearby[slot].mac, src_mac, 6);
  strlcpy(s_nearby[slot].name, p->name, sizeof(s_nearby[slot].name));
  s_nearby[slot].rssi = rssi;
  s_nearby[slot].bat_pct = p->bat_pct;
  s_nearby[slot].fw_maj = p->fw_maj;
  s_nearby[slot].fw_min = p->fw_min;
  s_nearby[slot].fw_pat = p->fw_pat;
  if (is_join_req) {
    s_nearby[slot].join_req = true;
  }
  s_nearby[slot].last_seen_us = now_us;
  portEXIT_CRITICAL(&s_pair_lock);
}

static void remove_nearby_node(const uint8_t src_mac[6]) {
  portENTER_CRITICAL(&s_pair_lock);
  for (int i = 0; i < MESH_PAIR_MAX_NEARBY_NODES; i++) {
    if (s_nearby[i].used && memcmp(s_nearby[i].mac, src_mac, 6) == 0) {
      s_nearby[i].used = false;
      break;
    }
  }
  portEXIT_CRITICAL(&s_pair_lock);
}

static void build_discover_packet(uint8_t msg_type,
                                  uint8_t out_buf[sizeof(pair_hdr_t) + sizeof(pair_discover_payload_t)]) {
  pair_hdr_t *hdr = (pair_hdr_t *)out_buf;
  pair_discover_payload_t *pl = (pair_discover_payload_t *)(out_buf + sizeof(pair_hdr_t));
  memset(out_buf, 0, sizeof(pair_hdr_t) + sizeof(pair_discover_payload_t));

  hdr->magic[0] = PAIR_MAGIC0;
  hdr->magic[1] = PAIR_MAGIC1;
  hdr->magic[2] = PAIR_MAGIC2;
  hdr->magic[3] = PAIR_MAGIC3;
  hdr->version = PAIR_PROTO_VER;
  hdr->msg_type = msg_type;
  hdr->payload_len = (uint8_t)sizeof(pair_discover_payload_t);
  esp_fill_random(hdr->nonce, sizeof(hdr->nonce));

  (void)esp_read_mac(pl->node_mac, ESP_MAC_WIFI_STA);
  pl->bat_pct = (s_data != NULL) ? s_data->objectInfo.batteryInfo.levelPercent : 0;
  if (s_data != NULL) {
    pl->fw_maj = s_data->version[0];
    pl->fw_min = s_data->version[1];
    pl->fw_pat = s_data->version[2];
    uint8_t sc = 0;
    for (int i = 0; i < NUM_PORTS; i++) {
      if (s_data->selectedSensor[i] != SENSOR_NONE) sc++;
    }
    pl->sensor_count = sc;
  }
  snprintf(pl->name, sizeof(pl->name), "NODE_%02X%02X%02X",
           pl->node_mac[3], pl->node_mac[4], pl->node_mac[5]);
}

static void discover_timer_cb(void *arg) {
  (void)arg;
  if (s_role != MESH_ROLE_NODE || s_node_cfg.is_bound) {
    return;
  }

  int64_t now_us = esp_timer_get_time();
  uint8_t msg_type = PAIR_MSG_DISCOVER;
  if (s_pinned_channel >= 1 && s_pinned_channel <= 13 &&
      now_us < s_pin_channel_until_us) {
    /* Stay pinned on user-selected Gateway channel for 15s and keep sending JOIN_REQ */
    (void)esp_wifi_set_channel(s_pinned_channel, WIFI_SECOND_CHAN_NONE);
    msg_type = PAIR_MSG_JOIN_REQ;
  } else {
    /* Cycle channels prioritizing CONFIG_MESH_CHANNEL (11) while still reaching 1 & 6 */
    uint8_t ch = k_discover_channels[s_discover_chan_idx % 5U];
    s_discover_chan_idx++;
    (void)esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);
  }

  uint8_t pkt[sizeof(pair_hdr_t) + sizeof(pair_discover_payload_t)];
  build_discover_packet(msg_type, pkt);

  if (msg_type == PAIR_MSG_JOIN_REQ) {
    (void)ensure_espnow_peer_and_send(s_pinned_gw_bssid, pkt, sizeof(pkt), false);
  }
  const uint8_t bcast[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
  (void)ensure_espnow_peer_and_send(bcast, pkt, sizeof(pkt), true);
}

static esp_err_t pairing_espnow_recv_cb(const esp_now_recv_info_t *recv_info,
                                        const uint8_t *data, int len) {
  /* Runs inside Wi-Fi task: keep ultra-fast, zero blocking, zero crypto/NVS here! */
  if (recv_info == NULL || data == NULL || len < (int)sizeof(pair_hdr_t)) {
    return ESP_OK;
  }

  const pair_hdr_t *hdr = (const pair_hdr_t *)data;
  if (hdr->magic[0] != PAIR_MAGIC0 || hdr->magic[1] != PAIR_MAGIC1 ||
      hdr->magic[2] != PAIR_MAGIC2 || hdr->magic[3] != PAIR_MAGIC3 ||
      hdr->version != PAIR_PROTO_VER) {
    return ESP_OK;
  }

  int8_t rssi = (recv_info->rx_ctrl != NULL) ? (int8_t)recv_info->rx_ctrl->rssi : -70;

  if (s_role == MESH_ROLE_ROOT) {
    if ((hdr->msg_type == PAIR_MSG_DISCOVER || hdr->msg_type == PAIR_MSG_JOIN_REQ) &&
        len >= (int)(sizeof(pair_hdr_t) + sizeof(pair_discover_payload_t))) {
      const pair_discover_payload_t *pl =
          (const pair_discover_payload_t *)(data + sizeof(pair_hdr_t));
      bool is_join = (hdr->msg_type == PAIR_MSG_JOIN_REQ);
      record_nearby_node(recv_info->src_addr, pl, rssi, is_join);

      /* Defer auto-approve BIND_OFFER + status JSON to mesh_pairing_poll() */
      int64_t now_us = esp_timer_get_time();
      portENTER_CRITICAL(&s_pair_lock);
      bool armed_match = (s_armed_bind_expire_us > now_us) &&
                         (memcmp(s_armed_bind_mac, recv_info->src_addr, 6) == 0);
      if ((armed_match || (is_join && mesh_pairing_is_window_open(NULL))) &&
          !s_has_pending_auto_bind) {
        memcpy(s_pending_auto_bind_mac, recv_info->src_addr, 6);
        s_has_pending_auto_bind = true;
      }
      s_pending_status_emit = true;
      if (is_join) {
        s_pending_status_force = true;
      }
      portEXIT_CRITICAL(&s_pair_lock);
    } else if (hdr->msg_type == PAIR_MSG_BIND_ACK) {
      remove_nearby_node(recv_info->src_addr);
      portENTER_CRITICAL(&s_pair_lock);
      if (memcmp(s_armed_bind_mac, recv_info->src_addr, 6) == 0) {
        s_armed_bind_expire_us = 0;
      }
      s_pending_status_emit = true;
      s_pending_status_force = true;
      portEXIT_CRITICAL(&s_pair_lock);
    }
    return ESP_OK;
  }

  /* NODE role: stash raw BIND_OFFER for deferred AES-128+HMAC verification on mesh_tcp stack */
  if (s_role == MESH_ROLE_NODE && !s_node_cfg.is_bound &&
      hdr->msg_type == PAIR_MSG_BIND_OFFER &&
      len >= (int)sizeof(pair_bind_packet_t)) {
    portENTER_CRITICAL(&s_pair_lock);
    if (!s_has_pending_bind_pkt) {
      memcpy(&s_pending_bind_pkt, data, sizeof(pair_bind_packet_t));
      memcpy(s_pending_bind_src_mac, recv_info->src_addr, 6);
      s_has_pending_bind_pkt = true;
    }
    portEXIT_CRITICAL(&s_pair_lock);
  }
  return ESP_OK;
}

void mesh_pairing_poll(void) {
  if (!s_inited) {
    return;
  }

  if (s_role == MESH_ROLE_ROOT) {
    uint8_t auto_mac[6];
    bool do_auto_bind = false;
    bool do_emit = false;
    bool force_emit = false;

    bool is_open = mesh_pairing_is_window_open(NULL);
    if (s_was_window_open && !is_open) {
      force_emit = true;
      do_emit = true;
      ESP_LOGI(TAG, "Root pairing window expired -> CLOSED");
    }
    s_was_window_open = is_open;

    portENTER_CRITICAL(&s_pair_lock);
    if (s_has_pending_auto_bind) {
      memcpy(auto_mac, s_pending_auto_bind_mac, 6);
      s_has_pending_auto_bind = false;
      do_auto_bind = true;
    }
    if (s_pending_status_emit) {
      do_emit = true;
      if (s_pending_status_force) {
        force_emit = true;
      }
      s_pending_status_emit = false;
      s_pending_status_force = false;
    }
    portEXIT_CRITICAL(&s_pair_lock);

    if (do_auto_bind) {
      ESP_LOGI(TAG, "Dispatching AES-128+HMAC BIND_OFFER to " MACSTR " on mesh_tcp stack",
               MAC2STR(auto_mac));
      send_bind_offer_to_mac_raw(auto_mac);
      force_emit = true;
      do_emit = true;
    }
    if (do_emit) {
      emit_pair_status_internal(force_emit);
    }
    return;
  }

  /* NODE role: verify & apply pending BIND_OFFER safely on mesh_tcp 8KB stack */
  if (s_role == MESH_ROLE_NODE && !s_node_cfg.is_bound && s_has_pending_bind_pkt) {
    pair_bind_packet_t pkt;
    uint8_t src_mac[6];
    portENTER_CRITICAL(&s_pair_lock);
    pkt = s_pending_bind_pkt;
    memcpy(src_mac, s_pending_bind_src_mac, 6);
    s_has_pending_bind_pkt = false;
    portEXIT_CRITICAL(&s_pair_lock);

    pair_bind_payload_t plain;
    if (!decrypt_bind_offer(&pkt, &plain)) {
      return;
    }
    if (plain.mesh_id == 0 || plain.mesh_id >= 254 || strlen(plain.pass) < 8) {
      ESP_LOGW(TAG, "Ignored invalid BIND_OFFER fields");
      return;
    }

    if (save_node_binding(&plain) == ESP_OK) {
      ESP_LOGI(TAG, "Authenticated BIND_OFFER accepted! Locking to %s (mesh_id=%u, ch=%u)",
               s_node_cfg.ssid, (unsigned)s_node_cfg.mesh_id, (unsigned)s_node_cfg.channel);

      pair_hdr_t ack;
      memset(&ack, 0, sizeof(ack));
      ack.magic[0] = PAIR_MAGIC0;
      ack.magic[1] = PAIR_MAGIC1;
      ack.magic[2] = PAIR_MAGIC2;
      ack.magic[3] = PAIR_MAGIC3;
      ack.version = PAIR_PROTO_VER;
      ack.msg_type = PAIR_MSG_BIND_ACK;
      (void)ensure_espnow_peer_and_send(src_mac, (const uint8_t *)&ack, sizeof(ack), false);

      if (s_discover_timer != NULL) {
        (void)esp_timer_stop(s_discover_timer);
      }
      schedule_reboot(350);
    }
  }
}

esp_err_t mesh_pairing_init(DataManager_t *data) {
  if (data != NULL) {
    s_data = data;
  }
  if (s_inited) {
    return ESP_OK;
  }
  memset(s_nearby, 0, sizeof(s_nearby));
  init_or_load_root_identity();
  load_node_binding();
  s_inited = true;
  return ESP_OK;
}

void mesh_pairing_set_upstream_emitter(mesh_pair_upstream_emit_fn fn, void *ctx) {
  s_emit_fn = fn;
  s_emit_ctx = ctx;
}

void mesh_pairing_get_active_net_cfg(mesh_role_t role, mesh_pair_net_cfg_t *out_cfg) {
  if (out_cfg == NULL) {
    return;
  }
  if (!s_inited) {
    (void)mesh_pairing_init(s_data);
  }
  if (role == MESH_ROLE_ROOT) {
    *out_cfg = s_root_cfg;
  } else {
    *out_cfg = s_node_cfg;
  }
}

esp_err_t mesh_pairing_start_runtime(mesh_role_t role) {
  if (!s_inited) {
    (void)mesh_pairing_init(s_data);
  }
  s_role = role;

  if (!s_espnow_registered) {
    esp_err_t err = esp_mesh_lite_espnow_recv_cb_register(
        ESPNOW_DATA_TYPE_RESERVE, pairing_espnow_recv_cb);
    if (err == ESP_OK) {
      s_espnow_registered = true;
    } else {
      ESP_LOGW(TAG, "esp_mesh_lite_espnow_recv_cb_register failed: %s",
               esp_err_to_name(err));
    }
  }

  if (s_discover_timer == NULL) {
    const esp_timer_create_args_t args = {
        .callback = discover_timer_cb,
        .name = "pair_discover",
    };
    (void)esp_timer_create(&args, &s_discover_timer);
  }

  if (s_discover_timer != NULL) {
    (void)esp_timer_stop(s_discover_timer);
    if (s_role == MESH_ROLE_NODE && !s_node_cfg.is_bound) {
      (void)esp_timer_start_periodic(s_discover_timer, PAIR_DISCOVER_INTERVAL_US);
      ESP_LOGI(TAG, "Unbound Node ESP-NOW discovery broadcast started");
    }
  }

  return ESP_OK;
}

void mesh_pairing_set_role(mesh_role_t role) {
  s_role = role;
  if (s_discover_timer != NULL) {
    (void)esp_timer_stop(s_discover_timer);
    if (s_role == MESH_ROLE_NODE && !s_node_cfg.is_bound) {
      (void)esp_timer_start_periodic(s_discover_timer, PAIR_DISCOVER_INTERVAL_US);
    }
  }
  if (s_role == MESH_ROLE_ROOT) {
    portENTER_CRITICAL(&s_pair_lock);
    s_pending_status_emit = true;
    s_pending_status_force = true;
    portEXIT_CRITICAL(&s_pair_lock);
  }
}

void mesh_pairing_stop_runtime(void) {
  if (s_discover_timer != NULL) {
    (void)esp_timer_stop(s_discover_timer);
  }
}

bool mesh_pairing_is_node_bound(void) {
  if (!s_inited) {
    (void)mesh_pairing_init(s_data);
  }
  return s_node_cfg.is_bound;
}

void mesh_pairing_get_bound_ssid(char *out_buf, size_t cap) {
  if (out_buf == NULL || cap == 0) {
    return;
  }
  if (!s_inited) {
    (void)mesh_pairing_init(s_data);
  }
  if (s_node_cfg.is_bound) {
    strlcpy(out_buf, s_node_cfg.ssid, cap);
  } else {
    strlcpy(out_buf, "UNBOUND", cap);
  }
}

void mesh_pairing_open_window(uint32_t duration_s) {
  if (duration_s == 0U || duration_s > 300U) {
    duration_s = CONFIG_MESH_PAIRING_DEFAULT_WINDOW_S;
  }
  s_window_expire_us = esp_timer_get_time() + (int64_t)duration_s * 1000000LL;
  ESP_LOGI(TAG, "Root pairing window OPEN for %" PRIu32 "s (SSID=%s)",
           duration_s, s_root_cfg.ssid);
  portENTER_CRITICAL(&s_pair_lock);
  s_pending_status_emit = true;
  s_pending_status_force = true;
  portEXIT_CRITICAL(&s_pair_lock);
}

void mesh_pairing_close_window(void) {
  s_window_expire_us = 0;
  ESP_LOGI(TAG, "Root pairing window CLOSED");
  portENTER_CRITICAL(&s_pair_lock);
  s_pending_status_emit = true;
  s_pending_status_force = true;
  portEXIT_CRITICAL(&s_pair_lock);
}

bool mesh_pairing_is_window_open(uint32_t *out_remaining_s) {
  int64_t now_us = esp_timer_get_time();
  if (s_window_expire_us > now_us) {
    if (out_remaining_s != NULL) {
      *out_remaining_s = (uint32_t)((s_window_expire_us - now_us + 999999LL) / 1000000LL);
    }
    return true;
  }
  if (out_remaining_s != NULL) {
    *out_remaining_s = 0;
  }
  return false;
}

esp_err_t mesh_pairing_send_bind_offer_to_mac(const char *mac_str) {
  if (s_role != MESH_ROLE_ROOT) {
    return ESP_ERR_INVALID_STATE;
  }
  uint8_t peer_mac[6];
  if (!parse_mac_string(mac_str, peer_mac)) {
    return ESP_ERR_INVALID_ARG;
  }
  /* Defer AES-128+HMAC & ESP-NOW TX to mesh_pairing_poll() on mesh_tcp's 8KB stack
   * so uart_gateway_rx (4KB stack) never overflows! Also arm 15s auto-retry on next DISCOVER. */
  int64_t expire_us = esp_timer_get_time() + 15000000LL;
  portENTER_CRITICAL(&s_pair_lock);
  memcpy(s_pending_auto_bind_mac, peer_mac, 6);
  s_has_pending_auto_bind = true;
  memcpy(s_armed_bind_mac, peer_mac, 6);
  s_armed_bind_expire_us = expire_us;
  s_pending_status_emit = true;
  s_pending_status_force = true;
  portEXIT_CRITICAL(&s_pair_lock);
  ESP_LOGI(TAG, "Queued BIND_OFFER for " MACSTR " (armed 15s)", MAC2STR(peer_mac));
  return ESP_OK;
}

void mesh_pairing_emit_status_now(void) {
  portENTER_CRITICAL(&s_pair_lock);
  s_pending_status_emit = true;
  s_pending_status_force = true;
  portEXIT_CRITICAL(&s_pair_lock);
}

esp_err_t mesh_pairing_scan_gateways(mesh_scanned_gw_t *out_list,
                                     size_t max_count,
                                     size_t *out_count) {
  if (out_list == NULL || max_count == 0 || out_count == NULL) {
    return ESP_ERR_INVALID_ARG;
  }
  *out_count = 0;

  wifi_scan_config_t scan_cfg = {
      .ssid = NULL,
      .bssid = NULL,
      .channel = 0,
      .show_hidden = false,
      .scan_type = WIFI_SCAN_TYPE_ACTIVE,
  };
  esp_err_t err = esp_wifi_scan_start(&scan_cfg, true);
  if (err != ESP_OK) {
    ESP_LOGW(TAG, "Wi-Fi scan for MSMS Gateways failed: %s", esp_err_to_name(err));
    return err;
  }

  uint16_t ap_num = 0;
  (void)esp_wifi_scan_get_ap_num(&ap_num);
  if (ap_num == 0) {
    return ESP_OK;
  }
  if (ap_num > 16) {
    ap_num = 16;
  }

  wifi_ap_record_t *recs = calloc(ap_num, sizeof(wifi_ap_record_t));
  if (recs == NULL) {
    return ESP_ERR_NO_MEM;
  }
  err = esp_wifi_scan_get_ap_records(&ap_num, recs);
  if (err != ESP_OK) {
    free(recs);
    return err;
  }

  size_t found = 0;
  size_t prefix_len = strlen(MESH_PAIR_SSID_PREFIX);
  for (uint16_t i = 0; i < ap_num && found < max_count; i++) {
    const char *ssid = (const char *)recs[i].ssid;
    if (strncmp(ssid, MESH_PAIR_SSID_PREFIX, prefix_len) != 0) {
      continue;
    }
    if (strcmp(ssid, "MSMS_UNBOUND") == 0) {
      continue;
    }
    /* Deduplicate by SSID (keep strongest RSSI) */
    bool dup = false;
    for (size_t j = 0; j < found; j++) {
      if (strcmp(out_list[j].ssid, ssid) == 0) {
        if (recs[i].rssi > out_list[j].rssi) {
          out_list[j].rssi = recs[i].rssi;
          memcpy(out_list[j].bssid, recs[i].bssid, 6);
          out_list[j].channel = recs[i].primary;
        }
        dup = true;
        break;
      }
    }
    if (dup) {
      continue;
    }

    strlcpy(out_list[found].ssid, ssid, sizeof(out_list[found].ssid));
    memcpy(out_list[found].bssid, recs[i].bssid, 6);
    out_list[found].channel = recs[i].primary;
    out_list[found].rssi = recs[i].rssi;
    unsigned int mid = 0;
    if (sscanf(ssid + prefix_len, "%2x", &mid) == 1) {
      out_list[found].mesh_id = (uint8_t)mid;
    } else {
      out_list[found].mesh_id = 0;
    }
    found++;
  }

  free(recs);

  /* Sort strongest RSSI first */
  for (size_t i = 0; i < found; i++) {
    for (size_t j = i + 1; j < found; j++) {
      if (out_list[j].rssi > out_list[i].rssi) {
        mesh_scanned_gw_t tmp = out_list[i];
        out_list[i] = out_list[j];
        out_list[j] = tmp;
      }
    }
  }

  *out_count = found;
  ESP_LOGI(TAG, "Scanned %u MSMS Gateway(s) nearby", (unsigned)found);
  return ESP_OK;
}

esp_err_t mesh_pairing_request_join_gateway(const mesh_scanned_gw_t *gw) {
  if (gw == NULL) {
    return ESP_ERR_INVALID_ARG;
  }
  /* Clear any old binding so Node accepts the target Gateway's BIND_OFFER */
  clear_node_binding_nvs();
  s_role = MESH_ROLE_NODE;

  /* Pin channel for 15s so discover_timer_cb keeps re-sending JOIN_REQ on target channel */
  s_pinned_channel = gw->channel;
  memcpy(s_pinned_gw_bssid, gw->bssid, 6);
  s_pin_channel_until_us = esp_timer_get_time() + 15000000LL;

  if (gw->channel >= 1 && gw->channel <= 13) {
    (void)esp_wifi_set_channel(gw->channel, WIFI_SECOND_CHAN_NONE);
  }

  uint8_t pkt[sizeof(pair_hdr_t) + sizeof(pair_discover_payload_t)];
  build_discover_packet(PAIR_MSG_JOIN_REQ, pkt);

  esp_err_t err = ensure_espnow_peer_and_send(gw->bssid, pkt, sizeof(pkt), false);
  /* Also send broadcast on target channel in case AP MAC != STA MAC on Root */
  const uint8_t bcast[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
  (void)ensure_espnow_peer_and_send(bcast, pkt, sizeof(pkt), true);

  if (s_discover_timer != NULL) {
    (void)esp_timer_stop(s_discover_timer);
    (void)esp_timer_start_periodic(s_discover_timer, PAIR_DISCOVER_INTERVAL_US);
  }

  ESP_LOGI(TAG, "Sent JOIN_REQ to %s (ch=%u, rssi=%d)",
           gw->ssid, (unsigned)gw->channel, (int)gw->rssi);
  return err;
}

void mesh_pairing_unbind_and_reboot(uint32_t delay_ms) {
  clear_node_binding_nvs();
  ESP_LOGI(TAG, "Node UNBOUND from Mesh (NVS cleared). Rebooting in %" PRIu32 " ms...",
           delay_ms);
  schedule_reboot(delay_ms > 0 ? delay_ms : 250U);
}
