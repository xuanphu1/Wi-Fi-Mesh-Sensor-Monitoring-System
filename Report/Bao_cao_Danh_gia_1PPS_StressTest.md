# Báo cáo Đánh giá Hiệu quả Đồng bộ 1-PPS (DS3231 TCXO) trên Hệ thống Wi-Fi Mesh Stress Test @ 1000 Hz (Firmware `v0.0.5`)

## 1. Cấu hình thực nghiệm
- **Thiết bị đo (DUT):** Mesh Node `94:51:DC:30:36:9C` (ESP32, firmware **`v0.0.5`**, DS3231 1-PPS nối `GPIO 26`, GPTimer 10 MHz độc lập trên **CPU1** với `IRAM-safe` + vòng hiệu chuẩn pha phân số 1-PPS trong ISR)
- **Gateway & Kênh truyền:** `GW-F4D0D8` (`78:1C:3C:F4:D0:D8`) → WebSocket Local AP (`ws://192.168.4.1/ws`) → Server `websocket-server` (`10.42.0.1:9090`)
- **Tín hiệu thử nghiệm:** Sóng Sine chuẩn biên độ $0\text{–}1000$, tần số sóng $1.000\text{ Hz}$, tần số lấy mẫu mục tiêu $f_s = 1000\text{ Hz}$ (`100` mẫu/batch, mã hóa nhị phân `MSBIN v4`)
- **Thời lượng thực đo:** **33 phút 21 giây/phiên** (`2,001.4 s` cho bài **Có 1-PPS**; `2,001.1 s` cho bài **Không 1-PPS** — khớp nhau tới 0.3 giây!)
- **Nguồn dữ liệu gốc:**
  - `stress_test_1_PPS.xlsx` (`20,015` batch, `2,001,500` mẫu, **`0` mất gói**)
  - `stress_test_No_1_PPS.xlsx` (`20,014` batch, `2,001,400` mẫu, **`0` mất gói**)

---

## 2. Bảng so sánh định lượng (Markdown)

| Chỉ số đánh giá | Không 1-PPS (ESP32 XO 40 MHz) | Có 1-PPS (ESP32 + DS3231 GPIO 26) | Mức cải thiện |
| :--- | :---: | :---: | :---: |
| **Thời lượng phiên đo (`Ref`)** | 2,001.1 s (33m 21s) | 2,001.4 s (33m 21s) | Trùng khớp 99.98% |
| **Tổng số batch nhận / mất** | 20,014 / **0 mất** | 20,015 / **0 mất** | **0.000% Packet Loss** |
| **Tổng số mẫu thu được** | 2,001,400 mẫu | 2,001,500 mẫu | Không mất mẫu nào |
| **Chu kỳ xuất batch tại Node (`Device t0`)** | **100.0000 ± 0.0000 ms** (100.00%) | **100.0000 ± 0.0000 ms** (100.00%) | 0% trượt nhịp ngắt |
| **Internal `Device vs Expected` (OLS)** | **0.00 ppm** (0.0 ms, RMSE 0.000 ms) | **0.00 ppm** (0.0 ms, RMSE 0.000 ms) | Đồng bộ tuyệt đối |
| **Độ trôi đồng hồ Node vs Ref (P98 lọc jitter)** | **+19.81 ppm** ($R^2 = 0.9925$) | **+2.40 ppm** ($R^2 = 0.7585$) | **Giảm 8.25× (−87.9%)** |
| **Độ trôi tốc độ lấy mẫu 1 kHz vs Ref (P98)** | **+19.81 ppm** ($R^2 = 0.9925$) | **+2.40 ppm** ($R^2 = 0.7585$) | **Giảm 8.25× (−87.9%)** |
| **Độ trôi MAX Envelope** | +19.83 ppm ($R^2 = 0.9940$) | +2.47 ppm ($R^2 = 0.8077$) | **Giảm 8.03×** |
| **Sai số tích lũy thực sau 33m 21s (P98)** | **+40.0 ms** (40 mẫu / 14.4°) | **+4.0 ms** (4 mẫu / 1.4°) | **Giảm 10.0×** |
| **Sai số tích lũy thực sau 33m 21s (MAX)** | +40.0 ms | +3.0 ms | **Giảm 13.3×** |
| **Ngoại suy sai số sau 1 giờ** | +71.3 ms (71.3 mẫu) | +8.6 ms (8.6 mẫu) | **Giảm 8.25×** |
| **Ngoại suy sai số sau 6 giờ** | +428 ms (154° ≈ ngược pha) | +52 ms (18.7°) | **Giảm 8.25×** |
| **Ngoại suy sai số sau 24 giờ** | **+1.712 giây** (1,712 mẫu) | **+0.207 giây** (207 mẫu) | **Giảm 8.25×** |
| **Jitter truyền mạng (`Server Rx` $\sigma$ / P95)** | 122.2 ms / 246 ms | 97.8 ms / 245 ms | Tải mạng ổn định |
| **Biên độ sóng Sine (Min / Max / Avg)** | 0 / 1000 / 499.5198 | 0 / 1000 / 499.5198 | Chính xác tuyệt đối |

---

## 3. Bộ biểu đồ trực quan

### Hình 1: Đường trôi đồng hồ & tốc độ lấy mẫu theo thời gian (P98 Jitter-Free Envelope)
![So sánh độ trôi đồng hồ P98](./1pps_stress_test_analysis/fig1_clock_drift_envelope.png)

### Hình 2: So sánh chồng 2 sóng Sine theo thời gian (0 phút → 33m 21s thực đo → 6 giờ ngoại suy)
![Chồng sóng Sine lệch pha](./1pps_stress_test_analysis/fig2_sine_phase_overlay.png)

### Hình 3: Phân bố Jitter mạng (`Server Rx`) và Độ ổn định Chu kỳ Batch tại Node (`Device t0`)
![Phân bố Jitter và chu kỳ Batch](./1pps_stress_test_analysis/fig3_jitter_and_dt_distribution.png)

### Hình 4: Sai số thời gian tích lũy và độ lệch mẫu @ 1000 Hz (Thực đo & Ngoại suy)
![Sai số tích lũy và ngoại suy](./1pps_stress_test_analysis/fig4_cumulative_error_projection.png)

---

## 4. Điểm nổi bật của bản nâng cấp `v0.0.5`
1. **Cả đồng hồ thời gian thực (`Device Clock`) lẫn tần số lấy mẫu 1000 Hz (`Sample Rate`) đều giảm độ trôi 8.25×:**
   - Khi **tắt 1-PPS**, thạch anh 40 MHz nội của ESP32 chạy nhanh tuyến tính cực kỳ rõ nét ở mức **`+19.81 ppm`** ($R^2 = 0.9925$), tích lũy **`+40.0 ms`** (lệch 40 mẫu @ 1 kHz) chỉ sau 33 phút 21 giây.
   - Khi **bật 1-PPS**, độ trôi rơi xuống còn **`+2.40 ppm`** và sai số tích lũy thực sau 33 phút 21 giây chỉ là **`+4.0 ms`** (**giảm 10.0×**). Phần ~`2.4 ppm` dư này nằm trọn trong sai số kết hợp giữa DS3231 TCXO ($\pm 2\text{ ppm}$) và đồng hồ máy tính Ubuntu chạy cục bộ offline không có NTP Internet.
2. **Độ tin cậy truyền tải & thời gian thực đạt mức tuyệt đối trên firmware `v0.0.5`:**
   - **`0.000%` Packet Loss** trên toàn bộ hơn **4,002,900 mẫu** (20,015 + 20,014 batch liên tục không đứt quãng).
   - **100.00% batch đạt chu kỳ `100 ms` chính xác** (`std = 0.0000 ms`, `Internal Device vs Expected = 0.00 ppm`), giải quyết hoàn toàn lỗi trượt `-254 ppm` của phiên bản `v0.0.3` trước đó nhờ tách GPTimer 10 MHz sang **CPU1** (`IRAM-safe`), chuyển bộ đếm CPU load sang lock-free và áp dụng tinh chỉnh `alarm_count` an toàn ngay bên trong ISR.

---

## 5. Mã bảng LaTeX sẵn sàng dán vào luận văn
File nguồn riêng: `Report/1pps_stress_test_analysis/bang_so_sanh_1pps_stresstest.tex`
