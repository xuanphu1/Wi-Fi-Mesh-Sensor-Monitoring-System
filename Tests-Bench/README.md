# Thư mục Kiểm thử & Đánh giá (`Tests-Bench/`)

Thư mục này tập trung toàn bộ các bài kiểm thử độc lập của hệ thống **Wi-Fi Mesh Sensor Monitoring System**.  
Mỗi bài test tuân thủ cấu trúc thống nhất gồm **mã nguồn kiểm thử** và thư mục **`report/`** riêng chứa dữ liệu đo, biểu đồ, ảnh chụp và báo cáo phân tích của riêng bài test đó.

| Thư mục | Mục tiêu kiểm thử | Báo cáo riêng |
| :--- | :--- | :--- |
| `01_TimeCalib_1PPS/` | Kiểm chứng hiệu chuẩn đồng hồ & tần số lấy mẫu 1-PPS (DS3231 TCXO): đo Oscilloscope RTH1002, benchmark 6 giờ (`21,600 s`) và phân tích Stress Test 1000 Hz (`v0.0.5`). | `01_TimeCalib_1PPS/report/` (`Bao_cao_Kiem_chung_Dong_bo_1PPS.pdf`, `Bao_cao_Danh_gia_1PPS_StressTest.md`, `benchmark_data.csv`, `chu_thich_cot_du_lieu.md`) |
| `02_Mesh_StressTest/` | Tool Python kiểm thử tải sóng tam giác / tốc độ cao qua mạng Wi-Fi Mesh (`triangle_stress_test.py`). | `02_Mesh_StressTest/report/` |
| `03_Server_Check/` | Firmware ESP32 kiểm thử kết nối WebSocket Server và hiển thị màn hình OLED (`CheckServer.c`). | `03_Server_Check/report/` |
| `04_SD_Storage_Outage/` | Kiểm thử cơ chế lưu trữ thẻ nhớ SD nhị phân (`MSBIN v4/v5`), mất kết nối & gửi bù dữ liệu. | `04_SD_Storage_Outage/report/` (`Bao_cao_Luu_tru_SD_va_Giam_sat_Ket_noi.md`) |
