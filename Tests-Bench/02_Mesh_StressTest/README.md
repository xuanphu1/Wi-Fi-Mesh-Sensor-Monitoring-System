# MSMS Mesh Triangle-Wave Stress Test (1 – 1000 Hz)

Công cụ kiểm thử sóng tam giác realtime — **tự chạy trực tiếp như WebSocket Server + mDNS `systemmsems.local:9090`** để `MeshGateWay` kết nối thẳng vào (không cần bật thêm Node.js server).

## 1. Môi trường ảo Python (`.venv`)

```powershell
cd "D:\Engineering Project\tools\stress_test"
python -m venv .venv
.\.venv\Scripts\pip.exe install -r requirements.txt
```

## 2. Chạy Stress Test (mặc định làm Server `ws://systemmsems.local:9090/ws`)

### A. Theo dõi trực tiếp tần số chỉnh trên OLED SSD1306 (hoặc `menuconfig`)
```powershell
.\.venv\Scripts\python.exe triangle_stress_test.py
```

### B. Ép 1 tần số cố định (ví dụ `500 Hz` hoặc `1000 Hz`) ngay khi Gateway kết nối
```powershell
.\.venv\Scripts\python.exe triangle_stress_test.py --freq 500
.\.venv\Scripts\python.exe triangle_stress_test.py --freq 1000 --save-png result_1000hz.png
```

### C. Quét tự động từ `1 Hz` đến `1000 Hz` (Auto-Sweep) + báo cáo PASS/FAIL
```powershell
.\.venv\Scripts\python.exe triangle_stress_test.py --sweep --step-duration 10 --restore-1hz --save-png sweep_report.png
```

### D. Nếu đã bật sẵn Node.js `server.js` (chạy dạng client)
```powershell
.\.venv\Scripts\python.exe triangle_stress_test.py --mode client --ws-url ws://systemmsems.local:9090/ws
```

> **Lưu ý Windows Firewall:** Lần đầu chạy ở chế độ server, Windows có thể hỏi quyền cho Python mở cổng `9090` (và UDP `5353` mDNS) — hãy bấm **Allow access** cho Private/Public network để ESP32 `MeshGateWay` kết nối được!
