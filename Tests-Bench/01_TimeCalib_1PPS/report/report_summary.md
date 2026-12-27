# Báo cáo Kiểm chứng Hiệu chuẩn Thời gian ESP32 + DS3231 (1 PPS - GPIO 26)

- **Tổng thời gian đo ($N$):** 21600 giây (360.0 phút)
- **Dải nhiệt độ DS3231 TCXO:** 24.25 °C – 25.75 °C ($\Delta T = 1.50$ °C)

## Bảng so sánh định lượng

| Chỉ số đánh giá | ESP32 tự chạy (XO 40 MHz) | ESP32 + DS3231 1 PPS (GPIO 26) | Mức cải thiện |
| :--- | :---: | :---: | :---: |
| **Độ trôi tần số trung bình** | +15.48 ppm (min +8.0 / max +23.0) | $\le \pm 2.00$ ppm (TCXO) | **7.7×** (so với UTC) |
| **Sai số tích lũy sau 21600 s** | +334,392 µs (+334.392 ms) | MAE = 1.13 µs, Peak = 9.04 µs | **36970×** (nội bộ) |
| **RMSE / P95 Jitter dư** | Tích lũy tuyến tính | RMSE = 1.43 µs / P95 = 2.75 µs | Không tích lũy |
| **Độ lệch mẫu @ 1000 Hz (sau 21600 s)** | 334.39 mẫu | 0 mẫu (nội bộ) | — |
| **Độ lệch mẫu @ 10000 Hz (sau 21600 s)** | 3343.92 mẫu | 0 mẫu (nội bộ) | — |
| **Ngoại suy sai số sau 1 giờ** | 55.73 ms (55.7 mẫu @ 1000 Hz) | $\le 7.20$ ms (UTC) / < 9.0 µs (nội bộ) | **7.7×** |
| **Ngoại suy sai số sau 24 giờ** | 1.338 giây | $\le 0.173$ giây (UTC) | **7.7×** |
