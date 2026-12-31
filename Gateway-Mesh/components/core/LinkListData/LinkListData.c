#include "LinkListData.h"

#include "cJSON.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include <stdio.h>
#include <string.h>

typedef struct link_node {
    link_list_node_snapshot_t data;
    struct link_node *next;
} link_node_t;

static link_node_t s_nodes[LINK_LIST_NODE_MAX];
static link_node_t *s_head = NULL;
static size_t s_count = 0;
static char s_selected_id[LINK_LIST_NODE_ID_MAX] = {0};
static uint32_t s_version = 0;
static SemaphoreHandle_t s_mutex = NULL;

static void ensure_init(void) {
    if (s_mutex == NULL) {
        s_mutex = xSemaphoreCreateMutex();
    }
}

void link_list_data_init(void) {
    ensure_init();
}

static const char *sensor_type_name(int type) {
    switch (type) {
    case 0:
        return "BME280";
    case 1:
        return "MH-Z14A";
    case 2:
        return "PMS7003";
    case 3:
        return "DHT22";
    case 4:
        return "AHT10";
    case 5:
        return "DHT11";
    case 6:
        return "HTU21D";
    case 7:
        return "MPU9250";
    default:
        return NULL;
    }
}

static void fill_sensor_name(int type, char *buf, size_t buf_size) {
    const char *name = sensor_type_name(type);
    if (name != NULL) {
        snprintf(buf, buf_size, "%s", name);
    } else {
        snprintf(buf, buf_size, "TYPE%d", type);
    }
}

static const char *json_get_id(cJSON *root) {
    static const char *keys[] = {"M", "mac", "MAC", "m", "id", "i"};
    for (size_t i = 0; i < sizeof(keys) / sizeof(keys[0]); i++) {
        cJSON *item = cJSON_GetObjectItem(root, keys[i]);
        if (cJSON_IsString(item) && item->valuestring && item->valuestring[0]) {
            return item->valuestring;
        }
    }
    return NULL;
}

static link_node_t *find_node_locked(const char *id) {
    for (link_node_t *node = s_head; node != NULL; node = node->next) {
        if (strncmp(node->data.id, id, sizeof(node->data.id)) == 0) {
            return node;
        }
    }
    return NULL;
}

static link_node_t *alloc_node_locked(void) {
    if (s_count >= LINK_LIST_NODE_MAX) {
        return NULL;
    }

    link_node_t *node = &s_nodes[s_count++];
    memset(node, 0, sizeof(*node));
    node->next = s_head;
    s_head = node;
    return node;
}

static void parse_ports(cJSON *root, link_list_node_snapshot_t *out) {
    cJSON *ports = cJSON_GetObjectItem(root, "p");
    if (!cJSON_IsArray(ports)) {
        return;
    }

    uint8_t count = 0;
    cJSON *entry = NULL;
    cJSON_ArrayForEach(entry, ports) {
        if (count >= LINK_LIST_NODE_PORT_MAX || !cJSON_IsArray(entry)) {
            continue;
        }

        cJSON *j_port = cJSON_GetArrayItem(entry, 0);
        cJSON *j_type = cJSON_GetArrayItem(entry, 1);
        if (!cJSON_IsNumber(j_port) || !cJSON_IsNumber(j_type)) {
            continue;
        }

        out->ports[count].port = j_port->valueint;
        out->ports[count].type = j_type->valueint;
        fill_sensor_name(out->ports[count].type, out->ports[count].name,
                         sizeof(out->ports[count].name));
        count++;
    }

    cJSON *j_n = cJSON_GetObjectItem(root, "n");
    if (cJSON_IsNumber(j_n) && j_n->valueint >= 0) {
        out->sensor_count = (uint8_t)j_n->valueint;
    } else {
        out->sensor_count = count;
    }
}

static void ingest_line(const char *line) {
    if (line == NULL || line[0] != '{') {
        return;
    }

    cJSON *root = cJSON_Parse(line);
    if (root == NULL) {
        return;
    }

    const char *id = json_get_id(root);
    if (id == NULL) {
        cJSON_Delete(root);
        return;
    }

    link_list_node_snapshot_t next = {0};
    snprintf(next.id, sizeof(next.id), "%s", id);
    parse_ports(root, &next);
    cJSON_Delete(root);

    ensure_init();
    if (s_mutex == NULL ||
        xSemaphoreTake(s_mutex, pdMS_TO_TICKS(20)) != pdTRUE) {
        return;
    }

    link_node_t *node = find_node_locked(next.id);
    bool is_new_node = false;
    if (node == NULL) {
        node = alloc_node_locked();
        is_new_node = node != NULL;
    }
    if (node != NULL) {
        node->data = next;
        if (s_selected_id[0] == '\0') {
            snprintf(s_selected_id, sizeof(s_selected_id), "%s", next.id);
        }
        if (is_new_node) {
            s_version++;
        }
    }

    xSemaphoreGive(s_mutex);
}

void link_list_data_ingest_msbin_v2(const uint8_t *frame, size_t len) {
    if (frame == NULL || len < 30U || frame[0] != 0xAAU || frame[1] != 0x55U) {
        return;
    }
    uint16_t payload_len = (uint16_t)frame[2] | ((uint16_t)frame[3] << 8);
    if ((size_t)payload_len + 6U != len || payload_len < 24U) {
        return;
    }
    const uint8_t *p = frame + 4;
    if (p[0] != 2U) {
        return;
    }

    link_list_node_snapshot_t next = {0};
    snprintf(next.id, sizeof(next.id), "%02X:%02X:%02X:%02X:%02X:%02X",
             p[4], p[5], p[6], p[7], p[8], p[9]);

    uint8_t err_count = p[13];
    uint8_t port_count = p[22];
    size_t off = 24U + (size_t)err_count * 2U;
    uint8_t stored = 0;

    for (uint8_t i = 0; i < port_count && off + 3U <= (size_t)payload_len; i++) {
        uint8_t port_id = p[off];
        uint8_t sensor_type = p[off + 1U];
        uint8_t field_count = p[off + 2U];
        off += 3U;
        size_t vals_bytes = (size_t)field_count * 4U;
        if (off + vals_bytes > (size_t)payload_len) {
            break;
        }
        off += vals_bytes;

        if (stored < LINK_LIST_NODE_PORT_MAX) {
            next.ports[stored].port = (int)port_id;
            next.ports[stored].type = (int)sensor_type;
            fill_sensor_name((int)sensor_type, next.ports[stored].name,
                             sizeof(next.ports[stored].name));
            stored++;
        }
    }
    next.sensor_count = stored;

    ensure_init();
    if (s_mutex == NULL ||
        xSemaphoreTake(s_mutex, pdMS_TO_TICKS(20)) != pdTRUE) {
        return;
    }

    link_node_t *node = find_node_locked(next.id);
    bool is_new_node = false;
    if (node == NULL) {
        node = alloc_node_locked();
        is_new_node = node != NULL;
    }
    if (node != NULL) {
        node->data = next;
        if (s_selected_id[0] == '\0') {
            snprintf(s_selected_id, sizeof(s_selected_id), "%s", next.id);
        }
        if (is_new_node) {
            s_version++;
        }
    }
    xSemaphoreGive(s_mutex);
}

void link_list_data_ingest_msbin_v4(const uint8_t *frame, size_t len) {
    if (frame == NULL || len < 38U || frame[0] != 0xAAU || frame[1] != 0x55U) {
        return;
    }
    uint16_t payload_len = (uint16_t)frame[2] | ((uint16_t)frame[3] << 8);
    if ((size_t)payload_len + 6U != len || payload_len < 32U) {
        return;
    }
    const uint8_t *p = frame + 4;
    if (p[0] != 4U || (p[1] & 0x01U) != 0U) {
        return; /* Ignore non-v4 or synthetic stress-test frames */
    }

    uint8_t port_id = p[3];
    uint8_t sensor_type = p[10];
    if (port_id == 0U || port_id > LINK_LIST_NODE_PORT_MAX) {
        return;
    }

    char node_id[LINK_LIST_NODE_ID_MAX];
    snprintf(node_id, sizeof(node_id), "%02X:%02X:%02X:%02X:%02X:%02X",
             p[4], p[5], p[6], p[7], p[8], p[9]);

    ensure_init();
    if (s_mutex == NULL ||
        xSemaphoreTake(s_mutex, pdMS_TO_TICKS(20)) != pdTRUE) {
        return;
    }

    link_node_t *node = find_node_locked(node_id);
    bool is_new_node = false;
    if (node == NULL) {
        node = alloc_node_locked();
        is_new_node = (node != NULL);
        if (node != NULL) {
            snprintf(node->data.id, sizeof(node->data.id), "%s", node_id);
        }
    }
    if (node != NULL) {
        bool found_port = false;
        for (uint8_t i = 0; i < node->data.sensor_count && i < LINK_LIST_NODE_PORT_MAX; i++) {
            if (node->data.ports[i].port == (int)port_id) {
                node->data.ports[i].type = (int)sensor_type;
                fill_sensor_name((int)sensor_type, node->data.ports[i].name,
                                 sizeof(node->data.ports[i].name));
                found_port = true;
                break;
            }
        }
        if (!found_port && node->data.sensor_count < LINK_LIST_NODE_PORT_MAX) {
            uint8_t idx = node->data.sensor_count++;
            node->data.ports[idx].port = (int)port_id;
            node->data.ports[idx].type = (int)sensor_type;
            fill_sensor_name((int)sensor_type, node->data.ports[idx].name,
                             sizeof(node->data.ports[idx].name));
        }
        if (s_selected_id[0] == '\0') {
            snprintf(s_selected_id, sizeof(s_selected_id), "%s", node_id);
        }
        if (is_new_node) {
            s_version++;
        }
    }
    xSemaphoreGive(s_mutex);
}

void link_list_data_ingest_uart_chunk(const uint8_t *data, size_t len) {
    enum { LINE_BUF_SZ = 1024 };
    static char s_line[LINE_BUF_SZ];
    static size_t s_line_len = 0;

    if (data == NULL || len == 0) {
        return;
    }

    for (size_t i = 0; i < len; i++) {
        char c = (char)data[i];
        if (c == '\r') {
            continue;
        }
        if (c == '\n') {
            if (s_line_len > 0) {
                s_line[s_line_len] = '\0';
                ingest_line(s_line);
                s_line_len = 0;
            }
            continue;
        }
        if (s_line_len < LINE_BUF_SZ - 1U) {
            s_line[s_line_len++] = c;
        } else {
            s_line_len = 0;
        }
    }
}

uint32_t link_list_data_get_version(void) {
    ensure_init();
    uint32_t version = 0;
    if (s_mutex && xSemaphoreTake(s_mutex, pdMS_TO_TICKS(20)) == pdTRUE) {
        version = s_version;
        xSemaphoreGive(s_mutex);
    }
    return version;
}

size_t link_list_data_get_count(void) {
    ensure_init();
    size_t count = 0;
    if (s_mutex && xSemaphoreTake(s_mutex, pdMS_TO_TICKS(20)) == pdTRUE) {
        count = s_count;
        xSemaphoreGive(s_mutex);
    }
    return count;
}

bool link_list_data_build_dropdown_options(char *buf, size_t buf_size) {
    if (buf == NULL || buf_size == 0) {
        return false;
    }

    ensure_init();
    if (s_mutex == NULL ||
        xSemaphoreTake(s_mutex, pdMS_TO_TICKS(20)) != pdTRUE) {
        snprintf(buf, buf_size, "NONE");
        return false;
    }

    if (s_count == 0) {
        snprintf(buf, buf_size, "NONE");
        xSemaphoreGive(s_mutex);
        return false;
    }

    size_t used = 0;
    for (link_node_t *node = s_head; node != NULL; node = node->next) {
        int written = snprintf(buf + used, buf_size - used, "%s%s",
                               used == 0 ? "" : "\n", node->data.id);
        if (written < 0 || (size_t)written >= buf_size - used) {
            break;
        }
        used += (size_t)written;
    }

    xSemaphoreGive(s_mutex);
    return true;
}

bool link_list_data_select_node_by_index(uint16_t index) {
    ensure_init();
    if (s_mutex == NULL ||
        xSemaphoreTake(s_mutex, pdMS_TO_TICKS(20)) != pdTRUE) {
        return false;
    }

    uint16_t current = 0;
    bool ok = false;
    for (link_node_t *node = s_head; node != NULL; node = node->next) {
        if (current == index) {
            snprintf(s_selected_id, sizeof(s_selected_id), "%s", node->data.id);
            ok = true;
            break;
        }
        current++;
    }

    xSemaphoreGive(s_mutex);
    return ok;
}

bool link_list_data_get_selected_node(link_list_node_snapshot_t *out) {
    if (out == NULL) {
        return false;
    }

    ensure_init();
    if (s_mutex == NULL ||
        xSemaphoreTake(s_mutex, pdMS_TO_TICKS(20)) != pdTRUE) {
        return false;
    }

    link_node_t *node = NULL;
    if (s_selected_id[0] != '\0') {
        node = find_node_locked(s_selected_id);
    }
    if (node == NULL) {
        node = s_head;
    }

    if (node != NULL) {
        *out = node->data;
        xSemaphoreGive(s_mutex);
        return true;
    }

    xSemaphoreGive(s_mutex);
    return false;
}
