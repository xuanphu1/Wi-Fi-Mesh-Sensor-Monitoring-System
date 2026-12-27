# Chú thích các cột dữ liệu thực nghiệm (`benchmark_data.csv`)

- **Tệp dữ liệu:** `benchmark_data.csv`
- **Tổng thời lượng phiên đo:** $21\,600\text{ s}$ ($6\text{ giờ}$)
- **Số mẫu ghi nhận:** $19\,777$ dòng (`N_s = 0 .. 19776`, tương ứng từ mốc $1\,824\text{ s}$ đến $21\,600\text{ s}$ sau giai đoạn ổn định ban đầu)
- **Hệ số lọc EMA trong benchmark:** $\alpha = 0.2$
- **Dải nhiệt độ DS3231 TCXO:** $24.25^\circ\text{C} \text{ -- } 25.75^\circ\text{C}$

---

## 1. Bảng chú thích ý nghĩa từng cột

| STT | Tên cột | Đơn vị | Mô tả chi tiết & Công thức | Ví dụ (`N_s = 1`) |
| :---: | :--- | :---: | :--- | :---: |
| 1 | `N_s` | $\text{s}$ | Chỉ số giây chuẩn 1-PPS tương đối kể từ mốc bắt đầu ghi log (`0` đến `19776`, ứng với mốc $1\,824\text{ s} \rightarrow 21\,600\text{ s}$ kể từ lúc khởi động phiên đo $6\text{ giờ}$). | `1` |
| 2 | `dt_us` | $\mu\text{s}$ | Độ dài thực tế của $1\text{ giây}$ mà bộ đếm nội ESP32 (`esp_timer`, chạy tự do bằng thạch anh $40\text{ MHz}$, **không dùng 1-PPS**) đo được giữa 2 cạnh xuống 1-PPS liên tiếp của DS3231: $\Delta t_k = t_{\text{esp}}[k] - t_{\text{esp}}[k-1]$. | `1000018` |
| 3 | `inst_drift_ppm` | $\text{ppm}$ | Độ trôi tần số tức thời của thạch anh ESP32 ở chu kỳ thứ $k$ so với chuẩn $1\,000\,000~\mu\text{s}$ của DS3231: $\delta_k = \Delta t_k - 10^6$. | `18` |
| 4 | `avg_drift_ppm` | $\text{ppm}$ | Độ trôi tần số trung bình tích lũy của thạch anh ESP32 tính từ lúc khởi chạy $t_0$: $\bar{\delta}_k = \texttt{cum\_err\_esp\_us} / t_{\text{tổng}}$ (với $t_{\text{tổng}} = 1\,824 + \texttt{N\_s}$). | `15.362` |
| 5 | `cum_err_esp_us` | $\mu\text{s}$ | Tổng sai số thời gian tích lũy của đồng hồ ESP32 khi **không dùng 1-PPS** so với chuẩn DS3231 tính từ lúc khởi động: $t_{\text{esp,elapsed}} - t_{\text{tổng}} \times 10^6$ (tăng tuyến tính từ `28017 µs` đến `334392 µs` sau $6\text{ giờ}$). | `28035` |
| 6 | `dt_avg_us` | $\mu\text{s}$ | Giá trị độ dài $1\text{ giây}$ sau khi **lọc EMA** ($\alpha = 0.2$): $\overline{\Delta t}_{\text{avg}}[k] = 0.8\,\overline{\Delta t}_{\text{avg}}[k-1] + 0.2\,\Delta t_k$. Đây là hệ số co giãn dùng để hiệu chuẩn thời gian khi bật 1-PPS. | `1000016.342` |
| 7 | `residual_pps_us` | $\mu\text{s}$ | Sai số dư tức thời của đồng hồ ESP32 **khi có hiệu chuẩn 1-PPS** tại cuối mỗi giây: $e_k = \left(\frac{\Delta t_k}{\overline{\Delta t}_{\text{avg}}[k-1]} - 1\right) \times 10^6$ (dao động quanh $0~\mu\text{s}$, không tích lũy theo thời gian). | `2.072` |
| 8 | `ds3231_temp_c` | $^\circ\text{C}$ | Nhiệt độ đo từ cảm biến nội bộ của IC DS3231 TCXO (cập nhật định kỳ mỗi $5\text{ s}$). | `24.5` |

---

## 2. Kiểm chứng minh họa công thức trên dữ liệu thực (`N_s = 0` → `N_s = 1`)

- Tại `N_s = 0` ($t_{\text{tổng}} = 1\,824\text{ s}$): `dt_avg_us = 1000015.928 µs`, `cum_err_esp_us = 28017 µs`, `avg_drift_ppm = 28017 / 1824 = 15.360 ppm`.
- Tại `N_s = 1` ($t_{\text{tổng}} = 1\,825\text{ s}$), ESP32 đo được `dt_us = 1000018 µs`:
  - **Độ trôi tức thời (`inst_drift_ppm`):** $1\,000\,018 - 1\,000\,000 = +18\text{ ppm}$.
  - **Sai số tích lũy không 1-PPS (`cum_err_esp_us`):** $28\,017 + 18 = 28\,035~\mu\text{s}$ (`+28.035 ms`).
  - **Độ trôi trung bình (`avg_drift_ppm`):** $28\,035 / 1\,825 = 15.362\text{ ppm}$.
  - **Giá trị lọc EMA (`dt_avg_us`):** $0.8 \times 1\,000\,015.928 + 0.2 \times 1\,000\,018 = 1\,000\,016.342~\mu\text{s}$.
  - **Sai số dư có 1-PPS (`residual_pps_us`):** $\left(\frac{1\,000\,018}{1\,000\,015.928} - 1\right) \times 10^6 = +2.072~\mu\text{s}$.

---

## 3. Ưu điểm khi áp dụng lọc EMA so với không áp dụng lọc EMA

Khi hiệu chuẩn chu kỳ 1 giây của ESP32 bằng xung 1-PPS, mỗi giá trị đo thô `dt_us` ($\Delta t_k$) luôn chứa **nhiễu ngẫu nhiên do độ trễ vào ngắt ISR** ($\pm 1\text{--}3~\mu\text{s}$, đôi lúc lên đến $\pm 7~\mu\text{s}$ khi trùng tác vụ Wi-Fi/I2C). Đặc biệt, nếu cạnh xung $k-1$ bị trễ $+e$, thì $\Delta t_{k-1}$ sẽ bị **dài thêm $+e$** còn $\Delta t_k$ ngay sau nó lại bị **ngắn đi $-e$** (nhiễu đối dấu).

### 3.1. So sánh định lượng trực tiếp trên chính bộ dữ liệu `benchmark_data.csv` ($N = 19\,777$ chu kỳ)

| Tiêu chí đánh giá | Không lọc EMA (dùng thẳng `dt_us` giây trước) | Có lọc EMA (`dt_avg_us`, $\alpha = 0.2$) | Mức cải thiện nhờ EMA |
| :--- | :---: | :---: | :---: |
| **Độ lệch chuẩn ($\sigma$) của ước lượng 1 giây** | $1.355~\mu\text{s}$ | **$0.452~\mu\text{s}$** | **Mịn hơn $3.00\times$** |
| **Biên độ dao động đỉnh–đỉnh (Min → Max)** | $15.000~\mu\text{s}$ (`1000008 → 1000023`) | **$3.485~\mu\text{s}$** (`1000013.8 → 1000017.3`) | **Giảm dao động $4.30\times$** |
| **Sai số tuyệt đối trung bình (MAE)** | $1.489~\mu\text{s}$ | **$1.131~\mu\text{s}$** | **Giảm $1.32\times$** |
| **Sai số quân phương (RMSE)** | $1.928~\mu\text{s}$ | **$1.429~\mu\text{s}$** | **Giảm $1.35\times$** |
| **Phân vị 95% sai số (P95)** | $4.000~\mu\text{s}$ | **$2.755~\mu\text{s}$** | **Giảm $1.45\times$** |
| **Sai số đỉnh tệ nhất (Peak)** | $15.000~\mu\text{s}$ | **$9.045~\mu\text{s}$** | **Giảm $1.66\times$ ($-39.7\%$)** |

> **Minh họa tại thời điểm nhiễu lớn nhất trong file (`N_s = 5706`):** Giây `5705` đo được `dt_us = 1000023 µs` rồi giây `5706` giật ngược về `1000008 µs` (chênh lệch $-15~\mu\text{s}$ do nhiễu đối dấu ISR). Nếu **không lọc EMA**, sai số nội suy vọt thẳng lên **`-15.00 µs`**; khi **có lọc EMA**, sai số bị nén xuống chỉ còn **`-9.04 µs`** và không làm nhiễu lan sang các giây tiếp theo.

### 3.2. 4 ưu điểm kỹ thuật cốt lõi của bộ lọc EMA

1. **Chống khuếch đại nhiễu đối dấu từ ngắt ISR:**
   Nếu không lọc mà dùng trực tiếp $\Delta t_{k-1}$ để nội suy cho giây $k$, độ trễ ngắt $+e$ ở cạnh $k-1$ làm $\Delta t_{k-1}$ tăng $+e$ và $\Delta t_k$ giảm $-e$, khiến sai số bị **nhân đôi lên $2e$**. Bộ lọc EMA chỉ nhận một phần nhỏ $\alpha \cdot e$ ($12.5\%$ với $\alpha = 1/8$ trên Node hoặc $20\%$ với $\alpha = 0.2$ trong benchmark), giảm $3\times$ độ lệch chuẩn và $4.3\times$ biên độ giật.
2. **Giữ ổn định tần số bộ định thời lấy mẫu `GPTimer` (1–10 kHz):**
   Vì hệ số chu kỳ `dt_avg_us` chỉ biến thiên cực êm trong dải $3.49~\mu\text{s}$ (thay vì nhảy giật $15~\mu\text{s}$ như `dt_us` thô), thuật toán bù pha phân số Delta-Sigma không bị kích hoạt chỉnh `alarm_count` đảo chiều liên tục theo nhiễu ngắt từng giây.
3. **Bám sát độ trôi nhiệt độ theo thời gian thực (ưu việt hơn trung bình cộng toàn cục `avg_drift_ppm`):**
   - Nếu dùng trung bình cộng tích lũy từ đầu phiên (`avg_drift_ppm`), khi nhiệt độ môi trường thay đổi sau vài giờ hoạt động, giá trị trung bình cũ chứa hàng chục nghìn mẫu quá khứ sẽ phản ứng cực chậm, gây sai số hệ thống kéo dài.
   - Lọc EMA có hằng số thời gian đáp ứng $\tau \approx 1/\alpha$ giây ($5\text{--}8\text{ s}$), vừa đủ dài để triệt nhiễu ISR tần số cao (từng giây), vừa đủ nhanh để bám mượt theo độ trôi nhiệt độ diễn ra chậm (theo phút/giờ) của thạch anh 40 MHz.
4. **Siêu nhẹ cho vi điều khiển nhúng ($O(1)$ bộ nhớ, $O(1)$ tính toán, an toàn trong ISR):**
   Khác với bộ lọc trung bình trượt cửa sổ (SMA/FIR) phải cấp phát mảng đệm và cộng dồn nhiều phần tử, lọc EMA chỉ cần lưu **duy nhất 1 biến trạng thái** (`dt_q10` 32-bit cố định) và cập nhật trong ISR bằng 1 phép trừ + 1 phép dịch bit `>> 3` + 1 phép cộng — không tốn RAM mảng, không dùng phép tính dấu phẩy động trong ngắt.

