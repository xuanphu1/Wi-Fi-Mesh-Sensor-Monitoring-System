# TimeCalibBenchmark — Bài Test Báo Cáo Hiệu Chuẩn Thời Gian (ESP32 vs DS3231 1 PPS)

Project ESP-IDF độc lập phục vụ **đo kiểm chứng định lượng** và **xuất bảng/biểu đồ báo cáo** so sánh hiệu năng giữa:
1. **Clock ESP32 tự chạy** (thạch anh 40 MHz, không khóa đồng hồ).
2. **Clock ESP32 khóa 1 PPS** từ chân `INT/SQW` (1 Hz, TCXO $\pm 2\text{ ppm}$) của **DS3231** trên **GPIO 26**.

---

## 1. Sơ đồ đấu nối phần cứng (khớp sẵn mạch `MSMS_Project`)

| Tín hiệu DS3231 | Chân ESP32 (mặc định) | Ghi chú |
| :--- | :---: | :--- |
| **SDA** | `GPIO 21` | `I2C_NUM_0`, 400 kHz |
| **SCL** | `GPIO 22` | `I2C_NUM_0`, 400 kHz |
| **INT/SQW** (1 PPS) | `GPIO 26` | Ngắt sườn xuống + bật `GPIO_PULLUP_ENABLE` (do `INT/SQW` là open-drain) |
| **3V3 Rail Enable** | `GPIO 12` | Kéo mức CAO khi khởi động (tắt trong `menuconfig` nếu cấp nguồn trực tiếp) |
| **VCC / GND** | `3.3V / GND` | Chung mass giữa ESP32 và DS3231 |

> Có thể đổi bất kỳ chân nào hoặc thời gian đo $N$ (mặc định `600` giây = 10 phút) trong `idf.py menuconfig` $\rightarrow$ **Time Calibration Benchmark Configuration**.

---

## 2. Lệnh biên dịch & nạp firmware (`idf.py`)

Mở **ESP-IDF Command Prompt**, trỏ vào thư mục `TimeCalibBenchmark` và chạy:

```bash
cd "d:\Engineering Project\TimeCalibBenchmark"
idf.py set-target esp32
# (Tùy chọn) Chỉnh chân GPIO, thời gian đo N_s, hệ số lọc EMA alpha:
idf.py menuconfig
idf.py build flash monitor
```

---

## 3. Quy trình thực hiện bài test cho chương Đánh giá

### Kịch bản A: Đo chuẩn nhiệt độ phòng (10 phút hoặc 1 giờ)
1. Đặt board ở nhiệt độ phòng ổn định.
2. Nạp và chạy `idf.py monitor` trong **600 giây (10 phút)** (hoặc đặt `CONFIG_BENCH_DURATION_SEC=3600` cho 1 giờ).
3. Mỗi giây ESP32 sẽ in 1 dòng dữ liệu chuẩn:
   ```text
   CSV,N_s,dt_us,inst_drift_ppm,avg_drift_ppm,cum_err_esp_us,dt_avg_us,residual_pps_us,ds3231_temp_c
   ```
4. Cứ mỗi 60 giây và khi kết thúc $N$ giây, ESP32 tự động in **BẢNG BÁO CÁO TỔNG KẾT** đầy đủ:
   - Sai số tích lũy $\Delta T_{\text{ESP}}(N)$ và độ trôi $\text{Drift}_{\text{ppm}}$.
   - Số mẫu bị lệch ở $1000\text{ Hz}$ và $10000\text{ Hz}$.
   - Sai số dư $e_k$ sau khi khóa 1 PPS: **MAE**, **RMSE**, **Peak Jitter** ($\max|e_k|$).
   - Mức cải thiện nội bộ ($|\Delta T_{\text{ESP}}| / \max|e_k|$) và mức cải thiện so với UTC ($|\text{Drift}| / 2\text{ ppm}$).
   - Ngoại suy sai số 1 giờ & 24 giờ.

### Kịch bản B: Thí nghiệm thay đổi nhiệt độ (rất thuyết phục khi bảo vệ đồ án)
1. Cho chạy ở nhiệt độ phòng **5 phút đầu** ($N = 1 \dots 300\text{ s}$).
2. Từ phút thứ 5 đến phút thứ 10 ($N = 301 \dots 600\text{ s}$), dùng máy sấy tóc chế độ ấm (giữ khoảng cách an toàn 20–30 cm) hơ nhẹ lên board để nhiệt độ DS3231 tăng thêm khoảng $+15\text{ đến }+20\,^\circ\text{C}$.
3. Biểu đồ `plot_drift_vs_temp.png` sẽ thể hiện rõ `inst_drift_ppm` của ESP32 dịch chuyển mạnh theo nhiệt độ, trong khi `residual_pps_us` vẫn phẳng sát $0\,\mu\text{s}$.

---

## 4. Tự động vẽ biểu đồ & xuất bảng LaTeX báo cáo

Cài đặt thư viện Python (lần đầu):
```bash
pip install matplotlib pyserial
```

**Cách 1 — Ghi trực tiếp từ cổng COM và xuất báo cáo luôn:**
*(Đóng `idf.py monitor` trước khi chạy lệnh này)*
```bash
python tools/analyze_report.py --port COM5 --baud 115200 --duration 600 --out results
```

**Cách 2 — Phân tích từ file log đã copy từ `idf.py monitor`:**
```bash
python tools/analyze_report.py --input raw_monitor.txt --out results
```

Thư mục `results/` sẽ tự động sinh ra:
- `benchmark_clean.csv` — Dữ liệu sạch mở trực tiếp bằng Excel.
- `plot_error_comparison.png` — Biểu đồ so sánh sai số tích lũy ESP32 vs sai số dư khóa 1 PPS (300 DPI).
- `plot_drift_vs_temp.png` — Biểu đồ độ trôi tần số (ppm) theo nhiệt độ DS3231 (°C).
- `plot_residual_hist.png` — Biểu đồ phân bố sai số dư $e_k$ kèm MAE/RMSE/Peak.
- `report_summary.md` — Bảng tóm tắt đầy đủ dạng Markdown.
- `report_table.tex` — Bảng LaTeX sẵn sàng copy thẳng vào `Report/Báo cáo đề tài/main.tex`.
