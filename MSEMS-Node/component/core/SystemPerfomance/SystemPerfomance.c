#include "SystemPerfomance.h"
#include "esp_heap_caps.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include <stdlib.h>
#include <string.h>

static uint8_t cpu_history[PERFORMANCE_HISTORY_SIZE];
static uint8_t ram_history[PERFORMANCE_HISTORY_SIZE];
static volatile uint8_t s_latest_cpu_pct = 0;
static volatile uint8_t s_latest_ram_pct = 0;
static SemaphoreHandle_t perf_mutex;

// --- DUMMY TASK TO TEST CPU LOAD ---
// static void DummyHeavyTask(void *pvParameter)
// {
//     while (1) {
//         // Vòng lặp tính toán nặng để chiếm dụng CPU
//         volatile float x = 1.1;
//         for (int i = 0; i < 3000000; i++) {
//             x = x * 1.00001f;
//         }
//         // Nghỉ 10ms để tránh bị Watchdog (TWDT) reset thiết bị do chiếm CPU
//         quá lâu vTaskDelay(pdMS_TO_TICKS(10));
//     }
// }
// -----------------------------------

static void SystemPerformance_Task(void *pvParameter) {
  (void)pvParameter;
  int64_t last_sample_us = 0;
  uint32_t last_idle_time = 0;

  while (1) {
    if (xSemaphoreTake(perf_mutex, portMAX_DELAY) == pdTRUE) {
      // Shift history
      memmove(&cpu_history[0], &cpu_history[1], PERFORMANCE_HISTORY_SIZE - 1);
      memmove(&ram_history[0], &ram_history[1], PERFORMANCE_HISTORY_SIZE - 1);

      // Lock-free / sub-microsecond CPU load from per-core IDLE runtime counters
      // (avoids uxTaskGetSystemState's ~1.5ms kernel-lock stack scan every 1s!)
      int64_t now_us = esp_timer_get_time();
      uint32_t idle_sum = 0;
#if !CONFIG_FREERTOS_UNICORE
      for (BaseType_t core = 0; core < portNUM_PROCESSORS; core++) {
        idle_sum += (uint32_t)ulTaskGetIdleRunTimeCounterForCore(core);
      }
#else
      idle_sum = (uint32_t)ulTaskGetIdleRunTimeCounter();
#endif

      uint8_t cpu_load = 0;
      if (last_sample_us > 0 && now_us > last_sample_us) {
        uint64_t elapsed_total =
            (uint64_t)(now_us - last_sample_us) * (uint64_t)portNUM_PROCESSORS;
        uint32_t diff_idle = idle_sum - last_idle_time;
        if (elapsed_total > 0 && (uint64_t)diff_idle < elapsed_total) {
          cpu_load =
              (uint8_t)(100ULL - (((uint64_t)diff_idle * 100ULL) / elapsed_total));
        }
      }
      last_sample_us = now_us;
      last_idle_time = idle_sum;

      cpu_history[PERFORMANCE_HISTORY_SIZE - 1] = cpu_load;
      s_latest_cpu_pct = cpu_load;

      // RAM Usage
      uint32_t total_heap = heap_caps_get_total_size(MALLOC_CAP_8BIT);
      uint32_t free_heap = esp_get_free_heap_size();
      uint32_t used_heap = (total_heap > free_heap) ? (total_heap - free_heap) : 0;
      uint8_t ram_percent = 0;
      if (total_heap > 0) {
        ram_percent = (uint8_t)((used_heap * 100U) / total_heap);
      }
      ram_history[PERFORMANCE_HISTORY_SIZE - 1] = ram_percent;
      s_latest_ram_pct = ram_percent;

      xSemaphoreGive(perf_mutex);
    }
    vTaskDelay(pdMS_TO_TICKS(1000));
  }
}

void SystemPerformance_Init(void) {
  perf_mutex = xSemaphoreCreateMutex();
  memset(cpu_history, 0, sizeof(cpu_history));
  memset(ram_history, 0, sizeof(ram_history));

  xTaskCreatePinnedToCore(SystemPerformance_Task, "sys_perf", 2048, NULL, 2,
                          NULL, 0);

  // Khởi chạy Dummy Task ở mức ưu tiên 1 (thấp hơn sys_perf nhưng cao hơn IDLE)
  // xTaskCreate(DummyHeavyTask, "dummy_heavy", 2048, NULL, 1, NULL);
}

void SystemPerformance_GetCPUHistory(uint8_t *buffer) {
  if (buffer && xSemaphoreTake(perf_mutex, portMAX_DELAY) == pdTRUE) {
    memcpy(buffer, cpu_history, PERFORMANCE_HISTORY_SIZE);
    xSemaphoreGive(perf_mutex);
  }
}

void SystemPerformance_GetRAMHistory(uint8_t *buffer) {
  if (buffer && xSemaphoreTake(perf_mutex, portMAX_DELAY) == pdTRUE) {
    memcpy(buffer, ram_history, PERFORMANCE_HISTORY_SIZE);
    xSemaphoreGive(perf_mutex);
  }
}

uint8_t SystemPerformance_GetLatestCpuPercent(void) {
  uint8_t v = s_latest_cpu_pct;
  return (v > 100U) ? 100U : v;
}

uint8_t SystemPerformance_GetLatestRamPercent(void) {
  uint8_t v = s_latest_ram_pct;
  if (v == 0U) {
    uint32_t total_heap = heap_caps_get_total_size(MALLOC_CAP_8BIT);
    uint32_t free_heap = esp_get_free_heap_size();
    if (total_heap > 0U && total_heap > free_heap) {
      v = (uint8_t)(((total_heap - free_heap) * 100U) / total_heap);
    }
  }
  return (v > 100U) ? 100U : v;
}
