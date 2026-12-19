# Đặc Tả Bản Tin Giao Tiếp Hệ Thống MSMS (Node ↔ Root ↔ Gateway ↔ Server)

Tài liệu này đặc tả đầy đủ giao thức và cấu trúc bản tin đang được triển khai trên toàn hệ thống **MSMS Wi-Fi Mesh**:
- **Node & Root Firmware**: `MSMS_Project` (ESP-IDF, ESP-Mesh-Lite)
- **Gateway Firmware**: `MeshGateWay` (ESP-IDF, UART Bridge + TFT + WebSocket Client)
- **Backend Server & Web Dashboard**: `DashboardManagerWifiMesh/websocket-server` (Node.js, `ws`, Express, SQLite WAL)

---

## 1. Tổng Quan Kiến Trúc Luồng Truyền

```text
┌───────────────────┐   Wi-Fi Mesh-Lite    ┌───────────────────┐      UART 921600 bps      ┌───────────────────┐   WebSocket (WS/WSS)   ┌─────────────────────────┐
│     MESH NODE     │ ─── TCP :8070 ─────► │     ROOT NODE     │ ── Dual-mode (Bin/Text) ─►│    MESH GATEWAY   │ ── Bin Bundle / JSON ─►│     BACKEND SERVER      │
│  (MSMS_Project)   │ ◄── ACK / Cmd JSON ─ │  (MSMS_Project)   │ ◄─ Heartbeat / Cmd JSON ──│   (MeshGateWay)   │ ◄─ Welcome / Cmd JSON ─│ (websocket-server:9090) │
└───────────────────┘                      └───────────────────┘                           └───────────────────┘                        └────────────┬────────────┘
                                                                                                                                                     │
                                                                                                                                                     ▼
                                                                                                                                     SQLite (WAL) + Web Dashboard
```

### Nguyên lý thiết kế
1. **Zero-Re-Encoding Pass-Through**: Mọi bản tin dữ liệu nhị phân (**MSBIN**) được đóng gói 1 lần duy nhất tại Node/Root, đi nguyên bản qua **TCP → UART → WebSocket Binary** mà không parse/encode lại trên Root hay Gateway; chỉ giải mã sang JSON tại Backend Server.
2. **Mô hình 4 kênh độc lập trên mỗi Node**:
   - **Kênh 1, 2, 3 (Port 1..3 — `MSBIN v4`)**: Truyền dữ liệu cảm biến riêng biệt cho từng cổng, hỗ trợ cấu hình tần số **đọc** (`0..1000 Hz`) và **gửi** (`0..10,000 Hz`) độc lập cho từng Port.
   - **Kênh 4 (Status — `MSBIN v5`)**: Truyền sức khỏe Node định kỳ mỗi `2 giây` (`0.5 Hz`) **kèm gửi tức thời (event-driven)** ngay khi có thay đổi về pin, sạc, nguồn rail 5V/3V3, actuator, mã lỗi hoặc cấp độ Mesh.
3. **Dual-Mode Framing**:
   - **Khung nhị phân MSBIN**: Bắt đầu bằng `0xAA 0x55`, độ dài xác định bằng `payload_len` (`u16_le`) và kiểm tra toàn vẹn bằng **CRC16-CCITT** (không có `\n`).
   - **Dòng JSON Text (NDJSON)**: Bắt đầu bằng `{` và kết thúc bằng `\n`, dùng cho lệnh điều khiển, đồng bộ thời gian, OTA và phản hồi cấu hình.

---

## 2. Giao Thức Nhị Phân Thống Nhất MSBIN

### 2.1. Khung bọc chung (Wire Wrapper)

Tất cả trường nhiều byte dùng thứ tự **Little-Endian (LE)**. Kích thước tối đa 1 frame: **`900 bytes`** (`MESH_TELEMETRY_FRAME_SIZE` / `UART_NODE_RX_DATA_MAX`).

| Offset frame | Kích thước | Kiểu | Trường | Mô tả |
|---:|---:|---|---|---|
| `0..1` | 2 B | `u8[2]` | `SYNC` | Cố định **`0xAA 0x55`** |
| `2..3` | 2 B | `u16_le` | `payload_len` | Độ dài phần `payload` (`24..832 B`) |
| `4 .. (3 + payload_len)` | `payload_len` B | `u8[]` | `payload` | Byte đầu `p[0]` là `ver` (`3`, `4`, `5`; giữ tương thích ngược `1`, `2`) |
| `(4 + payload_len) .. (5 + payload_len)` | 2 B | `u16_le` | `CRC16` | **CRC16-CCITT** (poly `0x1021`, init `0xFFFF`) tính trên `4 + payload_len` byte đầu |

> **Quy ước offset cố định dùng chung trên mọi phiên bản MSBIN (`v1..v5`)**: `p[0]=ver`, `p[1]=flags`, `p[2]=mesh_level` (hoặc `wifi_channel` ở `v3`), `p[4..9]=mac[6]`.

---

### 2.2. `MSBIN v4` — Dữ Liệu Cảm Biến Thống Nhất Theo Từng Port (Kênh 1, 2, 3)

Dùng chung cho mọi tần số từ **`1 Hz` đến `10,000 Hz`** và mọi loại cảm biến:
- **`1..10 Hz` (Direct Mode, `FMT_FLOAT32 = 1`)**: Gửi `sample_count = 1` với đầy đủ `1..5` trường **`float32_le`** (BME280, HTU21D, PMS7003, MH-Z14A...).
- **`11..10,000 Hz` (Auto-Batch / Stress Mode, `FMT_FLOAT32 = 0`)**: Hardware `gptimer` (1 MHz, bộ chia tần DDS không phép chia) gom `2..400` mẫu **`int16_le`** đã nhân `scale` (`1 / 10 / 100`), lệch pha tự động giữa 3 Port (`0`, `N/3`, `2N/3`).

#### Cấu trúc Header (`32 bytes`, offset frame `4..35`)
| Offset `p` | Offset frame | Size | Kiểu | Trường | Mô tả |
|---:|---:|---:|---|---|---|
| `0` | `4` | 1 B | `u8` | `ver` | **`0x04`** (`MESH_BIN_VER_SENSOR`) |
| `1` | `5` | 1 B | `u8` | `flags` | `bit0 (0x01)`: `STRESS` (`0`=cảm biến thực, `1`=sóng test)<br>`bit1 (0x02)`: `WAVE_SINE` (`0`=tam giác, `1`=sine)<br>`bit2 (0x04)`: `FMT_FLOAT32` (`0`=`int16_le`, `1`=`float32_le`)<br>`bit3 (0x08)`: `RTC_VALID` (`1`=`t0_ms` hợp lệ) |
| `2` | `6` | 1 B | `u8` | `mesh_level` | Cấp độ Node trong Mesh (`2`, `3`, ...) |
| `3` | `7` | 1 B | `u8` | `port` | Cổng vật lý (`1..3`; `0` nếu stress ảo) |
| `4..9` | `8..13` | 6 B | `u8[6]` | `mac` | Địa chỉ MAC Wi-Fi STA của Node |
| `10` | `14` | 1 B | `u8` | `sensor_type` | ID cảm biến (`0`=BME280, `1`=MH-Z14A, `2`=PMS7003, `3`=DHT22, `4`=AHT10, `5`=DHT11, `6`=HTU21D, `255`=ADC/Stress) |
| `11` | `15` | 1 B | `u8` | `field_count` | Số trường/mẫu (`1..5`) |
| `12..13` | `16..17` | 2 B | `u16_le` | `rate_hz` | Tần số lấy mẫu/gửi của riêng cổng này (`1..10000` Hz) |
| `14..15` | `18..19` | 2 B | `u16_le` | `scale` | Hệ số chia khi `int16` (`1 / 10 / 100`); `=1` khi `float32` |
| `16..17` | `20..21` | 2 B | `u16_le` | `sample_count` | Số mẫu thời gian trong gói (`1` cho Direct; `2..400` cho Auto-Batch) |
| `18..21` | `22..25` | 4 B | `u32_le` | `seq` | Số thứ tự tăng dần **riêng cho cổng này** |
| `22..29` | `26..33` | 8 B | `u64_le` | `t0_ms` | Mốc thời gian (epoch ms) của mẫu đầu tiên `samples[0]` |
| `30..31` | `34..35` | 2 B | `u16_le` | `peak` | Đỉnh sóng stress (`500`/`1000`); cảm biến thực = `0` |

#### Body Payload (từ offset frame `36`)
- **`FMT_FLOAT32 = 1`**: `field_count × 4 B` (`float32_le`).
- **`FMT_FLOAT32 = 0`**: `sample_count × 2 B` (`int16_le`), giá trị thực = `sample / scale`, thời điểm mẫu thứ $i$:
  $$t_i = t_0 + i \times \frac{1000}{\text{rate\_hz}}\text{ (ms)}$$

#### Quy luật Adaptive Batching (`1..10,000 Hz`)
| Dải tần số `rate_hz` | Chế độ | Tốc độ gói | `sample_count` / gói | Kích thước 1 frame | Băng thông / 1 Port |
|---|---|---:|---:|---:|---:|
| `1..10 Hz` | Direct (`float32`) | `1..10 pkt/s` | `1` (2–3 trường) | `46..50 B` | `46..500 B/s` |
| `11..1000 Hz` | Auto-Batch (`int16`) | `10 pkt/s` | `2..100` | `42..238 B` | `0.42..2.38 KB/s` |
| `1001..5000 Hz` | Auto-Batch (`int16`) | `20 pkt/s` | `51..250` | `140..538 B` | `2.80..10.76 KB/s` |
| `5001..10000 Hz` | Auto-Batch (`int16`) | `25 pkt/s` | `201..400` | `440..838 B` | `11.00..20.95 KB/s` |

---

#### Ví dụ 1 — `MSBIN v4` Direct 2 trường (`HTU21D`, `1 Hz`, `46 bytes`)
- Node `94:51:DC:30:36:9C` (Level `2`), **Port 1** (`sensor_type = 6` HTU21D, `field_count = 2`: `28.500 °C`, `65.200 %`), `seq = 15`, `t0_ms = 1797178889000`.

```text
AA 55                         | SYNC = 0xAA 0x55
28 00                         | payload_len = 40 (32 hdr + 8 body)
04                            | ver = 4
0C                            | flags = 0x0C (FMT_FLOAT32 | RTC_VALID)
02                            | mesh_level = 2
01                            | port = 1
94 51 DC 30 36 9C             | MAC = 94:51:DC:30:36:9C
06                            | sensor_type = 6 (HTU21D)
02                            | field_count = 2
01 00                         | rate_hz = 1 Hz
01 00                         | scale = 1
01 00                         | sample_count = 1
0F 00 00 00                   | seq = 15
28 93 35 70 A2 01 00 00       | t0_ms = 1797178889000
00 00                         | peak = 0
00 00 E4 41                   | float32[0] = 28.500 (°C)
66 66 82 42                   | float32[1] = 65.200 (%)
5D 4B                         | CRC16-CCITT = 0x4B5D (LE)
```

**JSON Server giải mã → Lưu SQLite bảng `Data` & gửi Dashboard:**
```json
{
  "v": 4,
  "seq": 15,
  "n": 2,
  "M": "94:51:DC:30:36:9C",
  "t": "2026-12-13T23:21:29",
  "p": [[1, 6, 28.5, 65.2]],
  "rateHz": 1,
  "port": 1,
  "encoding": "msbin_v4_f32",
  "gw_id": "GW-F4D0D8",
  "mesh_id": "mesh-default"
}
```

---

#### Ví dụ 2 — `MSBIN v4` Direct 3 trường (`BME280`, `1 Hz`, `50 bytes`)
- Node `94:51:DC:30:36:9C` (Level `2`), **Port 1** (`sensor_type = 0` BME280, `field_count = 3`: `28.500 °C`, `1013.250 hPa`, `65.200 %`), `seq = 25`, `t0_ms = 1797178889000`.

```text
AA 55                         | SYNC = 0xAA 0x55
2C 00                         | payload_len = 44 (32 hdr + 12 body)
04                            | ver = 4
0C                            | flags = 0x0C (FMT_FLOAT32 | RTC_VALID)
02                            | mesh_level = 2
01                            | port = 1
94 51 DC 30 36 9C             | MAC = 94:51:DC:30:36:9C
00                            | sensor_type = 0 (BME280)
03                            | field_count = 3
01 00                         | rate_hz = 1 Hz
01 00                         | scale = 1
01 00                         | sample_count = 1
19 00 00 00                   | seq = 25
28 93 35 70 A2 01 00 00       | t0_ms = 1797178889000
00 00                         | peak = 0
00 00 E4 41                   | float32[0] = 28.500   (temp_C)
00 50 7D 44                   | float32[1] = 1013.250 (pressure_hPa)
66 66 82 42                   | float32[2] = 65.200   (humidity_RH)
B9 8A                         | CRC16-CCITT = 0x8AB9 (LE)
```

**JSON Server giải mã → Lưu 3 dòng vào bảng `Data` (`temp_C`, `pressure_hPa`, `humidity_RH`):**
```json
{
  "v": 4,
  "seq": 25,
  "n": 2,
  "M": "94:51:DC:30:36:9C",
  "t": "2026-12-13T23:21:29",
  "p": [[1, 0, 28.5, 1013.25, 65.2]],
  "rateHz": 1,
  "port": 1,
  "encoding": "msbin_v4_f32",
  "gw_id": "GW-F4D0D8",
  "mesh_id": "mesh-default"
}
```

---

#### Ví dụ 3 — `MSBIN v4` Auto-Batch tốc độ cao (`50 Hz`, `int16`, `48 bytes`)
- Node `94:51:DC:30:36:9C`, **Port 1** (`sensor_type = 6`), `rate_hz = 50 Hz` (`10 pkt/s`, `sample_count = 5`), `scale = 100`, `seq = 42`, 5 mẫu `[28.50, 28.51, 28.52, 28.51, 28.50]`.

```text
AA 55                         | SYNC = 0xAA 0x55
2A 00                         | payload_len = 42 (32 hdr + 10 body)
04                            | ver = 4
08                            | flags = 0x08 (RTC_VALID, int16, real sensor)
02                            | mesh_level = 2
01                            | port = 1
94 51 DC 30 36 9C             | MAC = 94:51:DC:30:36:9C
06                            | sensor_type = 6 (HTU21D)
01                            | field_count = 1
32 00                         | rate_hz = 50 Hz
64 00                         | scale = 100
05 00                         | sample_count = 5
2A 00 00 00                   | seq = 42
28 93 35 70 A2 01 00 00       | t0_ms = 1797178889000
00 00                         | peak = 0
22 0B 23 0B 24 0B 23 0B 22 0B | int16[0..4] = [2850, 2851, 2852, 2851, 2850]
88 11                         | CRC16-CCITT = 0x1188 (LE)
```

**JSON Server giải mã → Lưu bảng `HighRateBatches` (khi `stressTest: false`) & gửi Dashboard:**
```json
{
  "type": "burst",
  "v": 4,
  "mac": "94:51:DC:30:36:9C",
  "M": "94:51:DC:30:36:9C",
  "seq": 42,
  "n": 2,
  "level": 2,
  "rateHz": 50,
  "fs": 50,
  "t0Ms": 1797178889000,
  "port": 1,
  "sensorType": 6,
  "fieldCount": 1,
  "scale": 100,
  "peak": 0,
  "stressTest": false,
  "waveType": "sensor",
  "encoding": "msbin_v4_i16",
  "count": 5,
  "sampleCount": 5,
  "min": 28.5,
  "max": 28.52,
  "avg": 28.508,
  "samples": [28.5, 28.51, 28.52, 28.51, 28.5],
  "gw_id": "GW-F4D0D8",
  "mesh_id": "mesh-default"
}
```

---

### 2.3. `MSBIN v5` — Trạng Thái & Sức Khỏe Node (Kênh 4)

Gửi định kỳ mỗi **`2000 ms` (`0.5 Hz`)** và **bắn ngay lập tức (`event_triggered = 1`)** khi thay đổi pin, trạng thái sạc, rail 5V/3V3, actuator, mã lỗi hoặc cấp độ Mesh.

#### Cấu trúc Header (`28 bytes`) + `err_count × 2 B` + `2 B CRC16`
| Offset `p` | Offset frame | Size | Kiểu | Trường | Mô tả |
|---:|---:|---:|---|---|---|
| `0` | `4` | 1 B | `u8` | `ver` | **`0x05`** (`MESH_BIN_VER_NODE_STATUS`) |
| `1` | `5` | 1 B | `u8` | `flags` | `bit0`: `is_charging`<br>`bit1`: `rtc_valid`<br>`bit2`: `rail_5v_on`<br>`bit3`: `rail_3v3_on`<br>`bit4`: `event_triggered` (`1`=tức thời, `0`=định kỳ) |
| `2` | `6` | 1 B | `u8` | `mesh_level` | Cấp độ Mesh (`2`, `3`, ...) |
| `3` | `7` | 1 B | `u8` | `bat_pct` | Phần trăm pin (`0..100`) |
| `4..9` | `8..13` | 6 B | `u8[6]` | `mac` | MAC Wi-Fi STA của Node |
| `10..12` | `14..16` | 3 B | `u8[3]` | `fw_ver` | Phiên bản firmware `major.minor.patch` |
| `13` | `17` | 1 B | `u8` | `err_count` | Số mã lỗi (`0..8`) |
| `14` | `18` | 1 B | `i8` | `parent_rssi` | RSSI tới node cha (dBm, VD `-52`) |
| `15` | `19` | 1 B | `u8` | `io_mask` | `bit0..2`: Port 1..3 đang active; `bit3..5`: Actuator 1..3 ON/OFF |
| `16..19` | `20..23` | 4 B | `u32_le` | `seq` | Sequence riêng của kênh Status |
| `20..23` | `24..27` | 4 B | `u32_le` | `uptime_s` | Thời gian hoạt động (giây) |
| `24..27` | `28..31` | 4 B | `u32_le` | `free_heap_kb` | RAM trống của Node (KB) |
| `28..` | `32..` | `2×err_count` | `u16_le[]` | `errors` | Danh sách mã lỗi `MRS_*` |

#### Ví dụ thực tế — `MSBIN v5` (1 mã lỗi `0x0102`, `36 bytes`)
```text
AA 55                         | SYNC = 0xAA 0x55
1E 00                         | payload_len = 30 (28 hdr + 2 err)
05                            | ver = 5 (Node Status)
0F                            | flags = 0x0F (charging | rtc_valid | rail_5v | rail_3v3)
02                            | mesh_level = 2
5F                            | bat_pct = 95%
94 51 DC 30 36 9C             | MAC = 94:51:DC:30:36:9C
00 00 02                      | fw_ver = 0.0.2
01                            | err_count = 1
CC                            | parent_rssi = -52 dBm (int8)
03                            | io_mask = 0x03 (Port 1 & Port 2 active)
0C 00 00 00                   | seq = 12
10 0E 00 00                   | uptime_s = 3600 s
94 00 00 00                   | free_heap_kb = 148 KB
02 01                         | err[0] = 0x0102
39 E6                         | CRC16-CCITT = 0xE639 (LE)
```

---

### 2.4. `MSBIN v3` — Trạng Thái Root Coordinator

Do **Root Node** tự tạo mỗi **`3000 ms`** (tự tạm ngưng khi đang có Stress Test hoặc OTA). Header **`38 bytes`** + `err_count × 2 B` + `2 B CRC16` (tối thiểu `44 bytes`):
- `p[0]=0x03`, `p[1]=flags (bit0: charging)`, `p[2]=wifi_channel`, `p[3]=bat_pct`, `p[4..9]=mac[6]`, `p[10..12]=fw_ver[3]`, `p[13]=err_count`, `p[14]=connected_nodes`, `p[15]=uart_queue_used`, `p[16]=uart_queue_total`, `p[17]=0`, `p[18..21]=uptime_s`, `p[22..25]=rx_frames`, `p[26..29]=queued_frames`, `p[30..33]=dropped_frames`, `p[34..37]=free_heap_kb`, `p[38..]=errors[]`.

---

## 3. Thông Số Chi Tiết Từng Chặng Truyền

| Chặng | Giao thức & Cấu hình | Cơ chế tin cậy & Tối ưu |
|---|---|---|
| **Node ↔ Root** | Wi-Fi Mesh-Lite (AP+STA, `WIFI_PS_NONE`, kênh `11`) + **TCP `:8070`** (`TCP_NODELAY`, `SO_KEEPALIVE` 5s/2s/3, tối đa `5` client, fallback IP `192.168.5.1`) | Root gửi `{"type":"ack","seq":...}\n` (≥1500 ms/lần); Node reconnect nếu >`6000 ms` không nhận ACK (backoff `1s..10s`); Root đóng zombie client sau `15000 ms` idle; `s_batch_queue` depth **`16`**, `gateway_queue` depth **`24`**. |
| **Root ↔ Gateway** | **UART** (`921,600 bps` mặc định, Kconfig mở tới `5,000,000 bps`), 8N1, không RTS/CTS. Gateway chạy UART trên **Core 1** (`IRAM \| LEVEL2`, RX ringbuf `8192 B`, `rx_full_thresh=16`) | Handshake: Gateway gửi `"Start Root\r\n"` mỗi `500 ms` → Root trả `"Switching to root mode...\r\n"` → Gateway giữ nhịp `"Connected\r\n"` mỗi `500 ms`. Mất `"Connected"` >`3000 ms` → Root hạ về Node; mất RX >`2000 ms` → Gateway reset handshake; Root gửi `"No node\n"` mỗi `1000 ms` khi rỗng (Gateway lọc bỏ). |
| **Gateway ↔ Server** | Wi-Fi STA → **WebSocket** (`ws://systemmsems.local:9090/ws` qua mDNS hoặc `wss://systemmsems.msems.click/ws` qua TLS) | **MSBIN Coalescing**: `WebSocket_Handler` gom nối tiếp nhiều frame MSBIN đang chờ trong `uplink_queue` (depth `32`) thành **1 gói WebSocket Binary tối đa `3500 B`** (~4 frame 838 B/lần ghi TLS/TCP, 0 ms độ trễ thêm khi nhàn rỗi). Server dùng `splitMsbinFrames()` tách lại từng frame. |

---

## 4. Danh Mục Bản Tin JSON Text (Điều Khiển & Quản Trị 2 Chiều)

Mọi bản tin JSON qua TCP/UART đều kết thúc bằng ký tự `\n`.

### 4.1. Chiều xuống (Server → Gateway → Root → Node)
| `type` | Nội dung JSON ví dụ | Chức năng |
|---|---|---|
| `set_mode` (toàn Node) | `{"type":"set_mode","target":"94:51:DC:30:36:9C","freq_hz":50,"stress_test":false}` | Đặt tần số gửi chung `0..10000 Hz` hoặc bật Stress Test (`wave`: `"triangle"` / `"sine"` / `"off"`, `encoding`: `"binary"` / `"base64"` / `"json"`). |
| `set_mode` (từng Port) | `{"type":"set_mode","target":"94:51:DC:30:36:9C","port":1,"read_freq_hz":2,"freq_hz":10,"stress_test":false}` | Đặt riêng tần số **đọc (`read_freq_hz`)** và **gửi (`freq_hz`)** cho 1 Port (`1..3`). Hỗ trợ mảng `"port_freqs":[1,5,1000]` để đặt đồng thời 3 cổng, hoặc `"action":"get"` để truy vấn. |
| `sync_time` | `{"type":"sync_time","timestamp":1797178889,"year":2026,"month":12,"day":13,"hour":23,"min":21,"sec":29,"time":"2026-12-13 23:21:29"}` | Đồng bộ RTC DS3231 trên Gateway, đồng bộ giờ hệ thống trên Root và broadcast xuống toàn bộ Node. |
| `ota_start` | `{"type":"ota_start","target":"node","targetDetail":"all","jobId":"JOB-...","url":"https://.../fw.bin","ver":"0.0.3","size":950000,"md5":"..."}` | Kích hoạt FOTA cho Gateway, Root hoặc LAN OTA trong Mesh. |
| `node_power_cmd` | `{"type":"node_power_cmd","targetMac":"94:51:...","command":"set_power_rails","data":{"rail_5v":true,"rail_3v3":true}}` | Bật/tắt nguồn rail 5V / 3.3V trên Node. |
| `node_actuator_cmd` | `{"type":"node_actuator_cmd","targetMac":"94:51:...","action":"SET_STATE","channel":1,"state":true}` | Điều khiển 3 kênh Actuator (GPIO 32 / 27 / 33) hoặc `EMERGENCY_ALL_OFF`. |
| `sensor_schema_query` | `{"type":"sensor_schema_query","sensor_type":7}` | Server tự động hỏi định nghĩa cảm biến khi gặp `sensor_type` chưa có trong `SensorCatalog`. |

### 4.2. Chiều lên (Node / Root / Gateway → Server)
| `type` | Nguồn phát | Nội dung chính |
|---|---|---|
| `register` | Gateway | `clientType:"esp32"`, `gw_id`, `mesh_id`, `mac`, `sta_mac`, `firmware_ver` (gửi ngay khi kết nối WS). |
| `gateway_status` | Gateway (mỗi `5s`) | `cpu_load_percent`, `ram_used_kb`, `ram_used_percent`, `battery_voltage_v`, `battery_percent`, `power_source`, `chip_temp_c`, `uptime_s`, `wifi_ssid`, `wifi_rssi`, `sta_ip`, `sta_gateway`, `gw_id`, `mac`, `firmware_ver`. |
| `node_freq_status` | Node | `mac`, `freq_hz`, `port_freqs:[f1,f2,f3]`, `port_read_freqs:[r1,r2,r3]`, `stress_test`, `wave`, `port`. |
| `node_power_status` | Node / Root | `mac`, `rails:{rail_5v, rail_3v3}`, `battery:{percent, is_charging}`. |
| `node_actuator_status` | Node / Root | `mac`, `actuators:[{channel:1..3, state, mode}]`. |
| `sensor_schema_info` | Node / Root | `sensor_type`, `name`, `display_name`, `read_freq_hz`, `fields:[{key, label, unit}]`. |
| `ota_progress` | Node / Root / Gateway | `jobId`, `target`, `targetDetail`, `mac`, `status`, `percent`, `bytes_read`, `total_bytes`, `running_partition`, `target_partition`, `message`. |

---

## 5. Lưu Trữ SQLite & REST API Chính Trên Server

| Dữ liệu nhận vào | Bảng SQLite (`mesh-data.sqlite`, WAL mode) | REST API liên quan |
|---|---|---|
| `MSBIN v4` (`float32`, `1..10 Hz`) | `Data`, `NodesMeta` | `GET /api/nodes`, `GET /api/history/series`, `GET /api/history/export` |
| `MSBIN v4` (`int16`, `>10 Hz`, thực) | `HighRateBatches` (gom 25 batch hoặc 500 ms/transaction) | `GET /api/highrate/batches` |
| `MSBIN v5` (`node_status`) | `NodesMeta` | `GET /api/nodes`, `GET /api/nodes/meta` |
| `MSBIN v3` (`root_status`) & `gateway_status` | `Gateways` | `GET /api/gateways` |
| `sensor_schema_info` | `SensorCatalog` | `GET /api/sensors/catalog`, `POST /api/sensors/catalog/query` |
| Cấu hình tần số Node / Port | RAM (`nodeFreqStates`) | `GET /api/nodes/freq`, `POST /api/nodes/:mac/freq`, `POST /api/nodes/:mac/ports/:port/freq`, `POST /api/mesh/mode` |
| OTA Firmware & Jobs | `Firmwares` (BLOB), `OtaJobs` | `POST /api/ota/upload`, `POST /api/ota/trigger`, `GET /api/ota/jobs` |
