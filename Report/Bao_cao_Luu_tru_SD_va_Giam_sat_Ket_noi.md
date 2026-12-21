# Báo cáo Kỹ thuật: Kiến trúc Lưu trữ Thẻ SD (Store-and-Forward), Giám sát Kết nối & Tối ưu Độ tin cậy Hệ thống Wi-Fi Mesh Sensor Monitoring

---

## 1. Sơ đồ cây tổng quan kiến trúc hệ thống (3 tầng)

```text
Wi-Fi Mesh Sensor Monitoring System
├── Tầng 1: Sensor Node (MSMS_Project - ESP32)
│   ├── Đọc cảm biến (Port 1..3) theo tần số cấu hình (1..10 Hz / High-rate batch)
│   ├── Đồng bộ thời gian: DS3231 RTC + TimeManager (TZ=ICT-7, UTC+7)
│   ├── Giao tiếp Mesh TCP ──► Root Node (MSBIN v4 cảm biến, MSBIN v5 trạng thái)
│   └── Lưu trữ cục bộ thẻ SD (StorageManager.c)
│       ├── Ghi liên tục mọi frame MSBIN v4 ──► DATA.MSB
│       ├── Khi mất kết nối Root ──► Ghi đệm RETRY.MSB
│       ├── Khi phục hồi kết nối ──► Ghi sự kiện OUTAGE.CSV
│       └── Tự động gửi bù (Rate Pacing: 1 frame / 200 ms = 5 frame/s)
│
├── Tầng 2: Mesh Root (MSMS_Project - ESP32) & MeshGateWay (ESP32)
│   ├── Mesh Root: Thu thập TCP từ các Node + tạo gói trạng thái Root (MSBIN v3) ──► UART
│   └── MeshGateWay:
│       ├── UartToNode: Nhận & kiểm tra CRC16 các frame MSBIN v1..v5
│       ├── Đồng bộ thời gian: DS3231 RTC (I2C 100 kHz, kiểm tra BCD) + WebSocket sync_time
│       ├── Lưu trữ cục bộ thẻ SD (SdStorage.c)
│       │   ├── Ghi liên tục mọi frame MSBIN v4 & v5 ──► DATA.MSB
│       │   ├── Khi mất kết nối Server ──► Ghi đệm RETRY.MSB
│       │   ├── Khi phục hồi kết nối ──► Ghi OUTAGE.CSV + gửi sự kiện `gateway_outage`
│       │   └── Tự động gửi bù (Rate Pacing: 1 frame / 125 ms = 8 frame/s)
│       └── WebSocket Client (WSHandle / ws_protocol) ──► Backend Server
│           ├── Dữ liệu live & replay: MSBIN binary (v3, v4, v5)
│           ├── Trạng thái định kỳ (~5s): JSON `gateway_status` (Wi-Fi, hệ thống, SD, reconnect)
│           └── Sự kiện mất mạng: JSON `gateway_outage`
│
└── Tầng 3: Backend Server & Dashboard (DashboardManagerWifiMesh)
    ├── WebSocket Server (server.js)
    │   ├── Giải mã MSBIN v3/v4/v5 (tách cờ `replayed` & giữ timestamp gốc `t0Ms`)
    │   ├── Xử lý `register`, `gateway_status`, `gateway_outage`, `ws.on('close')`
    │   └── Phát dữ liệu live lên React Dashboard (bỏ qua broadcast live cho frame replay)
    ├── Cơ sở dữ liệu SQLite (sqlite-store.js)
    │   ├── Data & HighRateBatches (dữ liệu cảm biến live + bù quá khứ)
    │   ├── Gateways (trạng thái online/offline + `status_json` + `root_status_json`)
    │   ├── GatewayConnectionEvents (lịch sử connected / disconnected / outage)
    │   └── GatewayMetricsHistory (lịch sử RSSI, CPU, RAM, pin, SD mỗi 30s)
    └── REST API cho Dashboard
        ├── GET /api/gateways
        ├── GET /api/gateways/events?gw_id=...&limit=100
        └── GET /api/gateways/metrics?gw_id=...&limit=200
```

---

## 2. Sơ đồ cây cấu trúc lưu trữ trên thẻ SD (Node & Gateway)

Cả **Node** (`StorageManager.c`) và **Gateway** (`SdStorage.c`) dùng chung một chuẩn cây thư mục phân vùng theo **ngày/giờ** để dễ tra cứu, tránh phình một file quá lớn và thuận tiện xoay vòng xóa dữ liệu cũ:

```text
/sdcard/ (FAT32)
├── REPLAY.POS                         # Lưu con trỏ gửi bù hiện tại: "<YYYYMMDD> <HH> <byte_offset>"
├── 20261221/                          # Thư mục theo ngày thực tế (YYYYMMDD, múi giờ UTC+7)
│   ├── 15/                            # Thư mục theo khung giờ (00..23)
│   │   ├── DATA.MSB                   # [Hộp đen] Lưu 100% toàn bộ frame (online + offline)
│   │   ├── RETRY.MSB                  # [Hàng đợi bù] Chỉ lưu frame phát sinh lúc mất kết nối
│   │   └── OUTAGE.CSV                 # [Nhật ký sự cố] Ghi các đợt mất kết nối đã phục hồi
│   └── 16/
│       └── DATA.MSB
└── 00000000/                          # Thư mục dự phòng khi thiết bị chưa đồng bộ được thời gian thực
    └── 00/
        └── DATA.MSB
```

### Chi tiết định dạng 3 file trong mỗi thư mục giờ

| Tên file | Loại | Cấu trúc dữ liệu | Mục đích & Vòng đời |
| :--- | :--- | :--- | :--- |
| **`DATA.MSB`** | Nhị phân | Nối tiếp các bản ghi: `[status_flag (1B)] [0x00 (1B)] [len_le (2B)] [Raw MSBIN frame]` | Lưu toàn bộ dữ liệu gốc (hộp đen). `status_flag`: `0x00 = LIVE_OK`, `0x01 = LOST_ROOT` (Node), `0x02 = LOST_SERVER` (Gateway). **Không bị xóa sau khi replay**, chỉ bị xoay vòng xóa theo quota dung lượng. |
| **`RETRY.MSB`** | Nhị phân | Nối tiếp các bản ghi: `[len_le (2B)] [Raw MSBIN frame]` | Chỉ chứa các gói phát sinh khi mất kết nối (`status_flag != 0x00`). Khi có mạng lại, thiết bị phát lại từng gói, bật cờ `replayed` + tính lại CRC16, và **tự động xóa `RETRY.MSB` khi gửi xong hết**. |
| **`OUTAGE.CSV`** | Văn bản CSV | `start_time,end_time,duration_s,reason,buffered_frames` | Mở trực tiếp bằng Excel/Text. Ghi 1 dòng ngay khi kết nối phục hồi (`ROOT_DISCONNECTED` trên Node hoặc `SERVER_DISCONNECTED` trên Gateway) kèm số frame đã đệm. |

### Chính sách quản lý bộ nhớ & bảo vệ thẻ SD
- **Cơ chế Flush an toàn:** Tự động `fflush()` khi tích lũy đủ **4,096 bytes** hoặc sau mỗi **2 giây** để vừa giảm hao mòn flash thẻ nhớ, vừa hạn chế mất dữ liệu khi tắt nguồn đột ngột.
- **Chính sách Ring Retention Quota (50% → 45%):** Kiểm tra dung lượng thẻ khi mở giờ mới hoặc sau mỗi **1 MB** ghi vào. Khi dung lượng đã dùng `>= 50%`, hệ thống tự động xóa các thư mục giờ cũ nhất (bỏ qua giờ đang ghi) cho tới khi mức sử dụng giảm về `<= 45%`.
- **Tự lọc dữ liệu giả lập:** Tự động bỏ qua các gói **Stress Test** (MSBIN v1/v4 có cờ `bit0 = 1`) để không làm rác kho dữ liệu thực trên thẻ SD.

---

## 3. Cơ chế Store-and-Forward & Rate Pacing (Gửi bù không nghẽn luồng Live)

### Nguyên lý hoạt động
Khi mất kết nối rồi phục hồi, tần số lấy mẫu cảm biến **không thay đổi**, nhưng trên đường truyền mạng sẽ chạy song song **2 luồng xen kẽ**:
- **Luồng Live:** Gửi dữ liệu mới ngay lập tức (độ trễ ~0 ms).
- **Luồng Replay:** Đọc từng gói từ `RETRY.MSB` và bơm thêm với tốc độ giới hạn cố định (**Rate Pacing**):
  - **Node → Root:** tối đa **1 frame / 200 ms** (**5 frame/giây**).
  - **Gateway → Server:** tối đa **1 frame / 125 ms** (**8 frame/giây**).

> **Ví dụ:** Khi hệ thống đang gửi Live ở `10 frame/s` và có `600 frame` tồn trong `RETRY.MSB` (tương ứng 60 giây mất mạng), tổng lưu lượng tạm thời trên WebSocket khi phục hồi là `10 + 8 = 18 frame/s`. Sau khoảng `75 giây`, `RETRY.MSB` được gửi bù xong và tự xóa, lưu lượng trở về `10 frame/s`.

### Sơ đồ luồng xử lý

```mermaid
flowchart TD
    A["Nhận frame MSBIN hợp lệ (CRC16 OK)"] --> B{"Kiểm tra gói Stress Test?"}
    B -- "Có (bit0 = 1)" --> C["Bỏ qua lưu SD, chỉ xử lý Live"]
    B -- "Không (Dữ liệu thực)" --> D["Ghi vào DATA.MSB (kèm status_flag)"]
    D --> E{"Kết nối đang Online?"}
    E -- "Không (Offline)" --> F["Ghi thêm vào RETRY.MSB<br/>+ Cập nhật bộ đếm Outage"]
    E -- "Có (Online)" --> G{"Vừa phục hồi từ Offline?"}
    G -- "Có" --> H["Ghi 1 dòng vào OUTAGE.CSV<br/>+ Gateway gửi JSON gateway_outage lên Server"]
    G -- "Không" --> I["Gửi Live bình thường"]
    H --> J["Task Replay nền (Rate Pacing)<br/>Node: 5 frame/s | Gateway: 8 frame/s"]
    J --> K["Đọc 1 frame từ RETRY.MSB<br/>Bật cờ replayed (v4: 0x10, v5: 0x20)<br/>Tính lại CRC16 & gửi bù"]
    K --> L["Lưu vị trí vào REPLAY.POS<br/>Xóa RETRY.MSB khi hoàn tất"]
    L --> M["Server nhận frame replayed<br/>Ghi vào SQLite theo timestamp gốc t0Ms<br/>Không ghi đè biểu đồ Live"]
```

---

## 4. Sơ đồ cây dữ liệu Giám sát Kết nối (Gateway → Server → SQLite)

```text
Gateway Telemetry & Connection Tracking
├── 1. Bản tin `gateway_status` (JSON, định kỳ ~5s khi WS Online)
│   ├── Định danh & Phiên bản : gw_id, mesh_id, mac, sta_mac, firmware_ver
│   ├── Trạng thái Wi-Fi & WS : wifi_ssid, wifi_rssi (dBm), sta_ip, sta_gateway,
│   │                           ws_connected, ws_reconnect_count, time_synced
│   ├── Sức khỏe phần cứng    : cpu_load_percent, ram_used_kb, ram_used_percent,
│   │                           battery_voltage_v, battery_percent, power_source,
│   │                           chip_temp_c, uptime_s
│   ├── Lưu lượng gói tin     : rx_packet_count, tx_packet_count
│   └── Trạng thái thẻ SD     : sd_ready, sd_total_mb, sd_free_mb, sd_used_pct,
│                               sd_replaying, sd_replayed_frames, outage_count
│
├── 2. Bản tin `gateway_outage` (JSON, gửi ngay khi phục hồi sau mất mạng)
│   └── gw_id, mesh_id, mac, start_time, end_time, duration_s,
│       reason ("SERVER_DISCONNECTED"), buffered_frames, ws_reconnect_count
│
├── 3. Sự kiện phía Server (`server.js`)
│   ├── Khi nhận `register`     ──► Lưu sự kiện `connected` vào GatewayConnectionEvents
│   ├── Khi nhận `gateway_outage` ──► Lưu sự kiện `outage` + phát lên Dashboard
│   └── Khi `ws.on('close')`    ──► Đánh dấu `Gateways.status = 'offline'`
│                                   + Lưu sự kiện `disconnected` + phát `gateway_disconnected`
│
└── 4. Bảng dữ liệu SQLite (`sqlite-store.js`)
    ├── Gateways                 : Lưu snapshot mới nhất (`status`, `last_seen`, `status_json`, `root_status_json`)
    ├── GatewayConnectionEvents  : Lịch sử đầy đủ các mốc `connected` / `disconnected` / `outage`
    └── GatewayMetricsHistory    : Lịch sử RSSI, CPU, RAM, pin, SD, reconnect (lấy mẫu 30s/lần)
```

---

## 5. Tổng hợp các vấn đề thực nghiệm đã phát hiện & khắc phục

| Hạng mục | Hiện tượng thực tế | Nguyên nhân gốc | Giải pháp đã áp dụng & Kiểm chứng |
| :--- | :--- | :--- | :--- |
| **1. Sai ngày thư mục SD (`21670615/`) trên Gateway** | Thẻ SD tạo thư mục năm `21670615/14,15,16` (FAT32 hiện `2039`). | Trở kéo lên I2C `10kΩ` chạy ở `400 kHz` làm sườn xung chậm, lúc boot DS3231 trả về `0xFF` (`2165-25-165 36:165:165`); `mktime()` chuẩn hóa thành `2167-06-15 14:47:45` do không kiểm tra BCD/năm tối đa. | Hạ I2C DS3231 trên Gateway về `100 kHz`, kiểm tra hợp lệ BCD & miền `2000..2099`, retry 3 lần lúc boot, chặn năm `2024..2099`. **Kết quả:** Tạo đúng `20261221/15/DATA.MSB` với **2,261/2,261 frame hợp lệ, 0 lỗi CRC16**. |
| **2. Lỗi thời gian & múi giờ trên Node (`MSMS_Project`)** | Epoch MSBIN có nguy cơ tràn năm `3926`; thư mục SD lệch giờ UTC; `ds3231_get_time_str` cộng thừa 12 năm. | `TimeManager_GetEpochTime()` truyền `tm_year = 2026` trực tiếp vào `mktime()` (cần `tm_year - 1900`); thiếu `TZ=ICT-7`; chưa kiểm tra BCD. | Giữ nguyên I2C `400 kHz` cho bus cảm biến, bổ sung kiểm tra BCD/miền `2000..2099`, sửa `mktime()` trừ 1900, thiết lập `TZ=ICT-7`, sửa lỗi `+12` năm và dùng `strftime()`. |
| **3. Tràn RAM (`heap=44 B`) & Panic I2C trên Node** | Log `heap=44`, liên tục báo `i2c command link malloc error` rồi crash `Guru Meditation Error: StoreProhibited`. | `StorageManager` cấp `SD_FRAME_MAX_LEN = 900` × `16` = `14.5 KB` (trong khi frame v4 trên Node chỉ `<= 96 B`) cộng thêm các queue lớn; `i2c_cmd_link_create()` dùng `malloc()` và không kiểm tra `NULL`. | Giảm `SD_FRAME_MAX_LEN` → `128 B`, tối ưu `SD_QUEUE_DEPTH` (12), stack SD (`4096 B`), `MESH_GATEWAY_QUEUE_DEPTH` (16), `HIGHRATE_BATCH_QUEUE_DEPTH` (8) → **giải phóng ~30.6 KB RAM**. Chuyển toàn bộ `i2cdev`, `ssd1306`, `bme280` sang **`i2c_cmd_link_create_static()`** (0 byte `malloc`). |
| **4. Lỗi biên dịch GCC `-Werror=format-truncation`** | `idf.py build` thất bại ở `SdStorage.c` và `StorageManager.c`. | GCC 13 phân tích `snprintf` với biến `int` của `struct tm` có thể vượt kích thước buffer. | Chuyển sang chuẩn `strftime()` kết hợp kiểm tra giới hạn năm `2024..2099`. Build pass sạch trên cả `MeshGateWay` và `MSMS_Project`. |

---

## 6. Định hướng nâng cấp tiếp theo: Chế độ Hiện trường không có Wi-Fi (Offline Field Mode)

Để phục vụ triển khai ở khu vực không có Internet/Wi-Fi mà **không làm nặng tải ESP32 Gateway** (kiến trúc **Thin Gateway / Thick Client**):

```text
Offline Field Mode (Không có Wi-Fi ngoài)
├── ESP32 MeshGateWay (SoftAP: 192.168.4.1)
│   ├── Mở Local WebSocket Server: ws://192.168.4.1/ws (tận dụng esp_http_server sẵn có)
│   ├── Forward nguyên frame MSBIN v3/v4/v5 + gateway_status (Zero-parse, có Backpressure)
│   ├── Tách cờ `connected` (Cloud) và `local_ap_connected` (Laptop) ──► Không xóa RETRY.MSB
│   └── Tạm dừng quét STA khi có Laptop nối AP ──► Kết nối ổn định, không giật
│
└── Laptop hiện trường (Kết nối vào Wi-Fi AP của Gateway)
    ├── Chạy `DashboardManagerWifiMesh/websocket-server` với Outbound Bridge Adapter
    │   └── Tự động kết nối vào ws://192.168.4.1/ws + đồng bộ giờ RTC DS3231 từ máy tính
    └── Toàn bộ giao diện React Dashboard + SQLite + Biểu đồ + Điều khiển Node hoạt động 100% offline
```
