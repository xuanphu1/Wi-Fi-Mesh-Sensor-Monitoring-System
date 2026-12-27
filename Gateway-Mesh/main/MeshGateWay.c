#include "Datamanager.h"
#include "FOTAManager.h"
#include "PowerManager.h"
#include "SD_Card.h"
#include "SdStorage.h"
#include "ScreenManager.h"
#include "SystemMonitor.h"
#include "UartToNode.h"
#include "WSHandle.h"
#include "WifiManager.h"
#include "driver/gpio.h"
#include "ds3231.h"
#include "esp_err.h"
#include "esp_log.h"
#include "esp_spiffs.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "nvs_flash.h"
#include <stdio.h>
#include <time.h>
#include <sys/time.h>

static const char *TAG = "app";

static dm_hw_t g_hw = {0};
static dm_cpu_t g_cpu = {0};
static dm_lvgl_t g_lvgl = {0};
static dm_metrics_t g_metrics = {0};
static dm_wifi_t g_wifi = {0};
static dm_ws_t g_ws = {0};
static dm_telemetry_t g_telemetry = {0};
static dm_uart_t g_uart = {0};
static ws_handler_ctx_t g_ws_ctx = {0};

/** Mount partition `spiffs` tại `/spiffs` — captive portal WifiManager đọc
 * index.html / redirect.html. */
static esp_err_t app_mount_spiffs(void) {
  esp_vfs_spiffs_conf_t conf = {
      .base_path = "/spiffs",
      .partition_label = "spiffs",
      .max_files = 8,
      .format_if_mount_failed = false,
  };

  esp_err_t ret = esp_vfs_spiffs_register(&conf);
  if (ret != ESP_OK) {
    if (ret == ESP_FAIL) {
      ESP_LOGE(TAG, "SPIFFS mount/format failed");
    } else if (ret == ESP_ERR_NOT_FOUND) {
      ESP_LOGE(TAG,
               "Không thấy partition spiffs (kiểm tra partitions.csv & flash)");
    } else {
      ESP_LOGE(TAG, "SPIFFS: %s", esp_err_to_name(ret));
    }
    return ret;
  }

  size_t total = 0;
  size_t used = 0;
  ret = esp_spiffs_info("spiffs", &total, &used);
  if (ret == ESP_OK) {
    ESP_LOGI(TAG, "SPIFFS: used %u / total %u bytes", (unsigned)used,
             (unsigned)total);
  }
  return ESP_OK;
}



void vApplicationIdleHook(void) {
  // Required when CONFIG_FREERTOS_USE_IDLE_HOOK=y
}

static bool gw_sd_replay_send_cb(const uint8_t *frame, size_t len, void *ctx) {
  (void)ctx;
  return websocket_send_binary_frame(frame, len);
}

static void gw_sd_outage_cb(const char *start_iso, const char *end_iso,
                            uint32_t duration_s, const char *reason,
                            uint32_t buffered_frames, void *ctx) {
  (void)ctx;
  ws_send_gateway_outage_event(start_iso, end_iso, duration_s, reason,
                               buffered_frames);
}

void app_main(void) {
  /* Giảm spam log không cần thiết (giữ lại log hệ thống & lỗi quan trọng) */
  esp_log_level_set("gpio", ESP_LOG_WARN);
  esp_log_level_set("httpd_txrx", ESP_LOG_ERROR);
  esp_log_level_set("httpd_uri", ESP_LOG_ERROR);

  power_manager_screen_set_state(true);

  esp_err_t nvs_ret = nvs_flash_init();
  if (nvs_ret == ESP_ERR_NVS_NO_FREE_PAGES ||
      nvs_ret == ESP_ERR_NVS_NEW_VERSION_FOUND) {
    ESP_ERROR_CHECK(nvs_flash_erase());
    nvs_ret = nvs_flash_init();
  }
  ESP_ERROR_CHECK(nvs_ret);

  if (app_mount_spiffs() != ESP_OK) {
    ESP_LOGW(TAG,
             "SPIFFS không mount được — captive portal có thể 404 index.html");
  }

  // Tự động xác nhận firmware hợp lệ (huỷ rollback) và kích hoạt luân chuyển ota_0 <-> ota_1
  fota_manager_init();

  websocket_attach_state(&g_ws);
  wifi_manager_attach_state(&g_wifi, &g_ws);

  g_uart.uplink_queue =
      xQueueCreate(UART_NODE_RX_QUEUE_DEPTH, sizeof(uart_node_rx_item_t));
  if (g_uart.uplink_queue == NULL) {
    ESP_LOGE(TAG, "uart uplink queue create failed");
  }

  g_metrics.mutex = xSemaphoreCreateMutex();
  g_lvgl.loop_counter = 0;
  g_lvgl.prev_loop_counter = 0;

  // Khởi tạo SPI2 bus cho thẻ SD TRƯỚC màn hình TFT (SPI3) để tránh
  // DPORT_SPI_DMA_RST (dùng chung SPI2/SPI3 trên ESP32) reset DMA khi TFT đang vẽ.
  // Hàm này chỉ cấu hình bus (<1ms), không giao tiếp thẻ SD nên không bao giờ block.
  (void)sd_card_init_bus();

  screen_manager_start(&g_metrics, &g_lvgl, &g_telemetry, &g_hw, 4, 1);

  // Thiết lập múi giờ Việt Nam (UTC+7)
  setenv("TZ", "ICT-7", 1);
  tzset();

  esp_err_t rtc_ret = ds3231_init_default(&g_hw.rtc_dev);
  g_hw.rtc_ready = (rtc_ret == ESP_OK);
  if (g_hw.rtc_ready) {
    struct tm rtc_tm = {0};
    esp_err_t get_ret = ESP_FAIL;
    for (int attempt = 0; attempt < 3; attempt++) {
      get_ret = ds3231_get_time(&g_hw.rtc_dev, &rtc_tm);
      if (get_ret == ESP_OK) {
        break;
      }
      vTaskDelay(pdMS_TO_TICKS(100));
    }
    if (get_ret == ESP_OK) {
      int rtc_year = rtc_tm.tm_year + 1900;
      time_t rtc_sec = mktime(&rtc_tm);
      if (rtc_year >= 2024 && rtc_year <= 2099 && rtc_sec >= 1704067200) {
        struct timeval tv = {.tv_sec = rtc_sec, .tv_usec = 0};
        settimeofday(&tv, NULL);
        ESP_LOGI(TAG,
                 "ESP32 system time initialized from DS3231 RTC: "
                 "%04d-%02d-%02d %02d:%02d:%02d",
                 rtc_year, rtc_tm.tm_mon + 1, rtc_tm.tm_mday,
                 rtc_tm.tm_hour, rtc_tm.tm_min, rtc_tm.tm_sec);
      } else {
        ESP_LOGW(TAG,
                 "DS3231 time is invalid/not set yet (%04d-%02d-%02d), waiting "
                 "for WebSocket time sync",
                 rtc_year, rtc_tm.tm_mon + 1, rtc_tm.tm_mday);
      }
    } else {
      ESP_LOGW(TAG, "DS3231 read failed at boot (%s), waiting for WebSocket time sync",
               esp_err_to_name(get_ret));
    }
  }

  power_manager_battery_adc_init(&g_hw);
  system_monitor_start(&g_hw, &g_cpu, &g_lvgl, &g_metrics, &g_telemetry, 5, 0);

  wifi_init_sta();

  const uint32_t ws_stack = 4096;
  g_ws_ctx.ws = &g_ws;
  g_ws_ctx.telemetry = &g_telemetry;
  g_ws_ctx.uart = &g_uart;
  g_ws_ctx.metrics = &g_metrics;
  g_ws_ctx.hw = &g_hw;
  xTaskCreate(WebSocket_Handler, "ws_hdl", ws_stack, &g_ws_ctx, 5, NULL);

  uart_to_node_attach_uplink_queue(g_uart.uplink_queue);
  uart_to_node_attach_ws_state(&g_ws);
  uart_to_node_attach_telemetry(&g_telemetry);
  uart_to_node_start();

  // Mount & khởi chạy SD Storage bất đồng bộ trên task nền ưu tiên thấp
  // để thẻ SD thiếu/lỗi/không đọc được không bao giờ block màn hình hay mạng.
  sd_storage_set_outage_cb(gw_sd_outage_cb, NULL);
  sd_storage_start(&g_ws, gw_sd_replay_send_cb, NULL);

  // Tách rời thời điểm bắt tay mạng để tránh nghẽn mbedTLS và băng thông
  vTaskDelay(pdMS_TO_TICKS(10000));

  vTaskDelete(NULL);
}

