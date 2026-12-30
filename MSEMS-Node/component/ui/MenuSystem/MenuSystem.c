#include "MenuSystem.h"
#include "ButtonManager.h"
#include "DataManager.h"
#include "FunctionManager.h"
#include "MeshManager.h"
#include "ScreenManager.h"
#include "SensorTypes.h"
#include "StorageManager.h"
#include "TimeManager.h"
#include "WSHandle.h"
#include "WifiManager.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "sdkconfig.h"
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/param.h>

#define TAG_MENU_SYSTEM "MENU_SYSTEM"

static TaskHandle_t s_menu_nav_task_handle = NULL;

void MenuSystem_NotifyEvent(uint32_t event_bits) {
  if (s_menu_nav_task_handle != NULL) {
    xTaskNotify(s_menu_nav_task_handle, event_bits, eSetBits);
  }
}

/**
 * @file MenuSystem.c
 * @brief Static menu trees, dynamic sensor submenus, and navigation task.
 */

#define NUM_INTERFACES 4
#define PORT_DISPLAY_NAME_LEN 28
static const TypeCommunication_t MENU_INTERFACE_ORDER[] = {
    COMMUNICATION_UART,
    COMMUNICATION_I2C,
    COMMUNICATION_SPI,
    COMMUNICATION_PULSE,
};
static const char *MENU_INTERFACE_NAMES[] = {"UART", "I2C", "SPI", "PULSE"};

menu_list_t WiFi_Config_Menu;
DataManager_t *Data;
static const char *port[NUM_PORTS] = {"Port 1", "Port 2", "Port 3"};
static char wifi_manager_label[20] = "Wi-Fi";
static char wifi_sta_label[20] = "Wi-Fi STA";
static char wifi_direct_ap_label[20] = "Direct AP";
static char wifi_sta_local_label[22] = "Local Server";
static char wifi_sta_cloud_label[22] = "Cloud Server";
static char mesh_manager_label[20] = "Mesh";
static char mesh_bind_label[24] = "Unbind Mesh";
static mesh_scanned_gw_t s_scanned_gws[MESH_PAIR_MAX_SCANNED_GWS];
static size_t s_scanned_gw_count = 0;
static char s_scanned_gw_labels[MESH_PAIR_MAX_SCANNED_GWS][24];
static char auto_scan_menu_label[24] = "Auto Scan";
static char auto_scan_on_label[20] = "Turn ON";
static char auto_scan_off_label[20] = "Turn OFF";
static char send_freq_label[24] = "Freq: 1Hz";
static char stress_test_label[24] = "Test: OFF";
static char pps_mode_label[24] = "1PPS: ON";
static char pps_on_label[20] = "Turn ON";
static char pps_off_label[20] = "Turn OFF";

static const uint16_t FREQ_PRESETS_HZ[] = {0,   1,    10,   50,   100,  200,
                                           500, 1000, 2000, 5000, 10000};
static char freq_preset_labels[11][20];
static char wave_select_labels[3][20];

static void menu_auto_scan_enable_cb(void *ctx);
static void menu_auto_scan_disable_cb(void *ctx);
static void menu_select_freq_preset_cb(void *ctx);
static void menu_select_stress_wave_cb(void *ctx);
static void menu_pps_enable_cb(void *ctx);
static void menu_pps_disable_cb(void *ctx);
static void menu_wifi_sta_local_callback(void *ctx);
static void menu_wifi_sta_cloud_callback(void *ctx);
static void menu_wifi_direct_ap_callback(void *ctx);
static void menu_wifi_setup_portal_callback(void *ctx);
static void menu_mesh_node_callback(void *ctx);
static void menu_scan_gateways_callback(void *ctx);
static void menu_select_scanned_gw_cb(void *ctx);
static void menu_unbind_mesh_callback(void *ctx);
static void menu_information_callback(void *ctx);
static void menu_battery_status_callback(void *ctx);
static void menu_actuator_on_callback(void *ctx);
static void menu_actuator_off_callback(void *ctx);
static void menu_select_sensor_callback(void *ctx);
static void menu_reset_all_ports_callback(void *ctx);
static void menu_show_data_sensor_callback(void *ctx);

menu_item_t Auto_Scan_Items[] = {
    {auto_scan_on_label, MENU_ACTION, menu_auto_scan_enable_cb, NULL, NULL},
    {auto_scan_off_label, MENU_ACTION, menu_auto_scan_disable_cb, NULL, NULL},
};

menu_list_t Auto_Scan_Menu = {
    .items = Auto_Scan_Items,
    .count = ARRAY_SIZE(Auto_Scan_Items),
    .object = OBJECT_NONE,
    .parent = NULL,
    .port_index = -1,
};

/* -------------------- Dynamic arrays (per port + interface)
 * -------------------- */
static SelectionParam_t *SensorSelectionByIface[NUM_PORTS][NUM_INTERFACES] = {
    {NULL}};
static menu_item_t *SensorItemsByIface[NUM_PORTS][NUM_INTERFACES] = {{NULL}};
static char port_display_name[NUM_PORTS][PORT_DISPLAY_NAME_LEN];
ShowDataSensorParam_t ShowDataSensorSelection[NUM_PORTS];
static TaskHandle_t s_sensor_display_tasks[NUM_PORTS];

/* -------------------- Menu: Sensors → Port 1/2 → UART/I2C/SPI/PULSE →
 * sensor list -------------------- */
menu_list_t PortInterfaceMenus[NUM_PORTS][NUM_INTERFACES]; /* [port][iface] =
                                                              sensor submenu */
menu_item_t
    PortInterfaceMenuItems[NUM_PORTS]
                          [NUM_INTERFACES]; /* "UART", "I2C", ... per port */
menu_list_t PortMenus[NUM_PORTS];           /* Port 1, 2, 3 menu */

menu_item_t Show_Data_Sensor[] = {{NULL,
                                   MENU_ACTION,
                                   menu_show_data_sensor_callback,
                                   &ShowDataSensorSelection[PORT_1],
                                   NULL,
                                   {0}},
                                  {NULL,
                                   MENU_ACTION,
                                   menu_show_data_sensor_callback,
                                   &ShowDataSensorSelection[PORT_2],
                                   NULL,
                                   {0}},
                                  {NULL,
                                   MENU_ACTION,
                                   menu_show_data_sensor_callback,
                                   &ShowDataSensorSelection[PORT_3],
                                   NULL,
                                   {0}}};

menu_list_t Show_Data_Sensor_Menu = {
    .items = Show_Data_Sensor,
    .count = ARRAY_SIZE(Show_Data_Sensor),
    .parent = NULL,
    .port_index = -1,
};

/* Sensor_Menu_Items: 6 entries = Port 1–3, Auto Scan, Show data sensor, Reset All Ports
 * (filled in init) */
static menu_item_t Sensor_Menu_Items[6];
menu_list_t Sensor_Menu = {
    .items = Sensor_Menu_Items,
    .count = 6,
    .parent = NULL,
    .port_index = -1,
};
const image_t imageNULL = {0};

// Submenu "Wi-Fi STA" (Local Server mDNS / Cloud Server / Setup Portal)
menu_item_t WiFi_Sta_Items[] = {
    {wifi_sta_local_label, MENU_ACTION, menu_wifi_sta_local_callback, NULL, NULL},
    {wifi_sta_cloud_label, MENU_ACTION, menu_wifi_sta_cloud_callback, NULL, NULL},
    {"Setup Portal", MENU_ACTION, menu_wifi_setup_portal_callback, NULL, NULL},
};

menu_list_t WiFi_Sta_Menu = {
    .items = WiFi_Sta_Items,
    .object = OBJECT_NONE,
    .count = ARRAY_SIZE(WiFi_Sta_Items),
    .parent = NULL,
    .port_index = -1,
};

// Submenu "Wi-Fi" (2 clear modes: Wi-Fi STA submenu / Direct AP action)
menu_item_t WiFi_Config_Items[] = {
    {wifi_sta_label, MENU_SUBMENU, NULL, NULL, &WiFi_Sta_Menu},
    {wifi_direct_ap_label, MENU_ACTION, menu_wifi_direct_ap_callback, NULL, NULL},
};

const image_t WiFi_Config_Image = {.image = imageManager,
                                   .width = 19,
                                   .height = 16,
                                   .img_category = IMAGE_CATEGORY_PREVIEW,
                                   .img_index = WIFI_PREVIEW_IMAGE};

const text_t WiFi_Config_Text = {
    .size = 12,
    .text = ManagerText,
};

menu_list_t WiFi_Config_Menu = {
    .items = WiFi_Config_Items,
    .object = OBJECT_NONE,
    .count = ARRAY_SIZE(WiFi_Config_Items),
    .parent = NULL,
    .port_index = -1,
};

const text_t WiFi_Mesh_Text = {
    .size = 12,
    .text = ManagerText,
};

const image_t WiFi_Mesh_Config_Image = {.image = imageManager,
                                        .width = 32,
                                        .height = 32,
                                        .img_category = IMAGE_CATEGORY_PREVIEW,
                                        .img_index = MESH_PREVIEW_IMAGE};

menu_item_t WiFi_MeshConfig_Items[] = {
    {"OK", MENU_ACTION, menu_mesh_node_callback, NULL, NULL},
};

menu_list_t WiFi_Mesh_Config_Menu = {
    .items = WiFi_MeshConfig_Items,
    .text = WiFi_Mesh_Text,
    .image = WiFi_Mesh_Config_Image,
    .object = OBJECT_WIFI_MESH,
    .count = ARRAY_SIZE(WiFi_MeshConfig_Items),
    .parent = NULL,
    .port_index = -1,
};

static menu_item_t Scanned_Gw_Items[MESH_PAIR_MAX_SCANNED_GWS] = {
    {s_scanned_gw_labels[0], MENU_ACTION, menu_select_scanned_gw_cb, (void *)(uintptr_t)0, NULL},
    {s_scanned_gw_labels[1], MENU_ACTION, menu_select_scanned_gw_cb, (void *)(uintptr_t)1, NULL},
    {s_scanned_gw_labels[2], MENU_ACTION, menu_select_scanned_gw_cb, (void *)(uintptr_t)2, NULL},
    {s_scanned_gw_labels[3], MENU_ACTION, menu_select_scanned_gw_cb, (void *)(uintptr_t)3, NULL},
    {s_scanned_gw_labels[4], MENU_ACTION, menu_select_scanned_gw_cb, (void *)(uintptr_t)4, NULL},
    {s_scanned_gw_labels[5], MENU_ACTION, menu_select_scanned_gw_cb, (void *)(uintptr_t)5, NULL},
};

menu_list_t Scanned_Gw_Menu = {
    .items = Scanned_Gw_Items,
    .object = OBJECT_NONE,
    .count = 0,
    .parent = NULL,
    .port_index = -1,
};

// Submenu: Connect WiFi / Join WiFi Mesh / 2-Way Gateway Binding
menu_item_t WiFi_Mode_Items[] = {
    {wifi_manager_label, MENU_SUBMENU, NULL, NULL, &WiFi_Config_Menu,
     WiFi_Config_Image},
    {mesh_manager_label, MENU_SUBMENU, NULL, NULL, &WiFi_Mesh_Config_Menu,
     WiFi_Mesh_Config_Image},
    {"Scan Gateways", MENU_ACTION, menu_scan_gateways_callback, NULL, NULL,
     imageNULL},
    {mesh_bind_label, MENU_ACTION, menu_unbind_mesh_callback, NULL, NULL,
     imageNULL},
};

menu_list_t WiFi_Mode_Menu = {
    .items = WiFi_Mode_Items,
    .object = OBJECT_NONE,
    .count = ARRAY_SIZE(WiFi_Mode_Items),
    .parent = NULL,
    .port_index = -1,
};

// Submenu "Battery Status"
menu_item_t Battery_Status_Items[] = {
    {"OK", MENU_ACTION, NULL, NULL, NULL},
};

const image_t Battery_Status_Image = {
    .image = imageManager,
    .width = 19,
    .height = 16,
};

const text_t Battery_Status_Text = {
    .size = 12,
    .text = ManagerText,
};

menu_list_t Battery_Status_Menu = {
    .items = Battery_Status_Items,
    .text = Battery_Status_Text,
    .image = Battery_Status_Image,
    .object = OBJECT_BATTERY,
    .count = ARRAY_SIZE(Battery_Status_Items),
    .parent = NULL,
    .port_index = -1,
};

/* -------------------- Actuators: board-fixed GPIOs (formerly main/Kconfig)
 * -------------------- */

menu_item_t Actuator_IO1_Port1_Items[] = {
    {"ON", MENU_ACTION, menu_actuator_on_callback, (void *)(uintptr_t)PIN_ACTUATOR_IO1_P1,
     NULL},
    {"OFF", MENU_ACTION, menu_actuator_off_callback,
     (void *)(uintptr_t)PIN_ACTUATOR_IO1_P1, NULL},
};
menu_item_t Actuator_IO3_Port2_Items[] = {
    {"ON", MENU_ACTION, menu_actuator_on_callback, (void *)(uintptr_t)PIN_ACTUATOR_IO3_P2,
     NULL},
    {"OFF", MENU_ACTION, menu_actuator_off_callback,
     (void *)(uintptr_t)PIN_ACTUATOR_IO3_P2, NULL},
};
menu_item_t Actuator_IO1_Port3_Items[] = {
    {"ON", MENU_ACTION, menu_actuator_on_callback, (void *)(uintptr_t)PIN_ACTUATOR_IO1_P3,
     NULL},
    {"OFF", MENU_ACTION, menu_actuator_off_callback,
     (void *)(uintptr_t)PIN_ACTUATOR_IO1_P3, NULL},
};

menu_list_t Actuator_IO1_Port1_Menu = {
    .items = Actuator_IO1_Port1_Items,
    .count = ARRAY_SIZE(Actuator_IO1_Port1_Items),
    .parent = NULL,
    .port_index = -1,
};
menu_list_t Actuator_IO3_Port2_Menu = {
    .items = Actuator_IO3_Port2_Items,
    .count = ARRAY_SIZE(Actuator_IO3_Port2_Items),
    .parent = NULL,
    .port_index = -1,
};
menu_list_t Actuator_IO1_Port3_Menu = {
    .items = Actuator_IO1_Port3_Items,
    .count = ARRAY_SIZE(Actuator_IO1_Port3_Items),
    .parent = NULL,
    .port_index = -1,
};

menu_item_t Actuators_Items[] = {
    {"IO1-Port1", MENU_SUBMENU, NULL, NULL, &Actuator_IO1_Port1_Menu,
     imageNULL},
    {"IO3-Port2", MENU_SUBMENU, NULL, NULL, &Actuator_IO3_Port2_Menu,
     imageNULL},
    {"IO1-Port3", MENU_SUBMENU, NULL, NULL, &Actuator_IO1_Port3_Menu,
     imageNULL},
};

menu_list_t Actuators_Menu = {
    .items = Actuators_Items,
    .count = ARRAY_SIZE(Actuators_Items),
    .parent = NULL,
    .port_index = NUM_PORTS, /* show all three port lines at top of menu */
};

menu_item_t Freq_Select_Items[] = {
    {freq_preset_labels[0], MENU_ACTION, menu_select_freq_preset_cb, (void *)(uintptr_t)0, NULL},
    {freq_preset_labels[1], MENU_ACTION, menu_select_freq_preset_cb, (void *)(uintptr_t)1, NULL},
    {freq_preset_labels[2], MENU_ACTION, menu_select_freq_preset_cb, (void *)(uintptr_t)10, NULL},
    {freq_preset_labels[3], MENU_ACTION, menu_select_freq_preset_cb, (void *)(uintptr_t)50, NULL},
    {freq_preset_labels[4], MENU_ACTION, menu_select_freq_preset_cb, (void *)(uintptr_t)100, NULL},
    {freq_preset_labels[5], MENU_ACTION, menu_select_freq_preset_cb, (void *)(uintptr_t)200, NULL},
    {freq_preset_labels[6], MENU_ACTION, menu_select_freq_preset_cb, (void *)(uintptr_t)500, NULL},
    {freq_preset_labels[7], MENU_ACTION, menu_select_freq_preset_cb, (void *)(uintptr_t)1000, NULL},
    {freq_preset_labels[8], MENU_ACTION, menu_select_freq_preset_cb, (void *)(uintptr_t)2000, NULL},
    {freq_preset_labels[9], MENU_ACTION, menu_select_freq_preset_cb, (void *)(uintptr_t)5000, NULL},
    {freq_preset_labels[10], MENU_ACTION, menu_select_freq_preset_cb, (void *)(uintptr_t)10000, NULL},
};

menu_list_t Freq_Select_Menu = {
    .items = Freq_Select_Items,
    .object = OBJECT_NONE,
    .count = ARRAY_SIZE(Freq_Select_Items),
    .parent = NULL,
    .port_index = -1,
};

menu_item_t Wave_Select_Items[] = {
    {wave_select_labels[0], MENU_ACTION, menu_select_stress_wave_cb, (void *)(uintptr_t)0, NULL},
    {wave_select_labels[1], MENU_ACTION, menu_select_stress_wave_cb, (void *)(uintptr_t)1, NULL},
    {wave_select_labels[2], MENU_ACTION, menu_select_stress_wave_cb, (void *)(uintptr_t)2, NULL},
};

menu_list_t Wave_Select_Menu = {
    .items = Wave_Select_Items,
    .object = OBJECT_NONE,
    .count = ARRAY_SIZE(Wave_Select_Items),
    .parent = NULL,
    .port_index = -1,
};

menu_item_t Pps_Mode_Items[] = {
    {pps_on_label, MENU_ACTION, menu_pps_enable_cb, NULL, NULL},
    {pps_off_label, MENU_ACTION, menu_pps_disable_cb, NULL, NULL},
};

menu_list_t Pps_Mode_Menu = {
    .items = Pps_Mode_Items,
    .object = OBJECT_NONE,
    .count = ARRAY_SIZE(Pps_Mode_Items),
    .parent = NULL,
    .port_index = -1,
};

menu_item_t Application_Items[] = {
    {send_freq_label, MENU_SUBMENU, NULL, NULL, &Freq_Select_Menu},
    {stress_test_label, MENU_SUBMENU, NULL, NULL, &Wave_Select_Menu},
    {pps_mode_label, MENU_SUBMENU, NULL, NULL, &Pps_Mode_Menu},
};

menu_list_t Application_Menu = {
    .items = Application_Items,
    .object = OBJECT_NONE,
    .count = ARRAY_SIZE(Application_Items),
    .parent = NULL,
    .port_index = -1,
};

// Root Menu

const image_t NetworkConfig = {
    .image = imageManager,
    .img_category = IMAGE_CATEGORY_PREVIEW,
    .img_index = NETWORK_CONFIG_IMAGE,
    .width = 37,
    .height = 32,
};
const image_t Sensors = {
    .image = imageManager,
    .img_category = IMAGE_CATEGORY_PREVIEW,
    .img_index = SENSOR_IMAGE,
    .width = 35,
    .height = 34,
};

const image_t Actuators = {
    .image = imageManager,
    .img_category = IMAGE_CATEGORY_PREVIEW,
    .img_index = ACTUATOR_IMAGE,
    .width = 36,
    .height = 45,
};

const image_t Battery = {
    .image = imageManager,
    .img_category = IMAGE_CATEGORY_PREVIEW,
    .img_index = BATTERY_IMAGE,
    .width = 24,
    .height = 16,
};

const image_t Information = {
    .image = imageManager,
    .img_category = IMAGE_CATEGORY_PREVIEW,
    .img_index = INFORMATION_IMAGE,
    .width = 35,
    .height = 35,
};

const image_t Application_Image = {
    .image = imageManager,
    .img_category = IMAGE_CATEGORY_PREVIEW,
    .img_index = APPLICATION_IMAGE,
    .width = 35,
    .height = 35,
};

menu_item_t Root_Items[] = {
    {"NetworkCfg", MENU_SUBMENU, NULL, NULL, &WiFi_Mode_Menu, NetworkConfig},
    {"Sensors", MENU_SUBMENU, NULL, NULL, &Sensor_Menu, Sensors},
    {"Application", MENU_SUBMENU, NULL, NULL, &Application_Menu,
     Application_Image},
    {"Actuators", MENU_SUBMENU, NULL, NULL, &Actuators_Menu, Actuators},
    {"Battery", MENU_SUBMENU, NULL, NULL, &Battery_Status_Menu, Battery},
    {"Information", MENU_ACTION, menu_information_callback, NULL, NULL,
     Information},
};

menu_list_t Root_Menu = {
    .items = Root_Items,
    .text = {NULL, 0},
    .image = {NULL, 0, 0},
    .object = OBJECT_NONE,
    .count = ARRAY_SIZE(Root_Items),
    .parent = NULL,
    .port_index = -1,
};

// Link parent pointers for submenus
__attribute__((constructor)) static void link_menus(void) {
  Sensor_Menu.parent = &Root_Menu;
  WiFi_Mode_Menu.parent = &Root_Menu;
  Application_Menu.parent = &Root_Menu;
  WiFi_Config_Menu.parent = &WiFi_Mode_Menu;
  WiFi_Sta_Menu.parent = &WiFi_Config_Menu;
  WiFi_Mesh_Config_Menu.parent = &WiFi_Mode_Menu;
  Scanned_Gw_Menu.parent = &WiFi_Mode_Menu;
  Battery_Status_Menu.parent = &Root_Menu;
  Actuators_Menu.parent = &Root_Menu;
  Actuator_IO1_Port1_Menu.parent = &Actuators_Menu;
  Actuator_IO3_Port2_Menu.parent = &Actuators_Menu;
  Actuator_IO1_Port3_Menu.parent = &Actuators_Menu;
  Show_Data_Sensor_Menu.parent = &Sensor_Menu;
  Auto_Scan_Menu.parent = &Sensor_Menu;
  Freq_Select_Menu.parent = &Application_Menu;
  Wave_Select_Menu.parent = &Application_Menu;
  Pps_Mode_Menu.parent = &Application_Menu;
  for (int p = 0; p < NUM_PORTS; p++) {
    PortMenus[p].parent = &Sensor_Menu;
    for (int i = 0; i < NUM_INTERFACES; i++) {
      PortInterfaceMenus[p][i].parent = &PortMenus[p];
    }
  }
}

/* -------------------- Menu Functions -------------------- */

/**
 * @brief Build Sensors menu: Port 1/2 → UART/I2C/SPI/PULSE → sensor lists.
 */
static void init_sensor_interface_port_menu_items(DataManager_t *data) {
  for (PortId_t port = PORT_1; port < NUM_PORTS; port++) {
    for (int i = 0; i < NUM_INTERFACES; i++) {
      TypeCommunication_t iface = MENU_INTERFACE_ORDER[i];
      size_t count = FunctionManager_GetSensorCountByInterface(iface);

      if (SensorSelectionByIface[port][i]) {
        free(SensorSelectionByIface[port][i]);
        SensorSelectionByIface[port][i] = NULL;
      }
      if (SensorItemsByIface[port][i]) {
        free(SensorItemsByIface[port][i]);
        SensorItemsByIface[port][i] = NULL;
      }

      if (count == 0) {
        PortInterfaceMenus[port][i].items = NULL;
        PortInterfaceMenus[port][i].count = 0;
        PortInterfaceMenus[port][i].parent = &PortMenus[port];
        PortInterfaceMenus[port][i].port_index = -1;
        continue;
      }

      SensorSelectionByIface[port][i] =
          (SelectionParam_t *)malloc(count * sizeof(SelectionParam_t));
      SensorItemsByIface[port][i] =
          (menu_item_t *)malloc(count * sizeof(menu_item_t));
      if (!SensorSelectionByIface[port][i] || !SensorItemsByIface[port][i]) {
        ESP_LOGE(TAG_MENU_SYSTEM, "Failed to allocate for port %d interface %d",
                 (int)port, i);
        free(SensorSelectionByIface[port][i]);
        free(SensorItemsByIface[port][i]);
        SensorSelectionByIface[port][i] = NULL;
        SensorItemsByIface[port][i] = NULL;
        PortInterfaceMenus[port][i].items = NULL;
        PortInterfaceMenus[port][i].count = 0;
        continue;
      }

      for (size_t k = 0; k < count; k++) {
        sensor_descriptor_t descriptor = {0};
        if (FunctionManager_GetSensorDescriptorAtInterface(
                iface, k, &descriptor) != MRS_OK) {
          continue;
        }
        SensorSelectionByIface[port][i][k] = (SelectionParam_t){
            .data = data,
            .port = port,
            .sensor = descriptor.type,
        };
        SensorItemsByIface[port][i][k] = (menu_item_t){
            .name = descriptor.name,
            .type = MENU_ACTION,
            .callback = menu_select_sensor_callback,
            .ctx = &SensorSelectionByIface[port][i][k],
            .children = NULL,
        };
      }

      PortInterfaceMenus[port][i].items = SensorItemsByIface[port][i];
      PortInterfaceMenus[port][i].count = count;
      PortInterfaceMenus[port][i].parent = &PortMenus[port];
      PortInterfaceMenus[port][i].port_index = -1;
    }

    for (int i = 0; i < NUM_INTERFACES; i++) {
      PortInterfaceMenuItems[port][i] = (menu_item_t){
          .name = MENU_INTERFACE_NAMES[i],
          .type = MENU_SUBMENU,
          .callback = NULL,
          .ctx = NULL,
          .children = &PortInterfaceMenus[port][i],
      };
    }
    PortMenus[port].items = PortInterfaceMenuItems[port];
    PortMenus[port].count = NUM_INTERFACES;
    PortMenus[port].parent = &Sensor_Menu;
    PortMenus[port].port_index =
        (int8_t)port; /* Port 1/2/3 row shows selected sensor name */
  }

  Sensor_Menu_Items[0] = (menu_item_t){
      .name = "Port 1",
      .type = MENU_SUBMENU,
      .callback = NULL,
      .ctx = NULL,
      .children = &PortMenus[PORT_1],
  };
  Sensor_Menu_Items[1] = (menu_item_t){
      .name = "Port 2",
      .type = MENU_SUBMENU,
      .callback = NULL,
      .ctx = NULL,
      .children = &PortMenus[PORT_2],
  };
  Sensor_Menu_Items[2] = (menu_item_t){
      .name = "Port 3",
      .type = MENU_SUBMENU,
      .callback = NULL,
      .ctx = NULL,
      .children = &PortMenus[PORT_3],
  };
  Sensor_Menu_Items[3] = (menu_item_t){
      .name = auto_scan_menu_label,
      .type = MENU_SUBMENU,
      .callback = NULL,
      .ctx = NULL,
      .children = &Auto_Scan_Menu,
  };
  Sensor_Menu_Items[4] = (menu_item_t){
      .name = "Show Data",
      .type = MENU_SUBMENU,
      .callback = NULL,
      .ctx = NULL,
      .children = &Show_Data_Sensor_Menu,
  };
  Sensor_Menu_Items[5] = (menu_item_t){
      .name = "RS All Ports",
      .type = MENU_ACTION,
      .callback = menu_reset_all_ports_callback,
      .ctx = NULL, /* Data assigned in MenuSystemInit */
      .children = NULL,
  };
}

static void init_show_data_sensor_selection(DataManager_t *data) {
  for (PortId_t port = PORT_1; port < NUM_PORTS; port++) {
    ShowDataSensorSelection[port] = (ShowDataSensorParam_t){
        .data = data, .port = port, .ShowDataScreen = false};
  }
}

/** Refresh Sensor_Menu_Items[0..2] labels: "Port X" or "Port X - sensor name"
 * from data->selectedSensor. */
static void update_port_names(DataManager_t *data) {
  if (data == NULL) {
    return;
  }
  for (int i = 0; i < NUM_PORTS; i++) {
    SensorType_t assigned = SENSOR_NONE;
    if (FunctionManager_GetAssignedSensor((PortId_t)i, &assigned) != MRS_OK) {
      assigned = SENSOR_NONE;
    }
    if (assigned == SENSOR_NONE || assigned < 0) {
      snprintf(port_display_name[i], PORT_DISPLAY_NAME_LEN, "Port %d", i + 1);
    } else {
      snprintf(port_display_name[i], PORT_DISPLAY_NAME_LEN, "Port %d - %s",
               i + 1,
               FunctionManager_GetSensorName(assigned));
    }
    Sensor_Menu_Items[i].name = port_display_name[i];
  }
}

/** Return to Sensors menu; highlight selected_index (0=Port1, 1=Port2,
 * 2=Port3). */
static void go_to_sensor_menu(DataManager_t *data, int8_t selected_index) {
  if (data == NULL) {
    return;
  }
  data->screen.current = &Sensor_Menu;
  if (selected_index < 0) {
    selected_index = 0;
  }
  if (selected_index >= Sensor_Menu.count) {
    selected_index = Sensor_Menu.count - 1;
  }
  data->screen.selected = selected_index;
  data->screen.is_menu_active = true;
}

static void menu_on_sensor_selected(DataManager_t *data, int port) {
  update_port_names(data);
  go_to_sensor_menu(data, (int8_t)port);
}



static void update_network_menu_names(void) {
  InternetManagerStatus_t status = {0};
  system_err_t result = FunctionManager_GetNetworkStatus(&status);
  bool sta_active =
      result == MRS_OK && status.mode == INTERNET_MODE_WIFI_STA;
  bool ap_active =
      result == MRS_OK && status.mode == INTERNET_MODE_WIFI_DIRECT_AP;
  bool wifi_active = sta_active || ap_active;
  bool mesh_active =
      result == MRS_OK && status.mode == INTERNET_MODE_MESH;

  snprintf(wifi_manager_label, sizeof(wifi_manager_label), "Wi-Fi %s",
           wifi_active ? "(v)" : "");
  snprintf(wifi_sta_label, sizeof(wifi_sta_label), "Wi-Fi STA %s",
           sta_active ? "(v)" : "");
  snprintf(wifi_direct_ap_label, sizeof(wifi_direct_ap_label), "Direct AP %s",
           ap_active ? "(v)" : "");

  ws_handle_target_t ws_t = WSHandle_GetTarget();
  snprintf(wifi_sta_local_label, sizeof(wifi_sta_local_label), "Local %s",
           (sta_active && ws_t == WS_HANDLE_TARGET_LOCAL) ? "(v)" : "(mDNS)");
  snprintf(wifi_sta_cloud_label, sizeof(wifi_sta_cloud_label), "Cloud %s",
           (sta_active && ws_t == WS_HANDLE_TARGET_SERVER) ? "(v)" : "(WSS)");

  snprintf(mesh_manager_label, sizeof(mesh_manager_label), "Mesh %s",
           mesh_active ? "(v)" : "");
  snprintf(mesh_bind_label, sizeof(mesh_bind_label), "%s",
           MeshManager_IsNodeBound() ? "Unbind (Bound)" : "Unbound (Scan)");
  WiFi_Mode_Items[0].name = wifi_manager_label;
  WiFi_Mode_Items[1].name = mesh_manager_label;
  WiFi_Mode_Items[3].name = mesh_bind_label;
  WiFi_Config_Items[0].name = wifi_sta_label;
  WiFi_Config_Items[1].name = wifi_direct_ap_label;
  WiFi_Sta_Items[0].name = wifi_sta_local_label;
  WiFi_Sta_Items[1].name = wifi_sta_cloud_label;
}

static void update_auto_scan_menu_names(void) {
  bool enabled = FunctionManager_IsAutoScanEnabled();
  snprintf(auto_scan_menu_label, sizeof(auto_scan_menu_label), "Auto Scan %s",
           enabled ? "(v)" : "");
  snprintf(auto_scan_on_label, sizeof(auto_scan_on_label), "Turn ON %s",
           enabled ? "(v)" : "");
  snprintf(auto_scan_off_label, sizeof(auto_scan_off_label), "Turn OFF %s",
           !enabled ? "(v)" : "");
  Sensor_Menu_Items[3].name = auto_scan_menu_label;
  Auto_Scan_Items[0].name = auto_scan_on_label;
  Auto_Scan_Items[1].name = auto_scan_off_label;
}

static void update_sampling_mode_menu_names(void) {
  uint16_t freq_hz = FunctionManager_GetSendFreqHz();
  uint8_t wave = FunctionManager_GetStressWave();
  const char *wave_short = (wave == 2U) ? "SIN" : (wave == 1U ? "TRI" : "OFF");

  snprintf(send_freq_label, sizeof(send_freq_label), "Freq: %uHz",
           (unsigned)freq_hz);
  snprintf(stress_test_label, sizeof(stress_test_label), "Test: %s",
           wave_short);

  bool pps_en = TimeManager_IsPpsEnabled();
  time_pps_state_t pps_st = TimeManager_GetPpsState();
  const char *pps_short = "OFF";
  if (pps_en) {
    if (pps_st == TIME_PPS_STATE_ACTIVE) {
      pps_short = "LOCK";
    } else if (pps_st == TIME_PPS_STATE_DETECTING) {
      pps_short = "SCAN";
    } else if (pps_st == TIME_PPS_STATE_UNAVAILABLE) {
      pps_short = "N/A";
    } else {
      pps_short = "ON";
    }
  }
  snprintf(pps_mode_label, sizeof(pps_mode_label), "1PPS: %s", pps_short);
  snprintf(pps_on_label, sizeof(pps_on_label), "Turn ON %s",
           pps_en ? "(v)" : "");
  snprintf(pps_off_label, sizeof(pps_off_label), "Turn OFF %s",
           !pps_en ? "(v)" : "");

  Application_Items[0].name = send_freq_label;
  Application_Items[1].name = stress_test_label;
  Application_Items[2].name = pps_mode_label;
  Pps_Mode_Items[0].name = pps_on_label;
  Pps_Mode_Items[1].name = pps_off_label;

  for (size_t i = 0; i < ARRAY_SIZE(FREQ_PRESETS_HZ); i++) {
    uint16_t p = FREQ_PRESETS_HZ[i];
    if (p == 0) {
      snprintf(freq_preset_labels[i], sizeof(freq_preset_labels[i]),
               "0Hz Stop %s", (freq_hz == 0) ? "(v)" : "");
    } else {
      snprintf(freq_preset_labels[i], sizeof(freq_preset_labels[i]),
               "%u Hz %s", (unsigned)p, (freq_hz == p) ? "(v)" : "");
    }
    Freq_Select_Items[i].name = freq_preset_labels[i];
  }

  snprintf(wave_select_labels[0], sizeof(wave_select_labels[0]), "OFF %s",
           (wave == 0U) ? "(v)" : "");
  snprintf(wave_select_labels[1], sizeof(wave_select_labels[1]), "Triangle %s",
           (wave == 1U) ? "(v)" : "");
  snprintf(wave_select_labels[2], sizeof(wave_select_labels[2]), "Sine %s",
           (wave == 2U) ? "(v)" : "");
  Wave_Select_Items[0].name = wave_select_labels[0];
  Wave_Select_Items[1].name = wave_select_labels[1];
  Wave_Select_Items[2].name = wave_select_labels[2];
}

static void menu_select_freq_preset_cb(void *ctx) {
  uint16_t target_hz = (uint16_t)(uintptr_t)ctx;
  (void)FunctionManager_SetSendFreqHz(target_hz);
  update_sampling_mode_menu_names();
}

static void menu_select_stress_wave_cb(void *ctx) {
  uint8_t wave = (uint8_t)(uintptr_t)ctx;
  (void)FunctionManager_SetStressWave(wave);
  update_sampling_mode_menu_names();
}

static void menu_pps_enable_cb(void *ctx) {
  (void)ctx;
  (void)TimeManager_SetPpsEnabled(true);
  update_sampling_mode_menu_names();
}

static void menu_pps_disable_cb(void *ctx) {
  (void)ctx;
  (void)TimeManager_SetPpsEnabled(false);
  update_sampling_mode_menu_names();
}

static void show_operation_error(system_err_t error) {
  if (error == MRS_OK) {
    return;
  }
  ESP_LOGW(TAG_MENU_SYSTEM, "Operation failed: %s",
           system_err_to_name(error));
  (void)ScreenShowMessage(MESSAGE_SENSOR_NOT_INITIALIZED);
}

static void activate_wifi_sta_target(DataManager_t *data,
                                     ws_handle_target_t target) {
  if (data == NULL) {
    return;
  }
  (void)WSHandle_SelectTarget(target);

  InternetManagerStatus_t st = {0};
  bool already_sta = (FunctionManager_GetNetworkStatus(&st) == MRS_OK &&
                      st.mode == INTERNET_MODE_WIFI_STA);
  if (!already_sta) {
    system_err_t result = FunctionManager_RequestWifiSta();
    if (result != MRS_OK) {
      show_operation_error(result);
      return;
    }
  }

  update_network_menu_names();
  const bool is_cloud = (target == WS_HANDLE_TARGET_SERVER);
  const char *lines[] = {
      is_cloud ? " WI-FI STA CLOUD" : " WI-FI STA LOCAL",
      "----------------",
      is_cloud ? "msems.click/ws  " : "systemmsems.loc ",
      already_sta ? "Reconnecting WS." : "Saved! Booting..",
  };
  ScreenManager_SetSuspended(true);
  (void)ScreenShowInformation(lines, 4);
  vTaskDelay(pdMS_TO_TICKS(1600));
  ScreenManager_SetSuspended(false);
  data->screen.is_menu_active = false;
  data->screen.is_dashboard_active = true;
}

static void menu_wifi_sta_local_callback(void *ctx) {
  activate_wifi_sta_target((DataManager_t *)ctx, WS_HANDLE_TARGET_LOCAL);
}

static void menu_wifi_sta_cloud_callback(void *ctx) {
  activate_wifi_sta_target((DataManager_t *)ctx, WS_HANDLE_TARGET_SERVER);
}

static void menu_wifi_direct_ap_callback(void *ctx) {
  DataManager_t *data = (DataManager_t *)ctx;
  if (data == NULL) {
    return;
  }
  system_err_t result = FunctionManager_RequestWifiDirectAp();
  if (result != MRS_OK) {
    show_operation_error(result);
    return;
  }
  char ssid_line[24];
  snprintf(ssid_line, sizeof(ssid_line), "%.16s", wifi_manager_get_ap_ssid());
  const char *lines[] = {
      "   DIRECT AP    ",
      ssid_line,
      "Pass: 12345678  ",
      "192.168.4.1/ws  ",
  };
  ScreenManager_SetSuspended(true);
  (void)ScreenShowInformation(lines, 4);
  vTaskDelay(pdMS_TO_TICKS(2400));
  ScreenManager_SetSuspended(false);
  data->screen.is_menu_active = false;
  data->screen.is_dashboard_active = true;
}

static void menu_wifi_setup_portal_callback(void *ctx) {
  DataManager_t *data = (DataManager_t *)ctx;
  if (data == NULL) {
    return;
  }
  system_err_t result = FunctionManager_RequestWifiSetupPortal();
  if (result != MRS_OK) {
    show_operation_error(result);
    return;
  }
  char ssid_line[24];
  snprintf(ssid_line, sizeof(ssid_line), "%.16s", wifi_manager_get_ap_ssid());
  const char *lines[] = {
      "  SETUP PORTAL  ",
      ssid_line,
      "Pass: 12345678  ",
      "http:192.168.4.1",
  };
  ScreenManager_SetSuspended(true);
  (void)ScreenShowInformation(lines, 4);
  vTaskDelay(pdMS_TO_TICKS(2400));
  ScreenManager_SetSuspended(false);
  data->screen.is_menu_active = false;
  data->screen.is_dashboard_active = true;
}

static void menu_mesh_node_callback(void *ctx) {
  DataManager_t *data = (DataManager_t *)ctx;
  if (data == NULL) {
    return;
  }
  system_err_t result =
      FunctionManager_RequestMeshRole(MESH_ROLE_NODE);
  if (result != MRS_OK) {
    show_operation_error(result);
    return;
  }
  data->screen.is_menu_active = false;
  data->screen.is_dashboard_active = true;
}

static void menu_scan_gateways_callback(void *ctx) {
  DataManager_t *data = (DataManager_t *)ctx;
  if (data == NULL) {
    return;
  }
  const char *scanning_lines[] = {
      " SCAN GATEWAYS  ",
      "----------------",
      "Scanning MSMS_* ",
      "Please wait...  ",
  };
  ScreenManager_SetSuspended(true);
  (void)ScreenShowInformation(scanning_lines, 4);

  size_t count = 0;
  esp_err_t err = MeshManager_ScanGateways(s_scanned_gws, MESH_PAIR_MAX_SCANNED_GWS, &count);
  s_scanned_gw_count = count;

  if (err != ESP_OK || count == 0) {
    const char *empty_lines[] = {
        " SCAN GATEWAYS  ",
        "----------------",
        "No Gateway Found",
        "Check Root Power",
    };
    (void)ScreenShowInformation(empty_lines, 4);
    vTaskDelay(pdMS_TO_TICKS(1800));
    ScreenManager_SetSuspended(false);
    data->screen.is_menu_active = true;
    return;
  }

  for (size_t i = 0; i < count; i++) {
    /* Compact label fits 128px OLED: e.g. "MSMS_0A -52dB" */
    snprintf(s_scanned_gw_labels[i], sizeof(s_scanned_gw_labels[i]),
             "%.11s %ddB", s_scanned_gws[i].ssid, (int)s_scanned_gws[i].rssi);
    Scanned_Gw_Items[i].name = s_scanned_gw_labels[i];
  }
  Scanned_Gw_Menu.count = count;

  ScreenManager_SetSuspended(false);
  data->screen.current = &Scanned_Gw_Menu;
  data->screen.selected = 0;
  data->screen.prev_selected = 0;
  data->screen.is_menu_active = true;
}

static void menu_select_scanned_gw_cb(void *ctx) {
  size_t idx = (size_t)(uintptr_t)ctx;
  if (Data == NULL || idx >= s_scanned_gw_count) {
    return;
  }
  const mesh_scanned_gw_t *gw = &s_scanned_gws[idx];
  (void)MeshManager_RequestJoinGateway(gw);

  char line_ssid[24];
  snprintf(line_ssid, sizeof(line_ssid), "%.16s", gw->ssid);
  const char *join_lines[] = {
      "  JOIN REQUEST  ",
      line_ssid,
      "Open Pairing 60s",
      "or Bind on Web! ",
  };
  ScreenManager_SetSuspended(true);
  (void)ScreenShowInformation(join_lines, 4);
  vTaskDelay(pdMS_TO_TICKS(2200));
  ScreenManager_SetSuspended(false);

  update_network_menu_names();
  Data->screen.current = &WiFi_Mode_Menu;
  Data->screen.selected = 0;
  Data->screen.is_menu_active = true;
}

static void menu_unbind_mesh_callback(void *ctx) {
  DataManager_t *data = (DataManager_t *)ctx;
  if (data == NULL) {
    return;
  }
  if (!MeshManager_IsNodeBound()) {
    const char *info_lines[] = {
        "  UNBOUND MODE  ",
        "----------------",
        "Broadcasting... ",
        "Bind on Web/OLED",
    };
    ScreenManager_SetSuspended(true);
    (void)ScreenShowInformation(info_lines, 4);
    vTaskDelay(pdMS_TO_TICKS(1800));
    ScreenManager_SetSuspended(false);
    data->screen.is_menu_active = true;
    return;
  }

  const char *unbind_lines[] = {
      "  UNBIND MESH   ",
      "----------------",
      "Clearing NVS... ",
      "Rebooting Node! ",
  };
  ScreenManager_SetSuspended(true);
  (void)ScreenShowInformation(unbind_lines, 4);
  MeshManager_UnbindAndReboot(500);
}

static void menu_information_callback(void *ctx) {
  DataManager_t *data = (DataManager_t *)ctx;
  if (data == NULL) {
    return;
  }
  static const char *lines[] = {
      "MSMS Project",
      "Multi-sensor module",
      "Multi-interface sensors",
      "Author: MrKoi",
  };
  data->screen.is_menu_active = false;
  (void)ScreenShowInformation(lines, ARRAY_SIZE(lines));
  vTaskDelay(pdMS_TO_TICKS(4000));
  data->screen.is_menu_active = true;
}

static void menu_battery_status_callback(void *ctx) {
  DataManager_t *data = (DataManager_t *)ctx;
  if (data == NULL) {
    return;
  }
  show_operation_error(FunctionManager_RefreshBatteryInfo());
  data->screen.is_menu_active = true;
}

static void menu_actuator_set(void *ctx, bool enabled) {
  int gpio_num = (int)(uintptr_t)ctx;
  show_operation_error(
      FunctionManager_SetActuator(gpio_num, enabled));
}

static void menu_actuator_on_callback(void *ctx) {
  menu_actuator_set(ctx, true);
}

static void menu_actuator_off_callback(void *ctx) {
  menu_actuator_set(ctx, false);
}

static void menu_select_sensor_callback(void *ctx) {
  SelectionParam_t *parameter = (SelectionParam_t *)ctx;
  if (parameter == NULL || parameter->data == NULL) {
    return;
  }
  system_err_t result = FunctionManager_AssignSensor(parameter->port,
                                                     parameter->sensor);
  if (result != MRS_OK) {
    parameter->data->screen.is_menu_active = false;
    show_operation_error(result);
    vTaskDelay(pdMS_TO_TICKS(1000));
    parameter->data->screen.is_menu_active = true;
  }
}

static void menu_reset_all_ports_callback(void *ctx) {
  DataManager_t *data = (DataManager_t *)ctx;
  if (data == NULL) {
    return;
  }
  for (PortId_t port_id = PORT_1; port_id < NUM_PORTS; port_id++) {
    ShowDataSensorSelection[port_id].ShowDataScreen = false;
  }
  show_operation_error(FunctionManager_ResetAllSensorPorts());
  update_port_names(data);
  data->screen.is_menu_active = true;
}

static void menu_sensor_display_task(void *parameter) {
  ShowDataSensorParam_t *selection = (ShowDataSensorParam_t *)parameter;
  PortId_t port_id = selection->port;

  while (selection->ShowDataScreen) {
    SensorType_t type = SENSOR_NONE;
    SensorData_t snapshot = {0};
    system_err_t result = FunctionManager_GetSensorSnapshot(
        port_id, &type, &snapshot);
    sensor_descriptor_t descriptor = {0};
    if (result == MRS_OK &&
        FunctionManager_GetSensorDescriptor(type, &descriptor) == MRS_OK) {
      selection->data->screen.is_menu_active = false;
      (void)ScreenShowDataSensor(descriptor.description, snapshot.data_fl,
                                 descriptor.unit, descriptor.unit_count);
    }
    vTaskDelay(pdMS_TO_TICKS(1000));
  }

  s_sensor_display_tasks[port_id] = NULL;
  vTaskDelete(NULL);
}

static void menu_show_data_sensor_callback(void *ctx) {
  ShowDataSensorParam_t *selection = (ShowDataSensorParam_t *)ctx;
  if (selection == NULL || selection->data == NULL ||
      selection->port < PORT_1 || selection->port >= NUM_PORTS) {
    return;
  }
  selection->ShowDataScreen = true;
  if (s_sensor_display_tasks[selection->port] == NULL) {
    if (xTaskCreatePinnedToCore(menu_sensor_display_task, "sensor_display",
                                4096, selection, 3,
                                &s_sensor_display_tasks[selection->port],
                                0) != pdPASS) {
      selection->ShowDataScreen = false;
      show_operation_error(MRS_ERR_FUNCTIONMANAGER_TASK_FAILED);
    }
  }
}

static void menu_auto_scan_enable_cb(void *ctx) {
  DataManager_t *data = (DataManager_t *)ctx;
  if (data == NULL) return;

  if (!FunctionManager_IsSensorScanAllowed()) {
    const char *root_lines[] = {
        "   AUTO SCAN    ",
        "----------------",
        "   ROOT NODE    ",
        " Scan Disabled! ",
    };
    ScreenManager_SetSuspended(true);
    ScreenShowInformation(root_lines, 4);
    vTaskDelay(pdMS_TO_TICKS(1800));
    ScreenManager_SetSuspended(false);
    data->screen.is_menu_active = true;
    return;
  }

  FunctionManager_SetAutoScanEnabled(true);
  FunctionManager_TriggerSensorScan();
  data->objectInfo.auto_scan_enabled = true;
  update_auto_scan_menu_names();
  data->screen.is_menu_active = true;
}

static void menu_auto_scan_disable_cb(void *ctx) {
  DataManager_t *data = (DataManager_t *)ctx;
  if (data == NULL) return;

  FunctionManager_SetAutoScanEnabled(false);
  data->objectInfo.auto_scan_enabled = false;
  update_auto_scan_menu_names();
  data->screen.is_menu_active = true;
}

/**
 * @brief Wire all menus, dynamic sensor submenus, and callbacks into
 * DataManager.
 */
void MenuSystemInit(DataManager_t *data) {
  FunctionManager_SetUiNotifier(MenuSystem_NotifyEvent);
  Data = data;
  Data->screen.current = &Root_Menu;
  Data->screen.selected = 3;
  Data->screen.prev_selected = 3;
  Data->screen.is_menu_active = false;
  Data->screen.is_dashboard_active = true;
  Data->MenuReturn[0] = &WiFi_Config_Menu;
  Data->MenuReturn[1] = &Battery_Status_Menu;
  Data->MenuReturn[2] = &WiFi_Mesh_Config_Menu;
  init_sensor_interface_port_menu_items(Data);
  init_show_data_sensor_selection(Data);

  Show_Data_Sensor[0].name = port[0];
  Show_Data_Sensor[1].name = port[1];
  Show_Data_Sensor[2].name = port[2];

  WiFi_Config_Items[1].ctx = Data; /* Direct AP */
  WiFi_Sta_Items[0].ctx = Data;    /* Wi-Fi STA -> Local (mDNS) */
  WiFi_Sta_Items[1].ctx = Data;    /* Wi-Fi STA -> Cloud (WSS) */
  WiFi_Sta_Items[2].ctx = Data;    /* Wi-Fi STA -> Setup Portal */
  WiFi_MeshConfig_Items[0].ctx = Data; /* Join as Node */
  WiFi_Mode_Items[1].ctx = Data;       /* Join WiFi Mesh submenu */
  WiFi_Mode_Items[2].ctx = Data;       /* Scan Gateways */
  WiFi_Mode_Items[3].ctx = Data;       /* Unbind Mesh */
  Battery_Status_Items[0].ctx = Data;
  Auto_Scan_Items[0].ctx = Data;
  Auto_Scan_Items[1].ctx = Data;
  Sensor_Menu_Items[4].ctx = Data; /* Show data sensor */
  Sensor_Menu_Items[5].ctx = Data; /* Reset All Ports */

  update_port_names(Data); /* default "Port 1", "Port 2", "Port 3" */
  update_network_menu_names();
  update_auto_scan_menu_names();
  update_sampling_mode_menu_names();
  Data->on_sensor_selected = menu_on_sensor_selected;


  // Battery Status item callback in root menu (now index 4)
  Root_Items[4].callback = menu_battery_status_callback;
  Root_Items[4].ctx = Data;
  // Information callback needs Data to redraw menu after info screen (now index
  // 5)
  Root_Items[5].ctx = Data;
}

/* -------------------- Navigation Task -------------------- */
/**
 * @brief Poll ADC keys, update selection, invoke menu callbacks, redraw OLED.
 */
void MenuNavigation_Task(void *pvParameter) {
  s_menu_nav_task_handle = xTaskGetCurrentTaskHandle();
  DataManager_t *data = (DataManager_t *)pvParameter;

  data->screen.current = &Root_Menu;
  data->screen.selected = 0;
  data->screen.prev_selected = 0;
  for (int p = 0; p < NUM_PORTS; p++) {
    SensorType_t assigned = SENSOR_NONE;
    if (FunctionManager_GetAssignedSensor((PortId_t)p, &assigned) != MRS_OK) {
      assigned = SENSOR_NONE;
    }
    data->objectInfo.selectedSensorName[p] =
        FunctionManager_GetSensorName(assigned);
  }
  data->screen.is_menu_active = true;

  uint32_t last_interaction_time = xTaskGetTickCount();
  TickType_t last_label_sync_tick = 0;
  /* SD Safe Eject OLED modal state: 0=inactive, 1=confirm_unmount, 2=unmounted_wait, 3=result */
  uint8_t sd_eject_modal = 0;

  while (1) {
    /* Sample hardware buttons first at strict 10ms cadence with zero blocking */
    button_type_t btn = ReadButtonStatus();

    /* Hold BACK >= 3s anywhere (outside OTA) opens SD Safe Eject / Remount modal */
    if (btn == BTN_BACK_LONG && sd_eject_modal == 0) {
      last_interaction_time = xTaskGetTickCount();
      ScreenManager_SetSuspended(true);
      sd_storage_status_t st;
      StorageManager_GetStatus(&st);
      if (st.mounted) {
        char cap_line[24];
        snprintf(cap_line, sizeof(cap_line), "Free: %luMB (%u%%)",
                 (unsigned long)(st.free_kb / 1024U),
                 (unsigned)(100U - st.used_pct));
        sd_eject_modal = 1;
        ScreenShowSdEjectModal(0, cap_line);
      } else {
        sd_eject_modal = 2;
        ScreenShowSdEjectModal(2, NULL);
      }
      btn = BTN_NONE;
    }

    if (sd_eject_modal != 0) {
      if (btn != BTN_NONE) {
        last_interaction_time = xTaskGetTickCount();
        if (sd_eject_modal == 1) {
          if (btn == BTN_SEL) {
            ScreenShowSdEjectModal(1, NULL);
            (void)StorageManager_SafeEject();
            sd_eject_modal = 2;
            ScreenShowSdEjectModal(2, NULL);
          } else if (btn == BTN_BACK) {
            sd_eject_modal = 0;
            ScreenManager_SetSuspended(false);
          }
        } else if (sd_eject_modal == 2) {
          if (btn == BTN_SEL) {
            ScreenShowSdEjectModal(1, NULL);
            esp_err_t mret = StorageManager_Remount();
            sd_eject_modal = 3;
            ScreenShowSdEjectModal(3, (mret == ESP_OK) ? "Mount SD thanh cong!" : "Loi: Khong thay SD!");
          } else if (btn == BTN_BACK) {
            sd_eject_modal = 0;
            ScreenManager_SetSuspended(false);
          }
        } else {
          sd_eject_modal = 0;
          ScreenManager_SetSuspended(false);
        }
      }
      vTaskDelay(10 / portTICK_PERIOD_MS);
      continue;
    }

    uint32_t notified_events = 0;
    bool labels_dirty = false;
    if (xTaskNotifyWait(0, ULONG_MAX, &notified_events, 0) == pdTRUE) {
      if (notified_events & UI_EVENT_PORT_LABELS_CHANGED) {
        update_port_names(data);
        labels_dirty = true;
      }
    }
    TickType_t nav_now = xTaskGetTickCount();
    if (labels_dirty || last_label_sync_tick == 0 ||
        (nav_now - last_label_sync_tick) >= pdMS_TO_TICKS(250)) {
      last_label_sync_tick = nav_now;
      update_network_menu_names();
      update_auto_scan_menu_names();
      update_sampling_mode_menu_names();
      data->objectInfo.auto_scan_enabled =
          FunctionManager_IsAutoScanEnabled();
      for (int p = 0; p < NUM_PORTS; p++) {
        SensorType_t assigned = SENSOR_NONE;
        if (FunctionManager_GetAssignedSensor((PortId_t)p, &assigned) != MRS_OK) {
          assigned = SENSOR_NONE;
        }
        data->objectInfo.selectedSensorName[p] =
            FunctionManager_GetSensorName(assigned);
      }
    }

    if (btn != BTN_NONE && ScreenManager_IsRootStressActive()) {
      last_interaction_time = xTaskGetTickCount();
      if (btn == BTN_UP) {
        ScreenManager_RootStressPrev();
      } else if (btn == BTN_DOWN) {
        ScreenManager_RootStressNext();
      } else if (btn == BTN_SEL) {
        ScreenManager_RootStressReset();
      }
      btn = BTN_NONE;
    }

    if (btn != BTN_NONE) {
      last_interaction_time = xTaskGetTickCount();
      if (data->screen.is_dashboard_active) {
        if (btn == BTN_SEL) {
          data->screen.dashboard_page = (data->screen.dashboard_page + 1) % 4;
          btn = BTN_NONE;
        } else if (btn == BTN_BACK) {
          if (data->screen.dashboard_page == 0)
            data->screen.dashboard_page = 3;
          else
            data->screen.dashboard_page--;
          btn = BTN_NONE;
        } else {
          // MOVE (UP or DOWN) switches to menu
          data->screen.is_dashboard_active = false;
          data->screen.is_menu_active = true;
          btn = BTN_NONE;
        }
      }
    } else {
      if (data->screen.is_menu_active &&
          ((xTaskGetTickCount() - last_interaction_time) * portTICK_PERIOD_MS >
           3000)) {
        data->screen.current = &Root_Menu;
        data->screen.selected = 0;
        data->screen.is_menu_active = false;
        data->screen.is_dashboard_active = true;
        for (int port_id = 0; port_id < NUM_PORTS; port_id++) {
          ShowDataSensorSelection[port_id].ShowDataScreen = false;
        }
      }
    }

    bool is_showing_data = (data->screen.current == &Show_Data_Sensor_Menu &&
                            data->screen.selected < NUM_PORTS &&
                            ShowDataSensorSelection[data->screen.selected].ShowDataScreen);

    switch (btn) {
    case BTN_UP:
      if (is_showing_data) {
        ScreenSensorNextField();
        break;
      }
      /* Tránh count==0: (count-1) kiểu size_t bị underflow; items NULL gây
       * crash khi SEL. */
      if (data->screen.current == NULL || data->screen.current->count == 0) {
        break;
      }
      data->screen.prev_selected = data->screen.selected;
      data->screen.selected--;

      if (data->screen.selected < 0) {
        data->screen.selected = (int8_t)(data->screen.current->count - 1U);
      }
      data->screen.is_menu_active = true;
      break;

    case BTN_DOWN:
      if (is_showing_data) {
        ScreenSensorNextField();
        break;
      }
      if (data->screen.current == NULL || data->screen.current->count == 0) {
        break;
      }
      data->screen.prev_selected = data->screen.selected;
      data->screen.selected++;

      if ((size_t)data->screen.selected >= data->screen.current->count) {
        data->screen.selected = 0;
      }
      data->screen.is_menu_active = true;
      break;

    case BTN_SEL: {
      if (is_showing_data) {
        ScreenSensorNextField();
        break;
      }
      if (data->screen.current == NULL || data->screen.current->items == NULL ||
          data->screen.current->count == 0) {
        break;
      }
      if (data->screen.selected < 0 ||
          (size_t)data->screen.selected >= data->screen.current->count) {
        break;
      }
      menu_item_t *item = &data->screen.current->items[data->screen.selected];

      if (item->type == MENU_ACTION && item->callback) {
        if (data->screen.current == &Show_Data_Sensor_Menu &&
            data->screen.selected < NUM_PORTS) {
          ShowDataSensorSelection[data->screen.selected].ShowDataScreen = true;
          ScreenSensorResetField();
        }
        item->callback(item->ctx);
      } else if (item->type == MENU_SUBMENU && item->children) {
        data->screen.current = item->children;
        data->screen.selected = 0;
        data->screen.is_menu_active = true;
      }
      break;
    }

    case BTN_BACK:
      if (data->screen.current != NULL) {
        if (data->screen.current->parent != NULL) {
          if (data->screen.current == &Show_Data_Sensor_Menu &&
              data->screen.selected < NUM_PORTS) {
            ShowDataSensorSelection[data->screen.selected].ShowDataScreen =
                false;
          }
          data->screen.current = data->screen.current->parent;
          data->screen.selected = 0;
          data->screen.is_menu_active = true;
        } else {
          // At root menu, return to dashboard
          data->screen.is_menu_active = false;
          data->screen.is_dashboard_active = true;
          for (int port_id = 0; port_id < NUM_PORTS; port_id++) {
            ShowDataSensorSelection[port_id].ShowDataScreen = false;
          }
        }
      }
      break;

    default:
      break;
    }
    vTaskDelay(10 / portTICK_PERIOD_MS);
  }
}

/**
 * @brief Reserved hook for a periodic sensor polling task (unused in current
 * firmware).
 *
 * @param pvParameter Unused.
 */
void ReadSensor_Task(void *pvParameter) { (void)pvParameter; }
