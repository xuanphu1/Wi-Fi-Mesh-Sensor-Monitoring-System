# Wi-Fi Mesh Sensor Monitoring System (Engineering Project)

## 📋 Tổng quan (Overview)

**Wi-Fi Mesh Sensor Monitoring System** là hệ thống giám sát và theo dõi dữ liệu cảm biến thời gian thực dựa trên công nghệ mạng **Wi-Fi Mesh** (ESP-Mesh-Lite / No Router Mesh). Hệ thống cho phép các nút cảm biến vi điều khiển tự tổ chức mạng không dây, truyền dữ liệu cảm biến về Gateway trung tâm và hiển thị dữ liệu trực quan trên nhiều nền tảng: **Web Dashboard**, **Mobile App (React Native/Expo)** và **Python Tools/Simulator**.

---

## 🏗️ Kiến trúc hệ thống (System Architecture)

Luồng dữ liệu (Data Flow) trong hệ thống:

```text
       [ Cảm biến: BME280 / AHT10 / MQ / DS3231 ]
                           |
                           v
           [ Mesh Node (ESP32 / ESP32-C6) ]
                (MSEMS-Node - OLED UI)
                           |
                     (Wi-Fi Mesh)
                           |
                           v
            [ Mesh Gateway / Root Node ]
                   (Gateway-Mesh)
                           |
              +------------+------------+
              | (WebSocket / HTTP / IP) |
              v                         v
   [ Web Dashboard & WS Server ]   [ Mobile App & Python Server ]
          (Dashboard-Mesh)               (Mobile-App-Mesh)
         (Port: 3000 / 9090)          (Port: 8080 / 8765)
```

1. **Mesh Sensor Nodes (`MSEMS-Node/`):** Đọc chỉ số cảm biến (Nhiệt độ, Độ ẩm, Áp suất, Time,...), đồng bộ thời gian 1-PPS (DS3231 TCXO), lấy mẫu tới 10 kHz trên CPU1, lưu thẻ SD nhị phân (`MSBIN v4/v5`), hiển thị OLED SSD1306 và truyền dữ liệu qua Wi-Fi Mesh.
2. **Mesh Gateway (`Gateway-Mesh/`):** Cầu nối trung tâm nhận dữ liệu từ Root Node qua UART và truyền lên máy chủ qua Cloud WebSocket hoặc Local AP WebSocket (`ws://192.168.4.1/ws`), tích hợp màn hình LCD cảm ứng và thẻ nhớ SD.
3. **Web Dashboard & Server (`Dashboard-Mesh/`):** Giao diện Web hiển thị Dashboard, Stress Test, quản lý thẻ SD từ xa, FOTA và WebSocket backend (`websocket-server/`, Node.js/SQLite).
4. **Mobile App & Backend Simulator (`Mobile-App-Mesh/`):** Ứng dụng di động đa nền tảng (Android/iOS/Web) xây dựng bằng Expo Router & Zustand, đi kèm `PythonServer/`.

---

## 📂 Cấu trúc thư mục (Directory Structure)

| Thư mục / Thành phần | Công nghệ / Nền tảng | Chức năng chính |
| :--- | :--- | :--- |
| 🔌 **`MSEMS-Node/`** | ESP-IDF (v5.2+) / C | Firmware cho Mesh Sensor Node & Root (`v0.0.5`). Hỗ trợ đa cảm biến, đồng bộ 1-PPS (DS3231), lấy mẫu tới 10 kHz trên CPU1, lưu thẻ SD (`MSBIN v4/v5`), OLED UI và FOTA đa chặng. |
| 📡 **`Gateway-Mesh/`** | ESP-IDF (v5.2+) / C | Firmware cho ESP32 Gateway. Cầu nối UART ↔ Cloud WebSocket / Local AP WebSocket (`ws://192.168.4.1/ws`), màn hình LCD cảm ứng, lưu trữ SD và quản lý FOTA. |
| 💻 **`Dashboard-Mesh/`** | React (MUI) / Node.js | Web Dashboard giám sát thời gian thực, Stress Test, quản lý thẻ SD từ xa, FOTA và Backend WebSocket Server (`websocket-server/` Port 9090, SQLite). |
| 📱 **`Mobile-App-Mesh/`** | React Native / Expo 54 | Ứng dụng di động giám sát cảm biến, cảnh báo ngưỡng và quản lý lịch sử (kèm `PythonServer/` mô phỏng). |
| 🧪 **`Tests-Bench/`** | ESP-IDF / Python / LaTeX | Tập trung toàn bộ các bài kiểm thử độc lập; mỗi bài test gồm mã nguồn và thư mục `report/` riêng (`01_TimeCalib_1PPS`, `02_Mesh_StressTest`, `03_Server_Check`, `04_SD_Storage_Outage`). |
| 📄 **`Report/`** | LaTeX / Markdown / PDF | Báo cáo tổng thể toàn hệ thống (`Báo cáo đề tài/`, `Báo cáo code/`). |

---

## 🛠️ Yêu cầu môi trường (Prerequisites)

Trước khi khởi chạy các thành phần, vui lòng đảm bảo máy tính đã cài đặt các công cụ sau:

1. **ESP-IDF (v5.2 trở lên):** Dùng để nạp firmware cho vi điều khiển ESP32 / ESP32-C6.
2. **Node.js (v18+ LTS hoặc v20+):** Dùng để chạy Web Dashboard và Mobile App.
3. **Python (v3.9 trở lên):** Dùng để chạy Backend giả lập & các kịch bản kiểm thử.
4. **Ứng dụng Expo Go:** Cài đặt trên điện thoại (Android hoặc iOS) để test app di động.

---

## 🚀 Hướng dẫn khởi chạy chi tiết (Step-by-Step Guide)

### 1️⃣ Khởi chạy Web Dashboard & WebSocket Server (`Dashboard-Mesh`)

Thành phần này gồm Web React (Frontend) và WebSocket Server Node.js (Backend).

#### Cách A: Chạy nhanh bằng File Script (Khuyên dùng trên Windows)
1. Truy cập thư mục `Dashboard-Mesh/`.
2. Tải và cài thư viện (chỉ cần làm lần đầu):
   ```bash
   cd Dashboard-Mesh
   npm install
   ```
3. Chạy file batch:
   ```cmd
   execute.bat
   ```
   *Script sẽ khởi tạo cả Web Frontend (`http://localhost:3000`) và WebSocket Server (`ws://localhost:9090/ws`). Để dừng dịch vụ, chạy `stop.bat`.*

#### Cách B: Khởi chạy thủ công bằng Lệnh NPM
```bash
cd Dashboard-Mesh

# Cài đặt phụ thuộc (lần đầu)
npm install

# Khởi chạy đồng thời cả Web Frontend và WebSocket Server:
npm run dev
```
*Giao diện Web sẽ mở tại: `http://localhost:3000`.*

---

### 2️⃣ Khởi chạy Mobile App & Python Backend Simulator (`Mobile-App-Mesh`)

Hệ thống Mobile App đi kèm một Python Backend Server giúp mô phỏng Gateway đẩy dữ liệu cảm biến thời gian thực và quản lý cơ sở dữ liệu SQLite.

#### Bước 2.1: Khởi chạy Python Backend Server (Gateway Simulator)
Mở cửa sổ Terminal thứ nhất:
```bash
# 1. Trỏ vào thư mục PythonServer
cd "Mobile-App-Mesh/PythonServer"

# 2. Cài đặt các thư viện Python cần thiết (lần đầu)
pip install websockets aiohttp aiosqlite aiohttp_cors

# 3. Chạy máy chủ Python Backend
python server.py
```
*Khi thành công, terminal sẽ báo:*
- HTTP API running on `http://0.0.0.0:8080`
- WebSocket running on `ws://0.0.0.0:8765`

#### Bước 2.2: Khởi chạy App React Native (Expo)
Mở cửa sổ Terminal thứ hai (giữ Terminal Python tiếp tục chạy):
```bash
# 1. Trỏ vào thư mục Mobile-App-Mesh
cd Mobile-App-Mesh

# 2. Cài đặt các gói thư viện Node.js (lần đầu)
npm install

# 3. Khởi chạy ứng dụng Expo
npx expo start
```

#### Bước 2.3: Trải nghiệm App
Mã QR sẽ hiển thị trên Terminal Expo. Bạn có các lựa chọn:
* **Trên điện thoại thực (Khuyên dùng):** Dùng ứng dụng **Expo Go** quét mã QR (Điện thoại và Máy tính cần kết nối chung một mạng Wi-Fi LAN).
* **Trên trình duyệt Web:** Bấm phím `w` trên Terminal.
* **Trên máy ảo Android:** Bấm phím `a` trên Terminal (yêu cầu Android Studio Emulator).

---

### 3️⃣ Nạp Firmware cho các Node vi điều khiển (ESP-IDF)

> 💡 **Lưu ý:** Các lệnh `idf.py` dưới đây được chuẩn bị sẵn để bạn copy và dán vào môi trường **ESP-IDF Command Prompt** hoặc Terminal đã cấu hình môi trường ESP-IDF (`export.bat` / `export.sh`).

#### A. Nạp Firmware cho Mesh Sensor Node (`MSEMS-Node/`)
Mở ESP-IDF Command Prompt:
```bash
cd MSEMS-Node

# Chọn chip mục tiêu (VD: esp32 hoặc esp32c6)
idf.py set-target esp32

# Mở menu cấu hình (Wi-Fi SSID, Pass, Sensor Config, ...)
idf.py menuconfig

# Biên dịch, nạp flash và theo dõi Serial log
idf.py build flash monitor
```

#### B. Nạp Firmware cho Mesh Gateway (`Gateway-Mesh/`)
Mở ESP-IDF Command Prompt:
```bash
cd Gateway-Mesh

# Chọn chip mục tiêu (VD: esp32)
idf.py set-target esp32

# Mở menu cấu hình Gateway
idf.py menuconfig

# Biên dịch, nạp flash và theo dõi Serial log
idf.py build flash monitor
```

---

## ⚡ Kiểm thử & Mô phỏng (Testing & Simulation Mode)

Để kiểm thử hệ thống mà không cần phần cứng ESP32 thực tế:
1. Chạy **Python Backend Server** (`python Mobile-App-Mesh/PythonServer/server.py`). Server sẽ tự động sinh dữ liệu giả lập (Mock Telemetry) cho các cảm biến BME280, AHT10 và đẩy qua WebSocket.
2. Mở **Mobile App** hoặc **Web Dashboard** để theo dõi biểu đồ biến động sống động thời gian thực và thử nghiệm tính năng đặt ngưỡng cảnh báo (Threshold Alerts).

Các bài kiểm thử phần cứng, đồng bộ 1-PPS (DS3231), Stress Test và đánh giá lưu trữ SD nằm trong thư mục **`Tests-Bench/`** (mỗi bài test có mã nguồn và thư mục `report/` riêng).

---

## ❓ Xử lý lỗi thường gặp (Troubleshooting)

1. **App di động không nhận được dữ liệu cảm biến:**
   - Kiểm tra xem `python server.py` có đang chạy hay không.
   - Đảm bảo điện thoại và máy tính kết nối **cùng một mạng Wi-Fi**.
   - Kiểm tra Tường lửa (Windows Firewall) không chặn các cổng `8080` (HTTP) và `8765` / `9090` (WebSocket).

2. **Lỗi bộ nhớ đệm (Cache) của Expo / React Native:**
   - Xóa cache bằng cách khởi chạy: `npx expo start -c`.

3. **Không tìm thấy lệnh `idf.py`:**
   - Mở đúng công cụ **ESP-IDF 5.x CMD** hoặc chạy lệnh `export.bat` trong thư mục cài đặt ESP-IDF trước khi gõ lệnh.

4. **Trùng Port khi khởi chạy Web Dashboard:**
   - Đảm bảo chưa có tiến trình cũ chiếm dụng cổng 3000 hoặc 9090. Sử dụng `stop.bat` trong `Dashboard-Mesh` để dọn dẹp các tiến trình nền.
