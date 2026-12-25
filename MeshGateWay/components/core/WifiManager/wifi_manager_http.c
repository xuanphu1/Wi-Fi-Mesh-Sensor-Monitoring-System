#include "wifi_manager_internal.h"

/** Triển khai trong WebSocKetHandle — tránh REQUIRES vòng CMake. */
esp_err_t save_ws_url(const char *url);
const char *get_ws_url(void);

#if defined(CONFIG_HTTP_PORT)
static uint16_t s_http_port_store = CONFIG_HTTP_PORT;
#else
static uint16_t s_http_port_store = 80;
#endif
static char s_http_ip_store[16] = "0.0.0.0";

esp_err_t wifi_http_load_config_from_nvs(void)
{
    nvs_handle_t h;
    esp_err_t err = nvs_open("http_cfg", NVS_READONLY, &h);
    if (err != ESP_OK) {
        return err;
    }
    size_t len = sizeof(s_http_ip_store);
    err = nvs_get_str(h, "http_ip", s_http_ip_store, &len);
    if (err != ESP_OK) {
        nvs_close(h);
        return err;
    }
    uint16_t p = 0;
    if (nvs_get_u16(h, "http_port", &p) == ESP_OK && p != 0) {
        s_http_port_store = p;
    }
    nvs_close(h);
    return ESP_OK;
}

esp_err_t save_http_config(const char *ip, uint16_t port)
{
    if (ip == NULL || strlen(ip) == 0) {
        return ESP_ERR_INVALID_ARG;
    }
    nvs_handle_t h;
    esp_err_t err = nvs_open("http_cfg", NVS_READWRITE, &h);
    if (err != ESP_OK) {
        return err;
    }
    err = nvs_set_str(h, "http_ip", ip);
    if (err != ESP_OK) {
        nvs_close(h);
        return err;
    }
    err = nvs_set_u16(h, "http_port", port);
    if (err != ESP_OK) {
        nvs_close(h);
        return err;
    }
    err = nvs_commit(h);
    nvs_close(h);
    if (err != ESP_OK) {
        return err;
    }
    strncpy(s_http_ip_store, ip, sizeof(s_http_ip_store) - 1);
    s_http_ip_store[sizeof(s_http_ip_store) - 1] = '\0';
    s_http_port_store = port;
    return ESP_OK;
}

const char *get_http_ip(void)
{
    return s_http_ip_store;
}

uint16_t get_http_port(void)
{
    return s_http_port_store;
}

static esp_err_t send_spiffs_file(httpd_req_t *req, const char *path, const char *content_type)
{
    FILE *file = fopen(path, "r");
    if (file == NULL) {
        ESP_LOGE(WIFI_TAG, "Failed to open %s", path);
        httpd_resp_send_404(req);
        return ESP_FAIL;
    }

    httpd_resp_set_type(req, content_type);
    httpd_resp_set_hdr(req, "Connection", "close");

    char chunk[512];
    while (!feof(file)) {
        size_t read_len = fread(chunk, 1, sizeof(chunk), file);
        if (read_len > 0) {
            esp_err_t err = httpd_resp_send_chunk(req, chunk, read_len);
            if (err != ESP_OK) {
                if (err == ESP_ERR_HTTPD_RESP_SEND) {
                    ESP_LOGD(WIFI_TAG, "Client closed connection while sending %s", path);
                } else {
                    ESP_LOGW(WIFI_TAG, "Failed to send %s chunk: %s", path, esp_err_to_name(err));
                }
                fclose(file);
                return err;
            }
        }
        if (ferror(file)) {
            ESP_LOGE(WIFI_TAG, "Failed to read %s", path);
            fclose(file);
            return ESP_FAIL;
        }
    }

    fclose(file);
    httpd_resp_send_chunk(req, NULL, 0);
    return ESP_OK;
}

esp_err_t root_handler(httpd_req_t *req)
{
    return send_spiffs_file(req, "/spiffs/index.html", "text/html");
}

esp_err_t wifi_config_handler(httpd_req_t *req)
{
    char content[512];
    int recv_len = httpd_req_recv(req, content, sizeof(content) - 1);
    if (recv_len <= 0) {
        return ESP_FAIL;
    }
    content[recv_len] = '\0';

    cJSON *root = cJSON_Parse(content);
    if (root == NULL) {
        return ESP_FAIL;
    }

    cJSON *ssid_json = cJSON_GetObjectItem(root, "ssid");
    cJSON *password_json = cJSON_GetObjectItem(root, "password");
    cJSON *ws_url_json = cJSON_GetObjectItem(root, "ws_url");
    cJSON *http_ip_json = cJSON_GetObjectItem(root, "http_ip");
    cJSON *http_port_json = cJSON_GetObjectItem(root, "http_port");

    if (cJSON_IsString(ws_url_json)) {
        char ws_url[128];
        strncpy(ws_url, ws_url_json->valuestring, sizeof(ws_url) - 1);
        ws_url[sizeof(ws_url) - 1] = '\0';

        ESP_LOGI(WIFI_TAG, "Configuring WebSocket URL: %s", ws_url);
        if (save_ws_url(ws_url) == ESP_OK) {
            ESP_LOGI(WIFI_TAG, "WebSocket URL set in RAM only (not flash; lost on reboot)");
        } else {
            ESP_LOGE(WIFI_TAG, "Failed to set WebSocket URL");
        }
    }

    if (cJSON_IsString(http_ip_json)) {
        char http_ip[16];
        strncpy(http_ip, http_ip_json->valuestring, sizeof(http_ip) - 1);
        http_ip[sizeof(http_ip) - 1] = '\0';

#if defined(CONFIG_HTTP_PORT)
        uint16_t http_port = CONFIG_HTTP_PORT;
#else
        uint16_t http_port = 80;
#endif
        if (cJSON_IsNumber(http_port_json)) {
            http_port = (uint16_t)cJSON_GetNumberValue(http_port_json);
        }

        ESP_LOGI(WIFI_TAG, "Configuring HTTP: IP=%s, Port=%d", http_ip, http_port);
        if (save_http_config(http_ip, http_port) == ESP_OK) {
            ESP_LOGI(WIFI_TAG, "HTTP configuration saved successfully");
        } else {
            ESP_LOGE(WIFI_TAG, "Failed to save HTTP configuration");
        }
    } else if (cJSON_IsNumber(http_port_json)) {
        uint16_t http_port = (uint16_t)cJSON_GetNumberValue(http_port_json);
        const char *current_ip = get_http_ip();

        ESP_LOGI(WIFI_TAG, "Configuring HTTP Port: %d (IP: %s)", http_port, current_ip);
        if (save_http_config(current_ip, http_port) == ESP_OK) {
            ESP_LOGI(WIFI_TAG, "HTTP Port configuration saved successfully");
        } else {
            ESP_LOGE(WIFI_TAG, "Failed to save HTTP Port configuration");
        }
    }

    if (cJSON_IsString(ssid_json) && cJSON_IsString(password_json)) {
        char ssid[33];
        char password[65];
        strncpy(ssid, ssid_json->valuestring, sizeof(ssid) - 1);
        strncpy(password, password_json->valuestring, sizeof(password) - 1);
        ssid[sizeof(ssid) - 1] = '\0';
        password[sizeof(password) - 1] = '\0';

        ESP_LOGI(WIFI_TAG, "Configuring WiFi: SSID=%s", ssid);

        wifi_manager_ctx_t *ctx = wifi_manager_ctx();
        strncpy(ctx->pending_ssid, ssid, sizeof(ctx->pending_ssid) - 1);
        strncpy(ctx->pending_password, password, sizeof(ctx->pending_password) - 1);
        ctx->pending_ssid[sizeof(ctx->pending_ssid) - 1] = '\0';
        ctx->pending_password[sizeof(ctx->pending_password) - 1] = '\0';
        strncpy(ctx->configured_ssid, ssid, sizeof(ctx->configured_ssid) - 1);
        strncpy(ctx->configured_password, password, sizeof(ctx->configured_password) - 1);
        ctx->configured_ssid[sizeof(ctx->configured_ssid) - 1] = '\0';
        ctx->configured_password[sizeof(ctx->configured_password) - 1] = '\0';
        ctx->sta_configured = true;
        ctx->user_sta_configured = true;
        ctx->last_reconnect_attempt_tick = 0;
        ctx->connect_pending = true;

        cJSON *response = cJSON_CreateObject();
        cJSON_AddBoolToObject(response, "success", true);
        cJSON_AddStringToObject(response, "message", "Attempting to connect...");

        char *response_str = cJSON_PrintUnformatted(response);
        httpd_resp_set_type(req, "application/json");
        httpd_resp_send(req, response_str, strlen(response_str));

        free(response_str);
        cJSON_Delete(response);
    } else if (ws_url_json != NULL || http_ip_json != NULL || http_port_json != NULL) {
        cJSON *response = cJSON_CreateObject();
        cJSON_AddBoolToObject(response, "success", true);

        char message[256] = {0};
        int msg_len = 0;
        bool has_config = false;

        if (ws_url_json != NULL) {
            strncpy(message + msg_len, "WebSocket URL set in RAM (not flash). ", sizeof(message) - msg_len - 1);
            msg_len = strlen(message);
            has_config = true;
        }
        if (http_ip_json != NULL || http_port_json != NULL) {
            strncpy(message + msg_len, "HTTP configuration saved. ", sizeof(message) - msg_len - 1);
            msg_len = strlen(message);
            has_config = true;
        }

        if (has_config) {
            strncpy(message + msg_len, "Configuration will be applied on next connection.", sizeof(message) - msg_len - 1);
            cJSON_AddStringToObject(response, "message", message);
        } else {
            cJSON_AddStringToObject(response, "message", "Configuration saved.");
        }

        char *response_str = cJSON_PrintUnformatted(response);
        httpd_resp_set_type(req, "application/json");
        httpd_resp_send(req, response_str, strlen(response_str));

        free(response_str);
        cJSON_Delete(response);
    }

    cJSON_Delete(root);
    return ESP_OK;
}

esp_err_t wifi_status_handler(httpd_req_t *req)
{
    wifi_manager_ctx_t *ctx = wifi_manager_ctx();
    const char *current_ws_url = get_ws_url();
    const char *current_http_ip = get_http_ip();
    uint16_t current_http_port = get_http_port();
    wifi_ap_record_t ap_info = {0};
    const bool sta_ap_ok = (esp_wifi_sta_get_ap_info(&ap_info) == ESP_OK);

    cJSON *root = cJSON_CreateObject();
    cJSON_AddBoolToObject(root, "ap_mode", ctx->ap_mode_active);
    cJSON_AddStringToObject(root, "ap_ssid", AP_SSID);
    cJSON_AddStringToObject(root, "ap_ip", ctx->ap_ip);
    cJSON_AddBoolToObject(root, "sta_connected", is_wifi_connected());
    cJSON_AddStringToObject(root, "sta_ssid", sta_ap_ok ? (const char *)ap_info.ssid : "");
    cJSON_AddStringToObject(root, "configured_ssid", ctx->configured_ssid);
    cJSON_AddStringToObject(root, "config_url", "http://meshgateway.local");
    cJSON_AddStringToObject(root, "ws_url", current_ws_url);
    cJSON_AddStringToObject(root, "http_ip", current_http_ip);
    cJSON_AddNumberToObject(root, "http_port", current_http_port);

    char *json_str = cJSON_PrintUnformatted(root);
    httpd_resp_set_type(req, "application/json");
    httpd_resp_send(req, json_str, strlen(json_str));

    free(json_str);
    cJSON_Delete(root);
    return ESP_OK;
}

esp_err_t wifi_scan_handler(httpd_req_t *req)
{
    wifi_manager_ctx_t *ctx = wifi_manager_ctx();
    if (ctx->mutex == NULL) {
        httpd_resp_set_type(req, "application/json");
        httpd_resp_sendstr(req, "{\"success\":false,\"message\":\"wifi not ready\"}");
        return ESP_FAIL;
    }

    if (xSemaphoreTake(ctx->mutex, pdMS_TO_TICKS(5000)) != pdTRUE) {
        httpd_resp_set_type(req, "application/json");
        httpd_resp_sendstr(req, "{\"success\":false,\"message\":\"wifi busy\"}");
        return ESP_FAIL;
    }

    wifi_scan_config_t scan_cfg = {
        .ssid = NULL,
        .bssid = NULL,
        .channel = 0,
        .show_hidden = false,
    };
    esp_err_t err = esp_wifi_scan_start(&scan_cfg, true);
    if (err != ESP_OK) {
        xSemaphoreGive(ctx->mutex);
        httpd_resp_set_type(req, "application/json");
        httpd_resp_sendstr(req, "{\"success\":false,\"message\":\"scan start failed\"}");
        return err;
    }

    uint16_t ap_num = 0;
    err = esp_wifi_scan_get_ap_num(&ap_num);
    if (err != ESP_OK) {
        xSemaphoreGive(ctx->mutex);
        httpd_resp_set_type(req, "application/json");
        httpd_resp_sendstr(req, "{\"success\":false,\"message\":\"scan count failed\"}");
        return err;
    }

    if (ap_num == 0) {
        xSemaphoreGive(ctx->mutex);
        cJSON *empty = cJSON_CreateObject();
        cJSON_AddBoolToObject(empty, "success", true);
        cJSON_AddArrayToObject(empty, "networks");
        char *json_str = cJSON_PrintUnformatted(empty);
        cJSON_Delete(empty);
        httpd_resp_set_type(req, "application/json");
        httpd_resp_send(req, json_str, strlen(json_str));
        free(json_str);
        return ESP_OK;
    }

    wifi_ap_record_t *records = (wifi_ap_record_t *)calloc(ap_num, sizeof(wifi_ap_record_t));
    if (!records) {
        xSemaphoreGive(ctx->mutex);
        httpd_resp_set_type(req, "application/json");
        httpd_resp_sendstr(req, "{\"success\":false,\"message\":\"no memory\"}");
        return ESP_ERR_NO_MEM;
    }

    uint16_t ap_num_copy = ap_num;
    err = esp_wifi_scan_get_ap_records(&ap_num_copy, records);
    xSemaphoreGive(ctx->mutex);
    if (err != ESP_OK) {
        free(records);
        httpd_resp_set_type(req, "application/json");
        httpd_resp_sendstr(req, "{\"success\":false,\"message\":\"scan read failed\"}");
        return err;
    }

    cJSON *root = cJSON_CreateObject();
    cJSON_AddBoolToObject(root, "success", true);
    cJSON *arr = cJSON_AddArrayToObject(root, "networks");
    for (uint16_t i = 0; i < ap_num_copy; i++) {
        if (records[i].ssid[0] == '\0') {
            continue;
        }
        cJSON *item = cJSON_CreateObject();
        cJSON_AddStringToObject(item, "ssid", (const char *)records[i].ssid);
        cJSON_AddNumberToObject(item, "rssi", records[i].rssi);
        cJSON_AddNumberToObject(item, "auth", records[i].authmode);
        cJSON_AddItemToArray(arr, item);
    }

    char *json_str = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    free(records);

    httpd_resp_set_type(req, "application/json");
    httpd_resp_send(req, json_str, strlen(json_str));
    free(json_str);
    return ESP_OK;
}

esp_err_t redirect_handler(httpd_req_t *req)
{
    return send_spiffs_file(req, "/spiffs/redirect.html", "text/html");
}

esp_err_t common_get_handler(httpd_req_t *req, httpd_err_code_t error)
{
    (void)error;
    ESP_LOGI(WIFI_TAG, "Handling URI: %s", req->uri);
    return captive_portal_handler(req);
}

esp_err_t captive_portal_handler(httpd_req_t *req)
{
    wifi_manager_ctx_t *ctx = wifi_manager_ctx();
    char loc[64];
    snprintf(loc, sizeof(loc), "http://%s/", (ctx && ctx->ap_ip[0] != '\0') ? ctx->ap_ip : "192.168.4.1");
    httpd_resp_set_status(req, "302 Found");
    httpd_resp_set_hdr(req, "Location", loc);
    httpd_resp_set_hdr(req, "Connection", "close");
    return httpd_resp_send(req, NULL, 0);
}

/* ---------------- Local SoftAP WebSocket Server (ws://192.168.4.1/ws) ---------------- */
#define LOCAL_WS_MAX_INFLIGHT 8
#define LOCAL_WS_MAX_RX_BYTES 4096

static wifi_local_ws_state_cb_t s_local_ws_state_cb = NULL;
static wifi_local_ws_rx_cb_t s_local_ws_rx_cb = NULL;
static SemaphoreHandle_t s_local_ws_mutex = NULL;
static int s_local_ws_fd = -1;
static int s_local_ws_inflight = 0;

static void local_ws_ensure_mutex(void)
{
    if (s_local_ws_mutex == NULL) {
        s_local_ws_mutex = xSemaphoreCreateMutex();
    }
}

void wifi_manager_register_local_ws_callbacks(wifi_local_ws_state_cb_t state_cb,
                                              wifi_local_ws_rx_cb_t rx_cb)
{
    local_ws_ensure_mutex();
    s_local_ws_state_cb = state_cb;
    s_local_ws_rx_cb = rx_cb;
}

bool wifi_manager_local_ws_is_connected(void)
{
    wifi_manager_ctx_t *ctx = wifi_manager_ctx();
    return (ctx != NULL && ctx->server != NULL && s_local_ws_fd >= 0);
}

static void local_ws_mark_disconnected(int fd_match)
{
    bool notify = false;
    local_ws_ensure_mutex();
    if (s_local_ws_mutex != NULL &&
        xSemaphoreTake(s_local_ws_mutex, pdMS_TO_TICKS(200)) == pdTRUE) {
        if (s_local_ws_fd >= 0 && (fd_match < 0 || s_local_ws_fd == fd_match)) {
            s_local_ws_fd = -1;
            notify = true;
        }
        xSemaphoreGive(s_local_ws_mutex);
    } else if (s_local_ws_fd >= 0 && (fd_match < 0 || s_local_ws_fd == fd_match)) {
        s_local_ws_fd = -1;
        notify = true;
    }

    wifi_manager_ctx_t *ctx = wifi_manager_ctx();
    if (notify && ctx && ctx->ws_state) {
        ctx->ws_state->local_ap_connected = false;
    }
    if (notify && s_local_ws_state_cb != NULL) {
        s_local_ws_state_cb(false);
    }
}

#if CONFIG_HTTPD_WS_SUPPORT
typedef struct {
    httpd_handle_t hd;
    int fd;
    httpd_ws_type_t type;
    size_t len;
    uint8_t payload[];
} local_ws_async_pkt_t;

static void local_ws_async_send_worker(void *arg)
{
    local_ws_async_pkt_t *pkt = (local_ws_async_pkt_t *)arg;
    if (pkt == NULL) {
        return;
    }

    bool should_send = false;
    if (s_local_ws_mutex != NULL &&
        xSemaphoreTake(s_local_ws_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        should_send = (s_local_ws_fd == pkt->fd);
        xSemaphoreGive(s_local_ws_mutex);
    }

    esp_err_t err = ESP_OK;
    if (should_send && pkt->hd != NULL) {
        httpd_ws_frame_t frame;
        memset(&frame, 0, sizeof(frame));
        frame.final = true;
        frame.fragmented = false;
        frame.type = pkt->type;
        frame.payload = pkt->payload;
        frame.len = pkt->len;
        err = httpd_ws_send_frame_async(pkt->hd, pkt->fd, &frame);
    }

    if (s_local_ws_mutex != NULL &&
        xSemaphoreTake(s_local_ws_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        if (s_local_ws_inflight > 0) {
            s_local_ws_inflight--;
        }
        xSemaphoreGive(s_local_ws_mutex);
    }

    if (err != ESP_OK) {
        ESP_LOGW(WIFI_TAG, "Local AP WS send failed (fd=%d, err=%s) -> closing",
                 pkt->fd, esp_err_to_name(err));
        local_ws_mark_disconnected(pkt->fd);
    }
    free(pkt);
}

static int local_ws_enqueue_send(const uint8_t *data, size_t len, httpd_ws_type_t type)
{
    wifi_manager_ctx_t *ctx = wifi_manager_ctx();
    if (data == NULL || len == 0 || ctx == NULL || ctx->server == NULL) {
        return -1;
    }
    local_ws_ensure_mutex();
    if (s_local_ws_mutex == NULL ||
        xSemaphoreTake(s_local_ws_mutex, pdMS_TO_TICKS(100)) != pdTRUE) {
        return -1;
    }
    int fd = s_local_ws_fd;
    if (fd < 0 || s_local_ws_inflight >= LOCAL_WS_MAX_INFLIGHT) {
        xSemaphoreGive(s_local_ws_mutex);
        return -1;
    }
    s_local_ws_inflight++;
    xSemaphoreGive(s_local_ws_mutex);

    local_ws_async_pkt_t *pkt = (local_ws_async_pkt_t *)malloc(sizeof(local_ws_async_pkt_t) + len);
    if (pkt == NULL) {
        if (xSemaphoreTake(s_local_ws_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
            if (s_local_ws_inflight > 0) s_local_ws_inflight--;
            xSemaphoreGive(s_local_ws_mutex);
        }
        return -1;
    }
    pkt->hd = ctx->server;
    pkt->fd = fd;
    pkt->type = type;
    pkt->len = len;
    memcpy(pkt->payload, data, len);

    esp_err_t qerr = httpd_queue_work(ctx->server, local_ws_async_send_worker, pkt);
    if (qerr != ESP_OK) {
        free(pkt);
        if (xSemaphoreTake(s_local_ws_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
            if (s_local_ws_inflight > 0) s_local_ws_inflight--;
            xSemaphoreGive(s_local_ws_mutex);
        }
        return -1;
    }
    return (int)len;
}

static void local_ws_close_fn(httpd_handle_t hd, int sockfd)
{
    (void)hd;
    if (sockfd == s_local_ws_fd) {
        ESP_LOGI(WIFI_TAG, "Local AP WS client disconnected (fd=%d)", sockfd);
        local_ws_mark_disconnected(sockfd);
    }
    close(sockfd);
}

static esp_err_t local_ws_handler(httpd_req_t *req)
{
    int fd = httpd_req_to_sockfd(req);
    if (req->method == HTTP_GET) {
        local_ws_ensure_mutex();
        int prev_fd = -1;
        if (s_local_ws_mutex != NULL &&
            xSemaphoreTake(s_local_ws_mutex, pdMS_TO_TICKS(200)) == pdTRUE) {
            prev_fd = s_local_ws_fd;
            s_local_ws_fd = fd;
            xSemaphoreGive(s_local_ws_mutex);
        } else {
            prev_fd = s_local_ws_fd;
            s_local_ws_fd = fd;
        }
        if (prev_fd >= 0 && prev_fd != fd) {
            ESP_LOGW(WIFI_TAG, "Replacing previous Local AP WS client (fd=%d -> %d)", prev_fd, fd);
            httpd_sess_trigger_close(req->handle, prev_fd);
        }
        wifi_manager_ctx_t *ctx = wifi_manager_ctx();
        if (ctx && ctx->ws_state) {
            ctx->ws_state->local_ap_connected = true;
        }
        /* Stop any ongoing STA scan/reconnect attempts while Local AP WS is active */
        if (!is_wifi_connected()) {
            (void)esp_wifi_disconnect();
        }
        ESP_LOGI(WIFI_TAG, "Local AP WS client connected (fd=%d)", fd);
        if (s_local_ws_state_cb != NULL) {
            s_local_ws_state_cb(true);
        }
        return ESP_OK;
    }

    httpd_ws_frame_t ws_pkt;
    memset(&ws_pkt, 0, sizeof(ws_pkt));
    esp_err_t ret = httpd_ws_recv_frame(req, &ws_pkt, 0);
    if (ret != ESP_OK) {
        ESP_LOGW(WIFI_TAG, "Local AP WS recv header failed: %s", esp_err_to_name(ret));
        local_ws_mark_disconnected(fd);
        return ret;
    }

    if (ws_pkt.type == HTTPD_WS_TYPE_CLOSE) {
        ESP_LOGI(WIFI_TAG, "Local AP WS received CLOSE (fd=%d)", fd);
        local_ws_mark_disconnected(fd);
        return ESP_OK;
    }

    if (ws_pkt.type == HTTPD_WS_TYPE_PING) {
        httpd_ws_frame_t pong = {
            .final = true,
            .fragmented = false,
            .type = HTTPD_WS_TYPE_PONG,
            .payload = NULL,
            .len = 0,
        };
        if (ws_pkt.len > 0 && ws_pkt.len <= 125) {
            uint8_t pbuf[128];
            ws_pkt.payload = pbuf;
            if (httpd_ws_recv_frame(req, &ws_pkt, ws_pkt.len) == ESP_OK) {
                pong.payload = pbuf;
                pong.len = ws_pkt.len;
            }
        }
        (void)httpd_ws_send_frame(req, &pong);
        return ESP_OK;
    }

    if (ws_pkt.len == 0) {
        return ESP_OK;
    }
    if (ws_pkt.len > LOCAL_WS_MAX_RX_BYTES) {
        ESP_LOGW(WIFI_TAG, "Local AP WS frame too large (%u bytes), closing", (unsigned)ws_pkt.len);
        local_ws_mark_disconnected(fd);
        return ESP_ERR_NO_MEM;
    }

    uint8_t *buf = (uint8_t *)malloc(ws_pkt.len + 1);
    if (buf == NULL) {
        return ESP_ERR_NO_MEM;
    }
    ws_pkt.payload = buf;
    ret = httpd_ws_recv_frame(req, &ws_pkt, ws_pkt.len);
    if (ret != ESP_OK) {
        free(buf);
        local_ws_mark_disconnected(fd);
        return ret;
    }
    buf[ws_pkt.len] = '\0';

    if (ws_pkt.type == HTTPD_WS_TYPE_TEXT && s_local_ws_rx_cb != NULL) {
        s_local_ws_rx_cb((const char *)buf, ws_pkt.len);
    }
    free(buf);
    return ESP_OK;
}
#endif

int wifi_manager_local_ws_send_text(const char *text, size_t len)
{
#if CONFIG_HTTPD_WS_SUPPORT
    return local_ws_enqueue_send((const uint8_t *)text, len, HTTPD_WS_TYPE_TEXT);
#else
    (void)text; (void)len;
    return -1;
#endif
}

int wifi_manager_local_ws_send_bin(const uint8_t *data, size_t len)
{
#if CONFIG_HTTPD_WS_SUPPORT
    return local_ws_enqueue_send(data, len, HTTPD_WS_TYPE_BINARY);
#else
    (void)data; (void)len;
    return -1;
#endif
}

esp_err_t start_webserver(void)
{
    wifi_manager_ctx_t *ctx = wifi_manager_ctx();
    if (ctx->server != NULL) {
        ESP_LOGW(WIFI_TAG, "Web server already running");
        return ESP_OK;
    }
    local_ws_ensure_mutex();
    httpd_config_t config = HTTPD_DEFAULT_CONFIG();
    /* Captive OS luôn gọi HTTP :80; không ràng buộc theo NVS http_port (dùng cho status UI). */
    config.server_port = 80;
    config.stack_size = 6144;
    config.lru_purge_enable = true;
    config.max_uri_handlers = 24;
#if CONFIG_HTTPD_WS_SUPPORT
    config.close_fn = local_ws_close_fn;
#endif

    if (httpd_start(&ctx->server, &config) != ESP_OK) {
        ESP_LOGE(WIFI_TAG, "Error starting web server");
        return ESP_FAIL;
    }

#if CONFIG_HTTPD_WS_SUPPORT
    httpd_uri_t ws_uri = {.uri = "/ws",
                          .method = HTTP_GET,
                          .handler = local_ws_handler,
                          .user_ctx = NULL,
                          .is_websocket = true,
                          .handle_ws_control_frames = true};
    httpd_register_uri_handler(ctx->server, &ws_uri);
    ESP_LOGI(WIFI_TAG, "Local AP WebSocket endpoint registered at ws://%s/ws", ctx->ap_ip);
#endif

    httpd_uri_t root_uri = {.uri = "/",
                            .method = HTTP_GET,
                            .handler = root_handler,
                            .user_ctx = NULL};
    httpd_register_uri_handler(ctx->server, &root_uri);

    httpd_uri_t config_page_uri = {.uri = "/config",
                                   .method = HTTP_GET,
                                   .handler = root_handler,
                                   .user_ctx = NULL};
    httpd_register_uri_handler(ctx->server, &config_page_uri);

    httpd_uri_t setup_page_uri = {.uri = "/setup",
                                  .method = HTTP_GET,
                                  .handler = root_handler,
                                  .user_ctx = NULL};
    httpd_register_uri_handler(ctx->server, &setup_page_uri);

    httpd_uri_t config_uri = {.uri = "/configure",
                              .method = HTTP_POST,
                              .handler = wifi_config_handler,
                              .user_ctx = NULL};
    httpd_register_uri_handler(ctx->server, &config_uri);

    httpd_uri_t status_uri = {.uri = "/status",
                              .method = HTTP_GET,
                              .handler = wifi_status_handler,
                              .user_ctx = NULL};
    httpd_register_uri_handler(ctx->server, &status_uri);

    httpd_uri_t scan_uri = {.uri = "/scan",
                            .method = HTTP_GET,
                            .handler = wifi_scan_handler,
                            .user_ctx = NULL};
    httpd_register_uri_handler(ctx->server, &scan_uri);

    static const char *const k_captive_probe_get[] = {
        "/generate_204",
        "/gen_204",
        "/connecttest.txt",
        "/ncsi.txt",
        "/success.txt",
        "/canonical.html",
    };
    for (size_t i = 0; i < sizeof(k_captive_probe_get) / sizeof(k_captive_probe_get[0]); i++) {
        httpd_uri_t probe = {.uri = k_captive_probe_get[i],
                             .method = HTTP_GET,
                             .handler = captive_portal_handler,
                             .user_ctx = NULL};
        httpd_register_uri_handler(ctx->server, &probe);
    }

    httpd_uri_t hotspot_detect = {.uri = "/hotspot-detect.html",
                                  .method = HTTP_GET,
                                  .handler = captive_portal_handler,
                                  .user_ctx = NULL};
    httpd_register_uri_handler(ctx->server, &hotspot_detect);

    httpd_register_err_handler(ctx->server, HTTPD_404_NOT_FOUND, common_get_handler);

    ESP_LOGI(WIFI_TAG, "Web server started on port %d", config.server_port);
    return ESP_OK;
}

esp_err_t stop_webserver(void)
{
    wifi_manager_ctx_t *ctx = wifi_manager_ctx();
    local_ws_mark_disconnected(-1);
    if (ctx->server) {
        httpd_stop(ctx->server);
        ctx->server = NULL;
        ESP_LOGI(WIFI_TAG, "Web server stopped");
    }
    if (ctx->dns_server_task_handle) {
        /* Stop DNS task gracefully so UDP :53 can be rebound next time. */
        ctx->dns_stop = true;
        if (ctx->dns_sock >= 0) {
            close(ctx->dns_sock);
            ctx->dns_sock = -1;
        }
        vTaskDelay(pdMS_TO_TICKS(50));
        if (ctx->dns_server_task_handle) {
            vTaskDelete(ctx->dns_server_task_handle);
            ctx->dns_server_task_handle = NULL;
        }
        ESP_LOGI(WIFI_TAG, "DNS server task stopped");
    }
    return ESP_OK;
}
