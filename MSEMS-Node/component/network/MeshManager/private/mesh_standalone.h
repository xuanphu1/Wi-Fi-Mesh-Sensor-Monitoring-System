#ifndef MESH_STANDALONE_H
#define MESH_STANDALONE_H

#include "DataManager.h"
#include "MeshManager.h"
#include "esp_err.h"
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

esp_err_t mesh_standalone_start(DataManager_t *data,
                                const mesh_standalone_io_t *io);
esp_err_t mesh_standalone_stop(void);
bool mesh_standalone_is_running(void);
bool mesh_standalone_is_link_online(void);
void mesh_standalone_notify_link_state(bool online);
void mesh_standalone_handle_rx(const char *json_str, size_t len);
void mesh_standalone_notify_freq_status(void);
void mesh_standalone_get_gw_id(char *out, size_t out_sz);

#ifdef __cplusplus
}
#endif

#endif /* MESH_STANDALONE_H */
