#include "ScreenManager.h"
#include "ssd1306.h"
#include "i2cdev.h"
#include "PinManager.h"
#include "FunctionManager.h"
#include "DataManager.h"
#include "MeshManager.h"
#include "SystemPerfomance.h"
#include "TimeManager.h"
#include "WifiManager.h"
#include "driver/i2c.h"
#include "esp_mesh_lite.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/semphr.h"
#include <arpa/inet.h>
#include <stdio.h>
#include <string.h>

/**
 * @file ScreenManager.c
 * @brief OLED drawing helpers and mutex-guarded public screen APIs.
 */

ssd1306_handle_t oled = NULL;
static SemaphoreHandle_t oled_mutex = NULL;
static volatile bool s_screen_suspended = false;
static volatile screen_lifecycle_state_t s_screen_state = SCREEN_STATE_UNINITIALIZED;
static volatile int s_active_screen_users = 0;
static uint8_t s_oled_fail_streak = 0;
#define OLED_RUNTIME_FAIL_LIMIT 3U

/* Serialize ONLY the actual SSD1306 I2C GRAM flush against i2cdev sensors (HTU21D, DS3231, IP5306).
 * Strict lock order: oled_mutex -> i2cdev port lock (never reversed), so zero deadlock is possible.
 * If OLED stops responding on I2C for 3 consecutive refreshes, auto-disable OLED tasks cleanly. */
static esp_err_t oled_refresh_gram_i2c_safe(ssd1306_handle_t dev) {
  if (dev == NULL || s_screen_state != SCREEN_STATE_READY) {
    return ESP_ERR_INVALID_STATE;
  }
  if (i2cdev_lock_port(PIN_I2C_PORT_NUM, 500) != ESP_OK) {
    return ESP_ERR_TIMEOUT;
  }
  esp_err_t ret = ssd1306_refresh_gram(dev);
  (void)i2cdev_unlock_port(PIN_I2C_PORT_NUM);
  if (ret == ESP_OK) {
    s_oled_fail_streak = 0;
  } else if (ret != ESP_ERR_TIMEOUT) {
    s_oled_fail_streak++;
    if (s_oled_fail_streak >= OLED_RUNTIME_FAIL_LIMIT) {
      s_screen_state = SCREEN_STATE_UNINITIALIZED;
      s_screen_suspended = true;
      ESP_LOGW(TAG_SCREEN_MANAGER,
               "OLED SSD1306 lost on I2C (%u consecutive failures) -> disabling all OLED tasks",
               (unsigned)s_oled_fail_streak);
    }
  }
  return ret;
}

screen_lifecycle_state_t ScreenManager_GetState(void) {
  return s_screen_state;
}

void ScreenManager_SetSuspended(bool suspended) {
  s_screen_suspended = suspended;
}

bool ScreenManager_IsSuspended(void) {
  return s_screen_suspended;
}

bool ScreenManager_Lock(TickType_t timeout_ticks) {
  if (s_screen_suspended || s_screen_state != SCREEN_STATE_READY || oled == NULL || oled_mutex == NULL) {
    return false;
  }
  if (xSemaphoreTake(oled_mutex, timeout_ticks) == pdTRUE) {
    s_active_screen_users++;
    return true;
  }
  return false;
}

void ScreenManager_Unlock(void) {
  if (oled_mutex != NULL) {
    if (s_active_screen_users > 0) {
      s_active_screen_users--;
    }
    xSemaphoreGive(oled_mutex);
  }
}

typedef struct {
  i2c_port_t bus;
  uint16_t dev_addr;
  uint8_t s_chDisplayBuffer[128][8];
} my_ssd1306_dev_t;

static void my_draw_small_char(ssd1306_handle_t dev, int chXpos, int chYpos,
                               uint8_t chChr) {
  if (chChr < 32 || chChr > 127)
    chChr = 32;
  for (int i = 0; i < 5; i++) {
    uint8_t col = font5x7[chChr - 32][i];
    for (int j = 0; j < 8; j++) {
      if (col & 1) {
        if (chXpos + i >= 0 && chXpos + i < 128 && chYpos + j >= 0 &&
            chYpos + j < 64) {
          ssd1306_fill_point(dev, chXpos + i, chYpos + j, 1);
        }
      }
      col >>= 1;
    }
  }
}
static void __attribute__((unused))
my_draw_small_string(ssd1306_handle_t dev, int chXpos, int chYpos,
                     const char *pchString) {
  while (*pchString != '\0') {
    my_draw_small_char(dev, chXpos, chYpos, *pchString);
    chXpos += 6;
    pchString++;
  }
}
static void __attribute__((unused))
my_draw_bitmap_horizontal(ssd1306_handle_t dev, int x, int y,
                          const uint8_t *bitmap, int w, int h) {
  if (!bitmap)
    return;
  int bytes_per_row = (w + 7) / 8;
  for (int j = 0; j < h; j++) {
    for (int i = 0; i < w; i++) {
      int byte_idx = j * bytes_per_row + (i / 8);
      uint8_t bit_mask = 1 << (7 - (i % 8));
      if (bitmap[byte_idx] & bit_mask) {
        if (x + i >= 0 && x + i < 128 && y + j >= 0 && y + j < 64) {
          ssd1306_fill_point(dev, x + i, y + j, 1);
        }
      }
    }
  }
}
static void __attribute__((unused))
invert_round_rect(ssd1306_handle_t dev, int x, int y, int w, int h) {
  my_ssd1306_dev_t *device = (my_ssd1306_dev_t *)dev;
  if (!device)
    return;
  for (int px = x; px < x + w; px++) {
    for (int py = y; py < y + h; py++) {
      if (px >= 0 && px < 128 && py >= 0 && py < 64) {
        // Bỏ qua 4 góc để bo tròn
        if ((px == x && py == y) || (px == x + 1 && py == y) ||
            (px == x && py == y + 1))
          continue;
        if ((px == x + w - 1 && py == y) || (px == x + w - 2 && py == y) ||
            (px == x + w - 1 && py == y + 1))
          continue;
        if ((px == x && py == y + h - 1) || (px == x + 1 && py == y + h - 1) ||
            (px == x && py == y + h - 2))
          continue;
        if ((px == x + w - 1 && py == y + h - 1) ||
            (px == x + w - 2 && py == y + h - 1) ||
            (px == x + w - 1 && py == y + h - 2))
          continue;
        // Tính toán vị trí bit trong buffer của thư viện espressif__ssd1306
        uint8_t chPos = 7 - py / 8;
        uint8_t chBx = py % 8;
        uint8_t chTemp = 1 << (7 - chBx);
        device->s_chDisplayBuffer[px][chPos] ^= chTemp;
      }
    }
  }
}

/**
 * @brief Draw one menu row: optional “>” prefix plus item title at 12 px font.
 */

static void initUIState(void);

system_err_t ScreenManager_Init(void) {
  if (oled != NULL && s_screen_state == SCREEN_STATE_READY) {
    return MRS_OK;
  }
  s_screen_state = SCREEN_STATE_INITIALIZING;
  s_screen_suspended = false;
  s_oled_fail_streak = 0;
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wdeprecated-declarations"
  (void)i2cdev_lock_port(PIN_I2C_PORT_NUM, 500);
  oled = ssd1306_create(PIN_I2C_PORT_NUM, SSD1306_I2C_ADDRESS);
  (void)i2cdev_unlock_port(PIN_I2C_PORT_NUM);
#pragma GCC diagnostic pop
  if (oled == NULL) {
    ESP_LOGW(TAG_SCREEN_MANAGER,
             "OLED SSD1306 not detected on I2C (0x%02X) -> OLED UI & tasks disabled",
             SSD1306_I2C_ADDRESS);
    s_screen_state = SCREEN_STATE_UNINITIALIZED;
    s_screen_suspended = true;
    return MRS_ERR_SSD1306_INIT_FAILED;
  }
  if (oled_mutex == NULL) {
    oled_mutex = xSemaphoreCreateMutex();
    if (oled_mutex == NULL) {
      ssd1306_delete(oled);
      oled = NULL;
      ESP_LOGE(TAG_SCREEN_MANAGER,
               "ScreenManager_Init: failed to create oled mutex");
      s_screen_state = SCREEN_STATE_UNINITIALIZED;
      return MRS_ERR_SCREENMANAGER_NOT_INIT;
    }
  }
  s_screen_state = SCREEN_STATE_READY;
  initUIState();
  vTaskDelay(2000 / portTICK_PERIOD_MS);
  return MRS_OK;
}

system_err_t ScreenManager_Deinit(void) {
  if (s_screen_state == SCREEN_STATE_UNINITIALIZED) {
    return MRS_OK;
  }
  s_screen_state = SCREEN_STATE_STOPPING;
  s_screen_suspended = true;
  vTaskDelay(pdMS_TO_TICKS(50));
  if (oled_mutex != NULL) {
    if (xSemaphoreTake(oled_mutex, pdMS_TO_TICKS(2000)) != pdTRUE) {
      ESP_LOGE(TAG_SCREEN_MANAGER, "ScreenManager_Deinit: timeout taking oled_mutex");
      s_screen_state = SCREEN_STATE_READY;
      s_screen_suspended = false;
      return MRS_ERR_CORE_TIMEOUT;
    }
  }
  if (oled != NULL) {
    ssd1306_delete(oled);
    oled = NULL;
  }
  if (oled_mutex != NULL) {
    SemaphoreHandle_t m = oled_mutex;
    oled_mutex = NULL;
    xSemaphoreGive(m);
    vSemaphoreDelete(m);
  }
  s_screen_state = SCREEN_STATE_UNINITIALIZED;
  return MRS_OK;
}

bool ScreenManager_IsReady(void) {
  return s_screen_state == SCREEN_STATE_READY && oled != NULL;
}

system_err_t ScreenManagerInit(ssd1306_handle_t *_oled) {
  if (_oled != NULL && *_oled != NULL) {
    oled = *_oled;
    if (oled_mutex == NULL) {
      oled_mutex = xSemaphoreCreateMutex();
      if (oled_mutex == NULL) {
        oled = NULL;
        s_screen_state = SCREEN_STATE_UNINITIALIZED;
        return MRS_ERR_SCREENMANAGER_NOT_INIT;
      }
    }
    s_screen_suspended = false;
    s_screen_state = SCREEN_STATE_READY;
    initUIState();
    vTaskDelay(2000 / portTICK_PERIOD_MS);
    return MRS_OK;
  }
  return ScreenManager_Init();
}

/**
 * @brief Splash: logo bitmap and static text on first boot.
 */
static void initUIState(void) {
  ssd1306_clear_screen(oled, 0x00);
  ssd1306_draw_bitmap(oled, 40, -18,
                      (uint8_t *)imageManager[OBJECT_DIFFERENT][0], 48, 71);
  ssd1306_draw_string(oled, 16, 52, (const uint8_t *)"Designed by MrKoi", 12,
                      1);
  ssd1306_draw_string(oled, 54, 37, (const uint8_t *)"MRS", 16, 1);
  oled_refresh_gram_i2c_safe(oled);
}

bool g_menu_is_animating = false;

static system_err_t Draw_Menu_Frame(menu_list_t *menu, int8_t *selected,
                                    objectInfoManager_t *objectInfo) {
  if (s_screen_state != SCREEN_STATE_READY || s_screen_suspended || oled == NULL) {
    return MRS_ERR_SCREENMANAGER_NOT_INIT;
  }
  if (menu == NULL || selected == NULL) {
    ESP_LOGW(TAG_SCREEN_MANAGER, "MenuRender: invalid params");
    return MRS_ERR_UI_INVALID_MENU;
  }
  if (objectInfo == NULL) {
    return MRS_ERR_CORE_INVALID_PARAM;
  }
  if (oled_mutex != NULL &&
      xSemaphoreTake(oled_mutex, portMAX_DELAY) != pdTRUE) {
    return MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
  }

  // Khởi tạo các biến tracking cho animation
  static float anim_selection = 0;
  static menu_list_t *last_menu = NULL;

  if (menu != last_menu) {
    anim_selection = *selected; // Reset animation khi đổi menu
    last_menu = menu;
  }
  ssd1306_clear_screen(oled, 0);
  // 1. VẼ PHẦN HEADER CỦA DỰ ÁN CŨ (Wifi, Battery, v.v...)
  uint32_t offset = 0;
  if (menu->image.image != NULL) {
    switch (menu->object) {
    case OBJECT_WIFI: {
      objectInfo->wifiInfo.wifiStatus =
          is_wifi_connected() ? CONNECTED : DISCONNECTED;
      ssd1306_draw_bitmap(
          oled, 55, 0,
          (uint8_t *)
              menu->image.image[menu->object][objectInfo->wifiInfo.wifiStatus],
          menu->image.width, menu->image.height);
      break;
    }
    case OBJECT_BATTERY: {
      uint8_t index = objectInfo->batteryInfo.batteryLevel;
      if (index >= 7)
        index = 0;
      ssd1306_draw_bitmap(oled, 55, 0,
                          (uint8_t *)menu->image.image[menu->object][index],
                          menu->image.width, menu->image.height);
      break;
    }
    case OBJECT_WIFI_MESH: {
      ssd1306_draw_bitmap(oled, 48, 0, (uint8_t *)menu->image.image[0][2],
                          menu->image.width, menu->image.height);
      break;
    }
    default:
      break;
    }
    offset += menu->image.height;
  }

  if (menu->text.text != NULL) {
    bool extraText = false;
    switch (menu->object) {
    case OBJECT_WIFI: {
      unsigned int textLength = strlen(
          menu->text.text[menu->object][objectInfo->wifiInfo.wifiStatus]);
      ssd1306_draw_string(
          oled, 0, offset,
          (uint8_t *)
              menu->text.text[menu->object][objectInfo->wifiInfo.wifiStatus],
          menu->text.size, 1);
      if (objectInfo->wifiInfo.wifiStatus == CONNECTED &&
          objectInfo->wifiInfo.wifiName != NULL) {
        char wifi_info_text[64];
        snprintf(wifi_info_text, sizeof(wifi_info_text), "%s%s",
                 objectInfo->wifiInfo.wifiName,
                 menu->text.text[menu->object][2]);
        ssd1306_draw_string(oled, textLength * (menu->text.size / 2), offset,
                            (uint8_t *)wifi_info_text, menu->text.size, 1);
        textLength += strlen(wifi_info_text);
      }
      if (textLength > MAX_TEXT_LENGTH)
        extraText = true;
    } break;
    case OBJECT_BATTERY: {
      const char *battery_text =
          objectInfo->batteryInfo.batteryName
              ? objectInfo->batteryInfo.batteryName
              : menu->text.text[menu->object]
                               [objectInfo->batteryInfo.batteryLevel < 7
                                    ? objectInfo->batteryInfo.batteryLevel
                                    : 0];
      if (battery_text != NULL) {
        ssd1306_draw_string(oled, 0, offset, (uint8_t *)battery_text,
                            menu->text.size, 1);
        if (strlen(battery_text) > MAX_TEXT_LENGTH)
          extraText = true;
      }
      break;
    }
    case OBJECT_WIFI_MESH: {
      char mesh_information_text[64];
      const char *base = menu->text.text[2][0];
      snprintf(mesh_information_text, sizeof(mesh_information_text), "%s",
               base);
      ssd1306_draw_string(oled, 0, offset, (uint8_t *)mesh_information_text,
                          menu->text.size, 1);
      break;
    }
    default:
      break;
    }
    offset += extraText ? (menu->text.size * 2) : menu->text.size;
  }
  // 2. TÍNH TOÁN ANIMATION
  float diff = *selected - anim_selection;
  if (diff > menu->count / 2.0f)
    diff -= menu->count;
  if (diff < -menu->count / 2.0f)
    diff += menu->count;
  if (diff > -0.02f && diff < 0.02f) {
    anim_selection = *selected;
    g_menu_is_animating = false; // Đã đến đích
  } else {
    anim_selection += diff * 0.2f; // Hệ số cuộn animation
    g_menu_is_animating = true;    // Đang chạy animation
  }
  if (anim_selection < 0)
    anim_selection += menu->count;
  if (anim_selection >= menu->count)
    anim_selection -= menu->count;
  // 3. VẼ MENU DẠNG VÒNG CUNG
  int available_h = 64 - offset;
  int center_base_y = offset + available_h / 2;
  // ESP_LOGI("TEST_MENU", "Start drawing menu. count = %d, items = %p",
  // menu->count, menu->items); // Bỏ log debug
  if (menu->count > 0) {
    int start_i, end_i;
    if (menu->count == 1) {
      start_i = 0;
      end_i = 0;
    } else {
      start_i = (int)anim_selection - 3;
      end_i = (int)anim_selection + 3;
    }
    for (int i = start_i; i <= end_i; i++) {
      float rel = i - anim_selection;
      float center_y = center_base_y + rel * 20;
      uint8_t size = (rel > -0.5f && rel < 0.5f) ? 12 : 8;
      int draw_y = (int)(center_y - (size == 12 ? 6.0f : 4.0f));

      if (draw_y > (int)offset - 16 && draw_y < 64) {
        int actual_index = i % menu->count;
        if (actual_index < 0) {
          actual_index += menu->count;
        }

        float arc_offset = rel * rel * 6.0f;
        uint8_t base_x = (menu->items[actual_index].image_item_preview.image != NULL) ? 50 : 10;
        uint8_t x_pos = base_x + (uint8_t)arc_offset;

        if (menu->items != NULL && menu->items[actual_index].name != NULL) {
          if (size == 12) {
            ssd1306_draw_string(oled, x_pos, (uint8_t)draw_y,
                                (uint8_t *)menu->items[actual_index].name, 12,
                                1);
          } else {
            my_draw_small_string(oled, x_pos, draw_y,
                                 menu->items[actual_index].name);
          }
        }
      }
    }
  }
  // 4. VẼ HÌNH ẢNH ICON BÊN TRÁI CHO ITEM ĐƯỢC CHỌN (Tĩnh)
  if (menu->items[*selected].image_item_preview.image != NULL) {
    image_t *img = &menu->items[*selected].image_item_preview;
    int img_w = img->width;
    int img_h = img->height;
    int img_x = (46 - img_w) / 2;
    int img_y = center_base_y - img_h / 2;
    my_draw_bitmap_horizontal(
        oled, img_x, img_y,
        img->image[img->img_category][img->img_index], img_w,
        img_h);
  }

  // 5. VẼ HỘP INVERT ROUND RECT VÀO TRUNG TÂM
  int box_h = 16;
  int box_y = center_base_y - box_h / 2;
  int box_x = (menu->items[*selected].image_item_preview.image != NULL) ? 46 : 6;
  int box_w = 128 - box_x; 
  invert_round_rect(oled, box_x, box_y, box_w, box_h);
  esp_err_t ret = oled_refresh_gram_i2c_safe(oled);
  if (oled_mutex != NULL) {
    xSemaphoreGive(oled_mutex);
  }
  if (ret != ESP_OK) {
    ESP_LOGE(TAG_SCREEN_MANAGER, "MenuRender: refresh_gram failed: %s",
             esp_err_to_name(ret));
    return MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
  }
  return MRS_OK;
}

void ScreenDashboard(DataManager_t *data) {
  if (s_screen_state != SCREEN_STATE_READY || s_screen_suspended || oled == NULL || data == NULL)
    return;
  if (oled_mutex != NULL && xSemaphoreTake(oled_mutex, portMAX_DELAY) != pdTRUE)
    return;

  ssd1306_clear_screen(oled, 0x00);

  // Line 1
  ssd1306_draw_line(oled, 0, 16, 127, 16);

  // MeshLabel
  my_draw_small_string(oled, 1, 4, "Mesh Network");

  // battery icon
  int bat_idx = data->objectInfo.batteryInfo.batteryLevel;
  if (bat_idx > 7)
    bat_idx = 7;
  my_draw_bitmap_horizontal(oled, 104, 0, imageManager[1][bat_idx], 24, 16);

  if (data->objectInfo.batteryInfo.is_charging) {
    my_draw_small_string(oled, 80, 4, "Chg");
  } else {
    // Battery value
    char bat_str[10];
    snprintf(bat_str, sizeof(bat_str), "%d%%",
             data->objectInfo.batteryInfo.levelPercent);
    my_draw_small_string(oled, 80, 4, bat_str);
  }

  // Mac
  uint8_t mac[6];
  wifi_manager_get_mac(mac);
  char mac_str[24];
  snprintf(mac_str, sizeof(mac_str), "MAC:%02X:%02X:%02X:%02X:%02X:%02X",
           mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  my_draw_small_string(oled, 0, 56, mac_str);

  // NetworkSig text (dBm / AP mode)
  InternetManagerStatus_t net_st = {0};
  bool have_net_st = (FunctionManager_GetNetworkStatus(&net_st) == MRS_OK);
  char rssi_str[16] = "--dBm";
  if (have_net_st && net_st.mode == INTERNET_MODE_WIFI_DIRECT_AP) {
    snprintf(rssi_str, sizeof(rssi_str), "AP:WPA2");
  } else if (data->objectInfo.wifiInfo.wifiStatus == CONNECTED || is_wifi_connected()) {
    snprintf(rssi_str, sizeof(rssi_str), "%ddBm", wifi_manager_get_rssi());
  }
  my_draw_small_string(oled, 22, 46, rssi_str);

  // NetworkSig icon
  my_draw_bitmap_horizontal(
      oled, 1, 39, imageManager[2][2], 16,
      16); // image_NetworkSig_bits is index 2 in imageManagerDifferent

  // clock icon
  my_draw_bitmap_horizontal(oled, 1, 19, imageManager[2][1], 15,
                            16); // image_clock_bits is index 1

  // Time text
  struct tm timeinfo = {0};
  char time_str[16] = "--:--:--";
  if (TimeManager_GetTime(&timeinfo) == ESP_OK) {
    snprintf(time_str, sizeof(time_str), "%02d:%02d:%02d", timeinfo.tm_hour,
             timeinfo.tm_min, timeinfo.tm_sec);
  }
  my_draw_small_string(oled, 21, 23, time_str);

  // Uptime text
  int64_t uptime_us = esp_timer_get_time();
  int uptime_s = uptime_us / 1000000;
  char uptime_str[16];
  snprintf(uptime_str, sizeof(uptime_str), "%02d:%02d:%02d", uptime_s / 3600,
           (uptime_s % 3600) / 60, uptime_s % 60);
  my_draw_small_string(oled, 21, 33, uptime_str);

  // Vertical line 10
  ssd1306_draw_line(oled, 71, 18, 71, 40);

  // Active Network Mode / Link Status
  const char *mode_lbl = "Active";
  if (have_net_st) {
    if (net_st.mode == INTERNET_MODE_WIFI_DIRECT_AP) {
      mode_lbl = net_st.ws_connected ? "AP+WS" : "AP Wait";
    } else if (net_st.mode == INTERNET_MODE_WIFI_STA) {
      mode_lbl = net_st.ws_connected ? "STA+WS"
                                     : (is_wifi_connected() ? "STA OK" : "STA...");
    } else if (net_st.mode == INTERNET_MODE_MESH) {
      mode_lbl = net_st.ws_connected ? "Mesh OK" : "Mesh...";
    }
  }
  my_draw_small_string(oled, 76, 20, mode_lbl);

  // Version
  char ver_str[16];
  snprintf(ver_str, sizeof(ver_str), "Ver:%u.%u.%u",
           (unsigned)data->version[0], (unsigned)data->version[1],
           (unsigned)data->version[2]);
  my_draw_small_string(oled, 74, 33, ver_str);

  // Vertical line 13
  ssd1306_draw_line(oled, 71, 39, 71, 52);

  // NetworkSpeed
  char speed_str[16] = "--MBS";
  if (data->objectInfo.meshInfo.meshStatus == CONNECTED) {
    snprintf(speed_str, sizeof(speed_str), "%dMBS",
             mesh_manager_get_throughput());
  }
  my_draw_small_string(oled, 86, 46, speed_str);

  oled_refresh_gram_i2c_safe(oled);
  if (oled_mutex != NULL) {
    xSemaphoreGive(oled_mutex);
  }
}

void ScreenSensors(DataManager_t *data) {
  if (s_screen_state != SCREEN_STATE_READY || s_screen_suspended || oled == NULL || data == NULL)
    return;
  if (oled_mutex != NULL && xSemaphoreTake(oled_mutex, portMAX_DELAY) != pdTRUE)
    return;

  ssd1306_clear_screen(oled, 0x00);

  // Header
  my_draw_small_string(oled, 28, 0, "SENSORS DATA");
  ssd1306_draw_line(oled, 0, 10, 127, 10);

  for (int i = 0; i < NUM_PORTS; i++) {
    char buf[32];
    int y_offset = 14 + i * 17;

    // Draw port number
    snprintf(buf, sizeof(buf), "P%d:", i + 1);
    my_draw_small_string(oled, 0, y_offset, buf);

    SensorPortSnapshot_t snapshot = {0};
    if (FunctionManager_GetPortSnapshot((PortId_t)i, &snapshot) == MRS_OK &&
        snapshot.assigned) {
      sensor_descriptor_t descriptor = {0};
      if (FunctionManager_GetSensorDescriptor(snapshot.type, &descriptor) == MRS_OK) {
        // Print sensor name
        my_draw_small_string(oled, 22, y_offset, descriptor.name);

        // Print first value and unit
        if (descriptor.unit_count > 0 && snapshot.data_valid) {
          snprintf(buf, sizeof(buf), "%.1f %s", snapshot.data.data_fl[0],
                   descriptor.unit[0] ? descriptor.unit[0] : "");
          my_draw_small_string(oled, 70, y_offset, buf);
        }
      }
    } else {
      my_draw_small_string(oled, 22, y_offset, "None");
    }
    // Draw line separator between ports
    if (i < 2)
      ssd1306_draw_line(oled, 0, y_offset + 14, 127, y_offset + 14);
  }

  oled_refresh_gram_i2c_safe(oled);
  if (oled_mutex != NULL) {
    xSemaphoreGive(oled_mutex);
  }
}

void ScreenPerformance(DataManager_t *data) {
  if (s_screen_state != SCREEN_STATE_READY || s_screen_suspended || oled == NULL || data == NULL)
    return;
  if (oled_mutex != NULL && xSemaphoreTake(oled_mutex, portMAX_DELAY) != pdTRUE)
    return;

  ssd1306_clear_screen(oled, 0x00);
  my_draw_small_string(oled, 15, 0, "SYSTEM PERFORMANCE");
  ssd1306_draw_line(oled, 0, 10, 127, 10);

  uint8_t cpu_hist[PERFORMANCE_HISTORY_SIZE];
  uint8_t ram_hist[PERFORMANCE_HISTORY_SIZE];
  SystemPerformance_GetCPUHistory(cpu_hist);
  SystemPerformance_GetRAMHistory(ram_hist);

  char buf[32];

  // Draw CPU Graph
  snprintf(buf, sizeof(buf), "CPU: %d%%",
           cpu_hist[PERFORMANCE_HISTORY_SIZE - 1]);
  my_draw_small_string(oled, 0, 14, buf);
  for (int i = 0; i < 100; i++) {
    int hist_idx = PERFORMANCE_HISTORY_SIZE - 100 + i;
    int x = 28 + i;
    int y = 35 - (cpu_hist[hist_idx] * 20) / 100; // max height 20
    ssd1306_draw_line(oled, x, y, x, y);
  }
  ssd1306_draw_line(oled, 0, 37, 127, 37);

  // Draw RAM Graph
  snprintf(buf, sizeof(buf), "RAM: %d%%",
           ram_hist[PERFORMANCE_HISTORY_SIZE - 1]);
  my_draw_small_string(oled, 0, 41, buf);
  for (int i = 0; i < 100; i++) {
    int hist_idx = PERFORMANCE_HISTORY_SIZE - 100 + i;
    int x = 28 + i;
    int y = 62 - (ram_hist[hist_idx] * 20) / 100; // max height 20
    ssd1306_draw_line(oled, x, y, x, y);
  }

  oled_refresh_gram_i2c_safe(oled);
  if (oled_mutex != NULL) {
    xSemaphoreGive(oled_mutex);
  }
}

void ScreenMeshTopology(DataManager_t *data) {
  if (s_screen_state != SCREEN_STATE_READY || s_screen_suspended || oled == NULL || data == NULL)
    return;
  if (oled_mutex != NULL && xSemaphoreTake(oled_mutex, portMAX_DELAY) != pdTRUE)
    return;

  ssd1306_clear_screen(oled, 0x00);
  my_draw_small_string(oled, 10, 0, "MESH TOPOLOGY (4/4)");
  ssd1306_draw_line(oled, 0, 9, 127, 9);

  mesh_role_t role = MeshManager_GetRole();
  uint8_t level = esp_mesh_lite_get_level();
  char buf[36];

  if (role == MESH_ROLE_ROOT) {
    // ROOT DISPLAY
    snprintf(buf, sizeof(buf), "Role: ROOT (Level 1)");
    my_draw_small_string(oled, 0, 12, buf);

    uint8_t child_count = MeshManager_GetConnectedNodeCount();
    snprintf(buf, sizeof(buf), "Nodes: %u connected", (unsigned)child_count);
    my_draw_small_string(oled, 0, 23, buf);

    esp_netif_t *ap_netif = esp_netif_get_handle_from_ifkey("WIFI_AP_DEF");
    esp_netif_ip_info_t ap_info;
    char ap_ip_str[16] = "192.168.4.1";
    if (ap_netif && esp_netif_get_ip_info(ap_netif, &ap_info) == ESP_OK && ap_info.ip.addr != 0) {
      esp_ip4addr_ntoa(&ap_info.ip, ap_ip_str, sizeof(ap_ip_str));
    }
    snprintf(buf, sizeof(buf), "SoftAP: %s", ap_ip_str);
    my_draw_small_string(oled, 0, 34, buf);

    uint8_t ch = 11;
    esp_wifi_get_channel(&ch, NULL);
    snprintf(buf, sizeof(buf), "Channel: %u", (unsigned)ch);
    my_draw_small_string(oled, 0, 45, buf);

    mesh_gateway_stats_t gw_stats = {0};
    MeshManager_GetGatewayStats(&gw_stats);
    snprintf(buf, sizeof(buf), "RX:%lu Q:%lu D:%lu",
             (unsigned long)gw_stats.rx_frames,
             (unsigned long)gw_stats.queued_frames,
             (unsigned long)gw_stats.dropped_frames);
    my_draw_small_string(oled, 0, 56, buf);
  } else {
    // NODE DISPLAY
    if (level <= 1) {
      my_draw_small_string(oled, 0, 12, "Role: NODE (Scanning)");
    } else if (level == 2) {
      snprintf(buf, sizeof(buf), "Lvl: 2 (L2->Root)");
      my_draw_small_string(oled, 0, 12, buf);
    } else if (level == 3) {
      snprintf(buf, sizeof(buf), "Lvl: 3 (L3->L2->Root)");
      my_draw_small_string(oled, 0, 12, buf);
    } else {
      snprintf(buf, sizeof(buf), "Lvl: %u (L%u->L%u..)", (unsigned)level, (unsigned)level, (unsigned)(level - 1));
      my_draw_small_string(oled, 0, 12, buf);
    }

    // Parent AP info
    wifi_ap_record_t ap_record = {0};
    esp_err_t ap_err = esp_wifi_sta_get_ap_info(&ap_record);
    if (ap_err == ESP_OK && level >= 2) {
      snprintf(buf, sizeof(buf), "P:%02X:%02X:%02X:%02X:%02X:%02X",
               ap_record.bssid[0], ap_record.bssid[1], ap_record.bssid[2],
               ap_record.bssid[3], ap_record.bssid[4], ap_record.bssid[5]);
      my_draw_small_string(oled, 0, 23, buf);

      snprintf(buf, sizeof(buf), "RSSI: %ddBm  Ch: %u", (int)ap_record.rssi, (unsigned)ap_record.primary);
      my_draw_small_string(oled, 0, 34, buf);
    } else {
      my_draw_small_string(oled, 0, 23, "Parent: Scanning...");
      my_draw_small_string(oled, 0, 34, "RSSI: --     Ch: 11");
    }

    // Root IP (libesp_mesh_lite returns host byte order for level >= 2)
    esp_ip_addr_t root_ip = {0};
    char root_ip_str[16] = "0.0.0.0";
    if (esp_mesh_lite_get_root_ip(IPADDR_TYPE_V4, &root_ip) == ESP_OK && root_ip.u_addr.ip4.addr != 0) {
      esp_ip4_addr_t root_ip_net = {.addr = htonl(root_ip.u_addr.ip4.addr)};
      esp_ip4addr_ntoa(&root_ip_net, root_ip_str, sizeof(root_ip_str));
    }
    snprintf(buf, sizeof(buf), "Root IP: %s", root_ip_str);
    my_draw_small_string(oled, 0, 45, buf);

    // Self IP
    esp_netif_t *sta_netif = esp_netif_get_handle_from_ifkey("WIFI_STA_DEF");
    esp_netif_ip_info_t sta_info;
    char self_ip_str[16] = "0.0.0.0";
    if (sta_netif && esp_netif_get_ip_info(sta_netif, &sta_info) == ESP_OK && sta_info.ip.addr != 0) {
      esp_ip4addr_ntoa(&sta_info.ip, self_ip_str, sizeof(self_ip_str));
    }
    snprintf(buf, sizeof(buf), "Self IP: %s", self_ip_str);
    my_draw_small_string(oled, 0, 56, buf);
  }

  oled_refresh_gram_i2c_safe(oled);
  if (oled_mutex != NULL) {
    xSemaphoreGive(oled_mutex);
  }
}

void MenuRender_Task(void *pvParameters) {
  DataManager_t *data = (DataManager_t *)pvParameters;
  if (!ScreenManager_IsReady()) {
    ESP_LOGW(TAG_SCREEN_MANAGER, "MenuRender_Task: OLED not detected -> exiting task");
    vTaskDelete(NULL);
    return;
  }
  ESP_LOGI(TAG_SCREEN_MANAGER, "MenuRender_Task started");
  while (1) {
    if (s_screen_state != SCREEN_STATE_READY || oled == NULL || oled_mutex == NULL) {
      if (data != NULL && s_oled_fail_streak >= OLED_RUNTIME_FAIL_LIMIT) {
        ErrorCodes_PushError(data->error_code, DATA_MANAGER_ERROR_CAPACITY,
                             MRS_ERR_SSD1306_DISPLAY_FAILED);
      }
      ESP_LOGW(TAG_SCREEN_MANAGER, "MenuRender_Task: OLED disabled/lost -> stopping task");
      vTaskDelete(NULL);
      return;
    }
    if (s_screen_suspended) {
      vTaskDelay(pdMS_TO_TICKS(100));
      continue;
    }
    if (data != NULL && MeshManager_IsStarted() &&
        MeshManager_GetRole() == MESH_ROLE_ROOT) {
      ScreenMeshRoot(data);
      vTaskDelay(pdMS_TO_TICKS(250)); /* ~4 FPS on Root OLED to keep I2C overhead minimal */
      continue;
    } else if (data != NULL && data->screen.is_dashboard_active) {
      if (data->screen.dashboard_page == 0) {
        ScreenDashboard(data);
      } else if (data->screen.dashboard_page == 1) {
        ScreenSensors(data);
      } else if (data->screen.dashboard_page == 2) {
        ScreenPerformance(data);
      } else if (data->screen.dashboard_page == 3) {
        ScreenMeshTopology(data);
      } else {
        ScreenDashboard(data);
      }
    } else if (data != NULL && data->screen.is_menu_active && data->screen.current != NULL) {
      Draw_Menu_Frame(data->screen.current, &data->screen.selected,
                      &data->objectInfo);
    }
    /* Keep I2C0 bus free for sensors:
     * - Interactive menu active: 60 ms (~16 FPS, snappy button nav)
     * - High-rate (>10 Hz): 1000 ms (1 FPS, minimal I2C0 contention)
     * - Normal Dashboard (1..10 Hz): 200 ms (5 FPS instead of 30 FPS hogging 75% of I2C0!) */
    uint32_t frame_delay_ms = 200U;
    if (data != NULL && data->screen.is_menu_active) {
      frame_delay_ms = 60U;
    } else if (MeshManager_GetSendFreqHz() > 10U) {
      frame_delay_ms = 1000U;
    }
    vTaskDelay(pdMS_TO_TICKS(frame_delay_ms));
  }
}

/**
 * @brief Animated “Connecting to WiFi…” line while STA is disconnected.
 */
system_err_t ScreenWifiConnecting(DataManager_t *data) {
  if (!ScreenManager_IsReady()) {
    return MRS_ERR_SCREENMANAGER_NOT_INIT;
  }

  if (data == NULL) {
    ESP_LOGW(TAG_SCREEN_MANAGER, "ScreenWifiConnecting: data is NULL");
    return MRS_ERR_CORE_INVALID_PARAM;
  }

  if (oled_mutex != NULL &&
      xSemaphoreTake(oled_mutex, portMAX_DELAY) != pdTRUE) {
    return MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
  }

  static uint8_t dot_count = 0;
  const char *base_message = "Connecting to WiFi";
  char display_buffer[30];
  if (data->objectInfo.wifiInfo.wifiStatus == DISCONNECTED ||
      data->objectInfo.wifiInfo.wifiStatus == ERROR) {
    strcpy(display_buffer, base_message);
    for (int i = 0; i < (dot_count % 4); i++) {
      strcat(display_buffer, ".");
    }
    dot_count++;
    ssd1306_clear_screen(oled, 0);
    ssd1306_draw_string(oled, 0, 0, (uint8_t *)display_buffer, 12, 1);

    esp_err_t ret = oled_refresh_gram_i2c_safe(oled);
    if (ret != ESP_OK) {
      ESP_LOGE(TAG_SCREEN_MANAGER,
               "ScreenWifiConnecting: refresh_gram failed: %s",
               esp_err_to_name(ret));
      if (oled_mutex != NULL)
        xSemaphoreGive(oled_mutex);
      return MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
    }
    if (oled_mutex != NULL)
      xSemaphoreGive(oled_mutex);
    return MRS_OK;
  } else {
    ESP_LOGW(TAG_SCREEN_MANAGER,
             "ScreenWifiCallback: wifi status is not DISCONNECTED or ERROR");
    if (oled_mutex != NULL)
      xSemaphoreGive(oled_mutex);
    return MRS_ERR_NETWORK_INVALID_CONFIG;
  }
}

/**
 * @brief Status line while mesh child attempts to reach root IP.
 */
system_err_t ScreenShowMeshInformation(DataManager_t *data) {
  if (!ScreenManager_IsReady()) {
    return MRS_ERR_SCREENMANAGER_NOT_INIT;
  }
  if (data == NULL) {
    return MRS_ERR_CORE_INVALID_PARAM;
  }
  if (oled_mutex != NULL &&
      xSemaphoreTake(oled_mutex, portMAX_DELAY) != pdTRUE) {
    return MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
  }
  static uint8_t dot_count = 0;
  char display_buffer[100];
  if (data->objectInfo.meshInfo.meshStatus == DISCONNECTED ||
      data->objectInfo.meshInfo.meshStatus == ERROR) {
    const char *ip = (data->objectInfo.meshInfo.ipRoot != NULL)
                         ? data->objectInfo.meshInfo.ipRoot
                         : "?";
    snprintf(display_buffer, sizeof(display_buffer),
             "Connecting to Root IP: %s", ip);
    for (int i = 0; i < (dot_count % 4); i++) {
      strcat(display_buffer, ".");
    }
    dot_count++;
    ssd1306_clear_screen(oled, 0);
    ssd1306_draw_string(oled, 0, 0, (uint8_t *)display_buffer, 12, 1);

    esp_err_t ret = oled_refresh_gram_i2c_safe(oled);
    if (ret != ESP_OK) {
      ESP_LOGE(TAG_SCREEN_MANAGER,
               "ScreenWifiConnecting: refresh_gram failed: %s",
               esp_err_to_name(ret));
      if (oled_mutex != NULL)
        xSemaphoreGive(oled_mutex);
      return MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
    }
    if (oled_mutex != NULL)
      xSemaphoreGive(oled_mutex);
    return MRS_OK;
  } else {
    ESP_LOGW(
        TAG_SCREEN_MANAGER,
        "ScreenShowMeshInformation: mesh status is not DISCONNECTED or ERROR");
    if (oled_mutex != NULL)
      xSemaphoreGive(oled_mutex);
    return MRS_ERR_NETWORK_INVALID_CONFIG;
  }
  if (oled_mutex != NULL)
    xSemaphoreGive(oled_mutex);
  return MRS_OK;
}

/**
 * @brief Show a short user message (validation / errors) full-screen one line.
 */
system_err_t ScreenShowMessage(Message_t message) {
  if (!ScreenManager_IsReady()) {
    return MRS_ERR_SCREENMANAGER_NOT_INIT;
  }

  if (message < 0 || message > MESSAGE_PORT_NOT_SELECTED) {
    ESP_LOGW(TAG_SCREEN_MANAGER, "ScreenShowMessage: invalid message type: %d",
             message);
    return MRS_ERR_UI_INVALID_MENU;
  }

  if (MessageText[message] == NULL) {
    ESP_LOGW(TAG_SCREEN_MANAGER,
             "ScreenShowMessage: message text is NULL for message: %d",
             message);
    return MRS_ERR_UI_INVALID_MENU;
  }

  if (oled_mutex != NULL &&
      xSemaphoreTake(oled_mutex, portMAX_DELAY) != pdTRUE) {
    return MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
  }

  ssd1306_clear_screen(oled, 0);
  ssd1306_draw_string(oled, 0, 0, (uint8_t *)MessageText[message], 12, 1);

  esp_err_t ret = oled_refresh_gram_i2c_safe(oled);
  if (ret != ESP_OK) {
    ESP_LOGE(TAG_SCREEN_MANAGER, "ScreenShowMessage: refresh_gram failed: %s",
             esp_err_to_name(ret));
    if (oled_mutex != NULL)
      xSemaphoreGive(oled_mutex);
    return MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
  }
  if (oled_mutex != NULL)
    xSemaphoreGive(oled_mutex);
  return MRS_OK;
}

/**
 * @brief Draw several lines on the OLED (e.g. Information screen), 12 px per
 * line.
 */
system_err_t ScreenShowInformation(const char **lines, size_t n_lines) {
  if (!ScreenManager_IsReady()) {
    return MRS_ERR_SCREENMANAGER_NOT_INIT;
  }
  if (lines == NULL || n_lines == 0) {
    return MRS_ERR_CORE_INVALID_PARAM;
  }
  if (oled_mutex != NULL &&
      xSemaphoreTake(oled_mutex, portMAX_DELAY) != pdTRUE) {
    return MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
  }
  ssd1306_clear_screen(oled, 0);
  for (size_t i = 0; i < n_lines && i < 6; i++) {
    if (lines[i] != NULL) {
      ssd1306_draw_string(oled, 0, (int)(i * 12), (const uint8_t *)lines[i], 12,
                          1);
    }
  }
  esp_err_t ret = oled_refresh_gram_i2c_safe(oled);
  if (oled_mutex != NULL) {
    xSemaphoreGive(oled_mutex);
  }
  if (ret != ESP_OK) {
    ESP_LOGE(TAG_SCREEN_MANAGER,
             "ScreenShowInformation: refresh_gram failed: %s",
             esp_err_to_name(ret));
    return MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
  }
  return MRS_OK;
}

/**
 * @brief Cycle up to three sensor fields with large numeric font and units.
 */
static size_t current_index = 0;

void ScreenSensorNextField(void) {
  current_index++;
}

void ScreenSensorResetField(void) {
  current_index = 0;
}

system_err_t ScreenShowDataSensor(const char *const *field_names,
                                  const float *values,
                                  const char *const *units, size_t count) {
  if (!ScreenManager_IsReady()) {
    return MRS_ERR_SCREENMANAGER_NOT_INIT;
  }

  if (field_names == NULL || values == NULL || units == NULL || count == 0) {
    ESP_LOGW(TAG_SCREEN_MANAGER,
             "ScreenShowDataSensor: invalid arguments (fields=%p, values=%p, "
             "units=%p, count=%u)",
             field_names, values, units, (unsigned)count);
    return MRS_ERR_CORE_INVALID_PARAM;
  }

  if (oled_mutex != NULL &&
      xSemaphoreTake(oled_mutex, portMAX_DELAY) != pdTRUE) {
    return MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
  }

  size_t idx = current_index % count;

    const char *name = field_names[idx] ? field_names[idx] : "Field";
    const char *unit = units[idx] ? units[idx] : "";
    float value = values[idx];

    ssd1306_clear_screen(oled, 0);

    // Field name (12px), centered
    {
      unsigned int name_px = strlen(name) * (12 / 2);
      int name_x = (int)((SSD1306_WIDTH - name_px) / 2);
      if (name_x < 0)
        name_x = 0;
      ssd1306_draw_string(oled, name_x, 0, (uint8_t *)name, 12, 1);
    }

    // Value: 32x16 digits; '.' and '-' in 12px font
    char value_buf[24];
    snprintf(value_buf, sizeof(value_buf), "%.2f", value);
    // Approximate width for centering: digit 16px, '.'/'-' 6px
    int total_px = 0;
    for (const char *p = value_buf; *p; ++p) {
      if (*p >= '0' && *p <= '9')
        total_px += 16;
      else
        total_px += 6;
    }
    int base_x = (SSD1306_WIDTH - total_px) / 2;
    if (base_x < 0)
      base_x = 0;

    int cursor_x = base_x;
    int cursor_y = 12; // below field name line
    for (const char *p = value_buf; *p; ++p) {
      if (*p >= '0' && *p <= '9') {
        ssd1306_draw_3216char(oled, (uint8_t)cursor_x, (uint8_t)cursor_y,
                              (uint8_t)*p);
        cursor_x += 16;
      } else {
        // small font for '.' or '-'
        char tmp[2] = {*p, '\0'};
        ssd1306_draw_string(oled, (uint8_t)cursor_x, (uint8_t)(cursor_y + 8),
                            (uint8_t *)tmp, 12, 1);
        cursor_x += 6;
      }
    }

    // Unit (12px), centered
    if (unit[0] != '\0') {
      unsigned int unit_px = (unsigned int)(strlen(unit) * (12 / 2));
      int unit_x = (int)((SSD1306_WIDTH - unit_px) / 2);
      if (unit_x < 0)
        unit_x = 0;
      // unit below large numeric value
      ssd1306_draw_string(oled, unit_x, cursor_y + 32, (uint8_t *)unit, 12, 1);
    }

  esp_err_t ret = oled_refresh_gram_i2c_safe(oled);
  if (ret != ESP_OK) {
    ESP_LOGE(TAG_SCREEN_MANAGER,
             "ScreenShowDataSensor: refresh_gram failed: %s",
             esp_err_to_name(ret));
    if (oled_mutex != NULL)
      xSemaphoreGive(oled_mutex);
    return MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
  }

  if (oled_mutex != NULL)
    xSemaphoreGive(oled_mutex);
  return MRS_OK;
}

static volatile size_t s_root_stress_selected = 0;

bool ScreenManager_IsRootStressActive(void) {
  return MeshManager_IsStarted() &&
         MeshManager_GetRole() == MESH_ROLE_ROOT &&
         MeshManager_GetRootStressCount() > 0;
}

void ScreenManager_RootStressPrev(void) {
  size_t count = MeshManager_GetRootStressCount();
  if (count == 0) {
    s_root_stress_selected = 0;
    return;
  }
  if (s_root_stress_selected == 0 || s_root_stress_selected >= count) {
    s_root_stress_selected = count - 1U;
  } else {
    s_root_stress_selected--;
  }
}

void ScreenManager_RootStressNext(void) {
  size_t count = MeshManager_GetRootStressCount();
  if (count == 0) {
    s_root_stress_selected = 0;
    return;
  }
  s_root_stress_selected = (s_root_stress_selected + 1U) % count;
}

void ScreenManager_RootStressReset(void) {
  MeshManager_ResetRootStressStats();
}

system_err_t ScreenMeshRoot(DataManager_t *data) {
  if (!ScreenManager_IsReady()) {
    return MRS_ERR_SCREENMANAGER_NOT_INIT;
  }
  if (data == NULL) {
    return MRS_ERR_CORE_INVALID_PARAM;
  }

  if (oled_mutex != NULL &&
      xSemaphoreTake(oled_mutex, portMAX_DELAY) != pdTRUE) {
    return MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
  }

  UBaseType_t queue_used = 0;
  UBaseType_t queue_total = 0;
  MeshManager_GetGatewayQueueUsage(&queue_used, &queue_total);

  /* Auto-switch to Root Stress Monitor when any Child Node is stress testing */
  size_t stress_count = MeshManager_GetRootStressCount();
  if (stress_count > 0) {
    if (s_root_stress_selected >= stress_count) {
      s_root_stress_selected = 0;
    }
    mesh_root_stress_node_t st = {0};
    if (MeshManager_GetRootStressNode(s_root_stress_selected, &st)) {
      const char *mac_tail = st.mac;
      size_t mlen = strlen(st.mac);
      if (mlen >= 8U) {
        mac_tail = st.mac + (mlen - 8U);
      }

      char line0[48];
      char line1[48];
      char line2[48];
      char line3[48];
      char line4[48];

      snprintf(line0, sizeof(line0), "STRESS %u/%u %4uHz",
               (unsigned)(s_root_stress_selected + 1U), (unsigned)stress_count,
               (unsigned)st.target_hz);
      snprintf(line1, sizeof(line1), "MAC:..%.8s L%u", mac_tail,
               (unsigned)st.mesh_level);
      snprintf(line2, sizeof(line2), "OK:%3u.%u%% L:%lu",
               (unsigned)(st.ok_pct_x10 / 10U),
               (unsigned)(st.ok_pct_x10 % 10U),
               (unsigned long)st.lost_batches);
      snprintf(line3, sizeof(line3), "RX:%-5lu Act:%uHz",
               (unsigned long)st.rx_batches, (unsigned)st.actual_hz);
      snprintf(line4, sizeof(line4), "Q:%u/%u UP/DN SEL:0",
               (unsigned)queue_used, (unsigned)queue_total);

      ssd1306_clear_screen(oled, 0);
      my_draw_small_string(oled, 0, 1, line0);
      ssd1306_draw_line(oled, 0, 10, 127, 10);
      my_draw_small_string(oled, 0, 13, line1);
      ssd1306_draw_string(oled, 0, 24, (uint8_t *)line2, 12, 1);
      my_draw_small_string(oled, 0, 40, line3);
      my_draw_small_string(oled, 0, 54, line4);

      esp_err_t ret = oled_refresh_gram_i2c_safe(oled);
      if (oled_mutex != NULL) {
        xSemaphoreGive(oled_mutex);
      }
      return (ret == ESP_OK) ? MRS_OK : MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
    }
  }

  const uint8_t node_count = MeshManager_GetConnectedNodeCount();

  char node_line[24];
  char queue_line[32];
  char stats_line[32];
  mesh_gateway_stats_t gateway_stats = {0};
  MeshManager_GetGatewayStats(&gateway_stats);
  snprintf(node_line, sizeof(node_line), "Nodes: %u", (unsigned)node_count);
  snprintf(queue_line, sizeof(queue_line), "Queue: %u/%u", (unsigned)queue_used,
           (unsigned)queue_total);
  snprintf(stats_line, sizeof(stats_line), "RX:%u Q:%u D:%u",
           (unsigned)gateway_stats.rx_frames,
           (unsigned)gateway_stats.queued_frames,
           (unsigned)gateway_stats.dropped_frames);

  ssd1306_clear_screen(oled, 0);

  menu_list_t *menu = data->screen.current;
  const uint8_t *mesh_icon = imageManager[0][2];
  uint8_t icon_width = 32;
  uint8_t icon_height = 32;
  if (menu != NULL && menu->object == OBJECT_WIFI_MESH &&
      menu->image.image != NULL && menu->image.width > 0 &&
      menu->image.height > 0) {
    /* Mesh icon is imageManagerWifi[2], not imageManager[OBJECT_WIFI_MESH]. */
    mesh_icon = menu->image.image[0][2];
    icon_width = menu->image.width;
    icon_height = menu->image.height;
  }
  ssd1306_draw_bitmap(oled, 48, 0, (uint8_t *)mesh_icon, icon_width,
                      icon_height);

  ssd1306_draw_string(oled, 0, 24, (uint8_t *)node_line, 12, 1);
  ssd1306_draw_string(oled, 0, 38, (uint8_t *)queue_line, 12, 1);
  ssd1306_draw_string(oled, 0, 52, (uint8_t *)stats_line, 12, 1);

  esp_err_t ret = oled_refresh_gram_i2c_safe(oled);
  if (oled_mutex != NULL) {
    xSemaphoreGive(oled_mutex);
  }
  if (ret != ESP_OK) {
    ESP_LOGE(TAG_SCREEN_MANAGER, "ScreenMeshRoot: refresh_gram failed: %s",
             esp_err_to_name(ret));
    return MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
  }
  return MRS_OK;
}

/**
 * @brief Stub: dedicated per-port sensor page not implemented yet.
 *
 * @param port Unused.
 * @param data Unused.
 *
 * @return MRS_OK
 */
system_err_t SensorRender(PortId_t port, SensorData_t *data) {
  (void)port;
  (void)data;
  return MRS_OK;
}

system_err_t ScreenShowOtaProgress(const char *status, uint8_t percent,
                                   uint32_t bytes_read, uint32_t total_bytes,
                                   const char *version) {
  if (!ScreenManager_IsReady()) {
    return MRS_ERR_SCREENMANAGER_NOT_INIT;
  }
  s_screen_suspended = true;
  if (oled_mutex != NULL &&
      xSemaphoreTake(oled_mutex, pdMS_TO_TICKS(500)) != pdTRUE) {
    return MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
  }

  ssd1306_clear_screen(oled, 0);

  // 1. Header Banner
  ssd1306_draw_string(oled, 22, 2, (const uint8_t *)"FOTA UPGRADE", 12, 1);
  ssd1306_draw_line(oled, 0, 15, 127, 15);

  // 2. Version / Status string
  char info_buf[32];
  if (version != NULL && version[0] != '\0') {
    snprintf(info_buf, sizeof(info_buf), "Ver: %s", version);
  } else {
    snprintf(info_buf, sizeof(info_buf), "%s", status ? status : "Updating...");
  }
  ssd1306_draw_string(oled, 6, 18, (const uint8_t *)info_buf, 12, 1);

  // 3. Progress Bar Box (outer frame: x1=6, y1=32, x2=121, y2=44)
  ssd1306_draw_line(oled, 6, 32, 121, 32);
  ssd1306_draw_line(oled, 6, 44, 121, 44);
  ssd1306_draw_line(oled, 6, 32, 6, 44);
  ssd1306_draw_line(oled, 121, 32, 121, 44);

  // Inner fill bar (width = 113px max)
  uint8_t bar_width = (uint8_t)(((uint32_t)percent * 113U) / 100U);
  if (bar_width > 0) {
    ssd1306_fill_rectangle(oled, 7, 33, 7 + bar_width, 43, 1);
  }

  // 4. Progress Text below bar
  char pct_buf[32];
  if (total_bytes > 0) {
    snprintf(pct_buf, sizeof(pct_buf), "%u%% (%lu/%luK)",
             (unsigned)percent, (unsigned long)(bytes_read / 1024),
             (unsigned long)(total_bytes / 1024));
  } else {
    snprintf(pct_buf, sizeof(pct_buf), "%u%% Complete", (unsigned)percent);
  }
  ssd1306_draw_string(oled, 6, 48, (const uint8_t *)pct_buf, 12, 1);

  esp_err_t ret = oled_refresh_gram_i2c_safe(oled);

  if (oled_mutex != NULL) {
    xSemaphoreGive(oled_mutex);
  }
  return (ret == ESP_OK) ? MRS_OK : MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
}

system_err_t ScreenShowFreqConfig(uint16_t freq_hz, uint16_t step_hz,
                                  bool stress_test) {
  if (!ScreenManager_IsReady()) {
    return MRS_ERR_SCREENMANAGER_NOT_INIT;
  }
  if (oled_mutex != NULL &&
      xSemaphoreTake(oled_mutex, pdMS_TO_TICKS(500)) != pdTRUE) {
    return MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
  }

  ssd1306_clear_screen(oled, 0);

  my_draw_small_string(oled, 10, 1, "SEND FREQ (0-1000)");
  ssd1306_draw_line(oled, 0, 10, 127, 10);

  char num_buf[8];
  snprintf(num_buf, sizeof(num_buf), "%u", (unsigned)freq_hz);
  size_t digits = strlen(num_buf);
  int num_px = (int)(digits * 16U);
  int total_px = num_px + 4 + 12; /* digits + gap + "Hz" */
  int base_x = (SSD1306_WIDTH - total_px) / 2;
  if (base_x < 0) {
    base_x = 0;
  }
  int cursor_x = base_x;
  for (size_t i = 0; i < digits; i++) {
    ssd1306_draw_3216char(oled, (uint8_t)cursor_x, 13, (uint8_t)num_buf[i]);
    cursor_x += 16;
  }
  ssd1306_draw_string(oled, (uint8_t)(cursor_x + 4), 29, (const uint8_t *)"Hz",
                      12, 1);

  char mode_buf[24];
  if (freq_hz == 0) {
    snprintf(mode_buf, sizeof(mode_buf), "Mode: STOP");
  } else if (freq_hz <= 10) {
    snprintf(mode_buf, sizeof(mode_buf), "DIRECT 1/p %s",
             stress_test ? "[TRI]" : "");
  } else {
    unsigned batch = (unsigned)((freq_hz + 9U) / 10U);
    snprintf(mode_buf, sizeof(mode_buf), "BATCH x%u %s", batch,
             stress_test ? "[TRI]" : "");
  }
  my_draw_small_string(oled, 0, 47, mode_buf);

  char hint_buf[24];
  snprintf(hint_buf, sizeof(hint_buf), "SEL:+-%.3u  BACK:OK",
           (unsigned)step_hz);
  my_draw_small_string(oled, 0, 56, hint_buf);

  esp_err_t ret = oled_refresh_gram_i2c_safe(oled);
  if (oled_mutex != NULL) {
    xSemaphoreGive(oled_mutex);
  }
  return (ret == ESP_OK) ? MRS_OK : MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
}

system_err_t ScreenShowSdEjectModal(uint8_t stage, const char *detail_line) {
  if (!ScreenManager_IsReady()) {
    return MRS_ERR_SCREENMANAGER_NOT_INIT;
  }
  if (oled_mutex != NULL &&
      xSemaphoreTake(oled_mutex, pdMS_TO_TICKS(500)) != pdTRUE) {
    return MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
  }

  ssd1306_clear_screen(oled, 0);

  if (stage == 0U) {
    my_draw_small_string(oled, 10, 2, "== SD SAFE EJECT ==");
    ssd1306_draw_line(oled, 0, 12, 127, 12);
    my_draw_small_string(oled, 2, 18, "Unmount SD an toan?");
    my_draw_small_string(oled, 2, 28, detail_line ? detail_line : "Flush & close files");
    my_draw_small_string(oled, 2, 44, "[SEL]  Unmount SD");
    my_draw_small_string(oled, 2, 54, "[BACK] Huy bo");
  } else if (stage == 1U) {
    my_draw_small_string(oled, 10, 2, "== SD SAFE EJECT ==");
    ssd1306_draw_line(oled, 0, 12, 127, 12);
    my_draw_small_string(oled, 4, 24, "Dang ghi du lieu...");
    my_draw_small_string(oled, 4, 38, "KHONG RUT THE!");
  } else if (stage == 2U) {
    my_draw_small_string(oled, 12, 2, "== SD UNMOUNTED ==");
    ssd1306_draw_line(oled, 0, 12, 127, 12);
    my_draw_small_string(oled, 2, 18, "Da ngat the an toan!");
    my_draw_small_string(oled, 2, 28, "Co the rut the SD.");
    my_draw_small_string(oled, 2, 44, "[SEL]  Gan lai (Mount)");
    my_draw_small_string(oled, 2, 54, "[BACK] Thoat");
  } else {
    my_draw_small_string(oled, 16, 2, "== SD STATUS ==");
    ssd1306_draw_line(oled, 0, 12, 127, 12);
    my_draw_small_string(oled, 2, 24, detail_line ? detail_line : "Done");
    my_draw_small_string(oled, 2, 52, "[BACK/SEL] Thoat");
  }

  esp_err_t ret = oled_refresh_gram_i2c_safe(oled);
  if (oled_mutex != NULL) {
    xSemaphoreGive(oled_mutex);
  }
  return (ret == ESP_OK) ? MRS_OK : MRS_ERR_SCREENMANAGER_DISPLAY_FAIL;
}
