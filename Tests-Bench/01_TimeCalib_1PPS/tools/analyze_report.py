#!/usr/bin/env python3
"""
TimeCalibBenchmark - Log Capture, Statistical Analysis & Report Plot Generator.

Usage:
  1) Analyze an existing log/CSV file copied from `idf.py monitor`:
       python tools/analyze_report.py --input raw_log.txt --out results

  2) Capture directly from ESP32 Serial port for N seconds, save CSV and plot:
       python tools/analyze_report.py --port COM5 --baud 115200 --duration 600 --out results

Dependencies:
  pip install matplotlib numpy pyserial
  (pyserial is only required when using --port)
"""

import argparse
import csv
import math
import os
import sys
from pathlib import Path


EXPECTED_COLUMNS = [
    "N_s",
    "dt_us",
    "inst_drift_ppm",
    "avg_drift_ppm",
    "cum_err_esp_us",
    "dt_avg_us",
    "residual_pps_us",
    "ds3231_temp_c",
]


def capture_from_serial(port: str, baud: int, duration: int, out_csv: Path) -> Path:
    try:
        import serial  # type: ignore
    except ImportError:
        print("ERROR: pyserial is required for --port mode. Install via: pip install pyserial")
        sys.exit(1)

    print(f"[Serial] Opening {port} @ {baud} baud (target duration: {duration} s)...")
    rows = []
    with serial.Serial(port, baud, timeout=2.0) as ser:
        while True:
            raw = ser.readline()
            if not raw:
                continue
            line = raw.decode("utf-8", errors="replace").strip()
            if not line:
                continue
            if line.startswith("CSV,"):
                parts = line.split(",")[1:]
                if parts and parts[0] == "N_s":
                    continue
                if len(parts) == len(EXPECTED_COLUMNS):
                    rows.append(parts)
                    n_s = int(parts[0])
                    if n_s % 10 == 0 or n_s <= 5:
                        print(
                            f"  N={n_s:4d}s | drift={float(parts[3]):+7.2f} ppm | "
                            f"cum_err={int(parts[4]):+8d} us | residual={float(parts[6]):+6.2f} us | "
                            f"T={float(parts[7]):.2f} C"
                        )
                    if duration > 0 and n_s >= duration:
                        print(f"[Serial] Reached N={n_s}s. Stopping capture.")
                        break
            elif "FINAL BENCHMARK REPORT" in line or "ERROR" in line or "WARN" in line:
                print(f"  [ESP32] {line}")

    out_csv.parent.mkdir(parents=True, exist_ok=True)
    with out_csv.open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(EXPECTED_COLUMNS)
        writer.writerows(rows)
    print(f"[Serial] Saved {len(rows)} rows to {out_csv}")
    return out_csv


def parse_input_file(path: Path):
    data = {col: [] for col in EXPECTED_COLUMNS}
    with path.open("r", encoding="utf-8", errors="replace") as f:
        for line in f:
            s = line.strip()
            if not s:
                continue
            # Support both raw monitor logs ("CSV,1,...") and clean CSV ("1,...")
            if s.startswith("CSV,"):
                s = s[4:]
            parts = [p.strip() for p in s.split(",")]
            if len(parts) != len(EXPECTED_COLUMNS):
                continue
            if parts[0] == "N_s":
                continue
            try:
                data["N_s"].append(int(parts[0]))
                data["dt_us"].append(int(parts[1]))
                data["inst_drift_ppm"].append(float(parts[2]))
                data["avg_drift_ppm"].append(float(parts[3]))
                data["cum_err_esp_us"].append(int(parts[4]))
                data["dt_avg_us"].append(float(parts[5]))
                data["residual_pps_us"].append(float(parts[6]))
                data["ds3231_temp_c"].append(float(parts[7]))
            except ValueError:
                continue

    if not data["N_s"]:
        print(f"ERROR: No valid CSV rows found in {path}")
        sys.exit(1)
    return data


def compute_metrics(data, fs1=1000, fs2=10000):
    n_list = data["N_s"]
    n_total = n_list[-1]
    cum_err_us = data["cum_err_esp_us"][-1]
    avg_drift_ppm = cum_err_us / n_total
    inst_drifts = data["inst_drift_ppm"]

    # Exclude k=1 where dt_avg was seeded (residual_pps_us == 0 by definition)
    residuals = [r for n, r in zip(n_list, data["residual_pps_us"]) if n >= 2]
    abs_res = [abs(r) for r in residuals]

    mae_us = sum(abs_res) / len(abs_res) if abs_res else 0.0
    rmse_us = math.sqrt(sum(r * r for r in residuals) / len(residuals)) if residuals else 0.0
    peak_jitter_us = max(abs_res) if abs_res else 0.0
    p95_jitter_us = sorted(abs_res)[int(0.95 * (len(abs_res) - 1))] if abs_res else 0.0

    slip_fs1 = abs(cum_err_us) / 1e6 * fs1
    slip_fs2 = abs(cum_err_us) / 1e6 * fs2

    improvement_internal = (abs(cum_err_us) / peak_jitter_us) if peak_jitter_us > 1e-9 else 0.0
    improvement_utc = abs(avg_drift_ppm) / 2.0

    err_1h_ms = abs(avg_drift_ppm) * 3.6
    err_24h_s = abs(avg_drift_ppm) * 86400.0 / 1e6
    slip_1h_fs1 = (err_1h_ms / 1000.0) * fs1
    slip_1h_fs2 = (err_1h_ms / 1000.0) * fs2

    temps = data["ds3231_temp_c"]
    return {
        "n_total": n_total,
        "rows": len(n_list),
        "cum_err_us": cum_err_us,
        "cum_err_ms": cum_err_us / 1000.0,
        "avg_drift_ppm": avg_drift_ppm,
        "min_inst_drift_ppm": min(inst_drifts),
        "max_inst_drift_ppm": max(inst_drifts),
        "mae_us": mae_us,
        "rmse_us": rmse_us,
        "p95_jitter_us": p95_jitter_us,
        "peak_jitter_us": peak_jitter_us,
        "slip_fs1": slip_fs1,
        "slip_fs2": slip_fs2,
        "improvement_internal": improvement_internal,
        "improvement_utc": improvement_utc,
        "err_1h_ms": err_1h_ms,
        "err_24h_s": err_24h_s,
        "slip_1h_fs1": slip_1h_fs1,
        "slip_1h_fs2": slip_1h_fs2,
        "temp_min_c": min(temps),
        "temp_max_c": max(temps),
        "fs1": fs1,
        "fs2": fs2,
    }


def write_clean_csv(data, out_csv: Path):
    with out_csv.open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(EXPECTED_COLUMNS)
        for i in range(len(data["N_s"])):
            writer.writerow([data[col][i] for col in EXPECTED_COLUMNS])


def write_reports(m: dict, out_dir: Path):
    md_path = out_dir / "report_summary.md"
    tex_path = out_dir / "report_table.tex"

    md_content = f"""# Báo cáo Kiểm chứng Hiệu chuẩn Thời gian ESP32 + DS3231 (1 PPS - GPIO 26)

- **Tổng thời gian đo ($N$):** {m['n_total']} giây ({m['n_total'] / 60.0:.1f} phút)
- **Dải nhiệt độ DS3231 TCXO:** {m['temp_min_c']:.2f} °C – {m['temp_max_c']:.2f} °C ($\\Delta T = {m['temp_max_c'] - m['temp_min_c']:.2f}$ °C)

## Bảng so sánh định lượng

| Chỉ số đánh giá | ESP32 tự chạy (XO 40 MHz) | ESP32 + DS3231 1 PPS (GPIO 26) | Mức cải thiện |
| :--- | :---: | :---: | :---: |
| **Độ trôi tần số trung bình** | {m['avg_drift_ppm']:+.2f} ppm (min {m['min_inst_drift_ppm']:+.1f} / max {m['max_inst_drift_ppm']:+.1f}) | $\\le \\pm 2.00$ ppm (TCXO) | **{m['improvement_utc']:.1f}×** (so với UTC) |
| **Sai số tích lũy sau {m['n_total']} s** | {m['cum_err_us']:+,d} µs ({m['cum_err_ms']:+.3f} ms) | MAE = {m['mae_us']:.2f} µs, Peak = {m['peak_jitter_us']:.2f} µs | **{m['improvement_internal']:.0f}×** (nội bộ) |
| **RMSE / P95 Jitter dư** | Tích lũy tuyến tính | RMSE = {m['rmse_us']:.2f} µs / P95 = {m['p95_jitter_us']:.2f} µs | Không tích lũy |
| **Độ lệch mẫu @ {m['fs1']} Hz (sau {m['n_total']} s)** | {m['slip_fs1']:.2f} mẫu | 0 mẫu (nội bộ) | — |
| **Độ lệch mẫu @ {m['fs2']} Hz (sau {m['n_total']} s)** | {m['slip_fs2']:.2f} mẫu | 0 mẫu (nội bộ) | — |
| **Ngoại suy sai số sau 1 giờ** | {m['err_1h_ms']:.2f} ms ({m['slip_1h_fs1']:.1f} mẫu @ {m['fs1']} Hz) | $\\le 7.20$ ms (UTC) / < {m['peak_jitter_us']:.1f} µs (nội bộ) | **{m['improvement_utc']:.1f}×** |
| **Ngoại suy sai số sau 24 giờ** | {m['err_24h_s']:.3f} giây | $\\le 0.173$ giây (UTC) | **{m['improvement_utc']:.1f}×** |
"""
    md_path.write_text(md_content, encoding="utf-8")

    tex_content = rf"""% Chèn bảng này vào chương Đánh giá của báo cáo LaTeX (cần gói booktabs)
\begin{{table}}[H]
\centering
\caption{{So sánh hiệu năng đồng hồ ESP32 tự chạy và ESP32 khóa 1 PPS từ DS3231 ($N = {m['n_total']}$ giây, $T = {m['temp_min_c']:.1f}\text{{--}}{m['temp_max_c']:.1f}\,^\circ\text{{C}}$)}}
\label{{tab:time_calib_benchmark}}
\begin{{tabular}}{{l c c}}
\toprule
\textbf{{Chỉ số đánh giá}} & \textbf{{ESP32 tự chạy (XO 40 MHz)}} & \textbf{{ESP32 + DS3231 1 PPS}} \\
\midrule
Độ trôi tần số trung bình & ${m['avg_drift_ppm']:+.2f}$ ppm & $\le \pm 2.00$ ppm (TCXO) \\
Sai số tích lũy sau {m['n_total']} s & ${m['cum_err_ms']:+.3f}$ ms (${m['cum_err_us']:+,d}\,\mu\text{{s}}$) & MAE $= {m['mae_us']:.2f}\,\mu\text{{s}}$, Max $= {m['peak_jitter_us']:.2f}\,\mu\text{{s}}$ \\
Độ lệch mẫu @ {m['fs1']} Hz (sau {m['n_total']} s) & {m['slip_fs1']:.2f} mẫu & 0 mẫu (nội bộ) \\
Độ lệch mẫu @ {m['fs2']} Hz (sau {m['n_total']} s) & {m['slip_fs2']:.2f} mẫu & 0 mẫu (nội bộ) \\
Ngoại suy sai số sau 1 giờ & {m['err_1h_ms']:.2f} ms & $\le 7.20$ ms (UTC) / $< {m['peak_jitter_us']:.1f}\,\mu\text{{s}}$ (nội bộ) \\
Ngoại suy sai số sau 24 giờ & {m['err_24h_s']:.3f} giây & $\le 0.173$ giây (UTC) \\
\bottomrule
\end{{tabular}}
\end{{table}}
"""
    tex_path.write_text(tex_content, encoding="utf-8")
    print(f"[Report] Written {md_path}")
    print(f"[Report] Written {tex_path}")


def generate_plots(data, m: dict, out_dir: Path):
    try:
        import matplotlib.pyplot as plt  # type: ignore
    except ImportError:
        print("WARN: matplotlib not installed -> skipping plots. Install via: pip install matplotlib")
        return

    n = data["N_s"]
    cum_err_ms = [v / 1000.0 for v in data["cum_err_esp_us"]]
    res_us = data["residual_pps_us"]
    inst_drift = data["inst_drift_ppm"]
    avg_drift = data["avg_drift_ppm"]
    temps = data["ds3231_temp_c"]

    # Plot 1: Accumulated ESP32 Error vs Locked 1-PPS Residual Error
    fig, (ax1, ax2) = plt.subplots(2, 1, figsize=(10, 6.5), sharex=True)
    ax1.plot(n, cum_err_ms, color="#d62728", linewidth=1.8, label="ESP32 Free-running Accumulated Error (ms)")
    ax1.set_ylabel("Accumulated Error (ms)")
    ax1.set_title(
        f"ESP32 Free-running Clock vs DS3231 1-PPS Locked Clock (N = {m['n_total']} s, Drift = {m['avg_drift_ppm']:+.2f} ppm)"
    )
    ax1.grid(True, linestyle="--", alpha=0.4)
    ax1.legend(loc="upper left")

    ax2.plot(n[1:], res_us[1:], color="#1f77b4", linewidth=1.0, label="1-PPS Locked Residual Error $e_k$ (µs)")
    ax2.axhline(0.0, color="black", linewidth=0.8, linestyle="-")
    ax2.axhline(m["mae_us"], color="#2ca02c", linewidth=1.0, linestyle="--", label=f"MAE = ±{m['mae_us']:.2f} µs")
    ax2.axhline(-m["mae_us"], color="#2ca02c", linewidth=1.0, linestyle="--")
    ax2.set_xlabel("Elapsed Time N (seconds)")
    ax2.set_ylabel("Residual Error $e_k$ (µs)")
    ax2.grid(True, linestyle="--", alpha=0.4)
    ax2.legend(loc="upper right")
    fig.tight_layout()
    p1 = out_dir / "plot_error_comparison.png"
    fig.savefig(p1, dpi=300)
    plt.close(fig)

    # Plot 2: Frequency Drift (ppm) vs DS3231 Temperature (Thermal Drift Test)
    fig, ax1 = plt.subplots(figsize=(10, 4.8))
    l1 = ax1.plot(n, inst_drift, color="#ff7f0e", alpha=0.45, linewidth=0.9, label="Instantaneous Drift (ppm)")
    l2 = ax1.plot(n, avg_drift, color="#d62728", linewidth=1.8, label="Cumulative Avg Drift (ppm)")
    ax1.set_xlabel("Elapsed Time N (seconds)")
    ax1.set_ylabel("ESP32 Frequency Drift (ppm)", color="#d62728")
    ax1.tick_params(axis="y", labelcolor="#d62728")
    ax1.grid(True, linestyle="--", alpha=0.4)

    ax2 = ax1.twinx()
    l3 = ax2.plot(n, temps, color="#1f77b4", linewidth=1.5, linestyle="--", label="DS3231 TCXO Temp (°C)")
    ax2.set_ylabel("Board / DS3231 Temperature (°C)", color="#1f77b4")
    ax2.tick_params(axis="y", labelcolor="#1f77b4")

    lines = l1 + l2 + l3
    labels = [l.get_label() for l in lines]
    ax1.legend(lines, labels, loc="lower left")
    ax1.set_title("ESP32 Crystal Thermal Drift vs DS3231 Temperature")
    fig.tight_layout()
    p2 = out_dir / "plot_drift_vs_temp.png"
    fig.savefig(p2, dpi=300)
    plt.close(fig)

    # Plot 3: Residual Error Distribution Histogram
    residuals = [r for k, r in zip(n, res_us) if k >= 2]
    if residuals:
        fig, ax = plt.subplots(figsize=(8, 4.5))
        ax.hist(residuals, bins=30, color="#1f77b4", edgecolor="white", alpha=0.85)
        ax.axvline(0.0, color="black", linewidth=1.0)
        ax.axvline(m["mae_us"], color="#2ca02c", linestyle="--", label=f"+MAE ({m['mae_us']:.2f} µs)")
        ax.axvline(-m["mae_us"], color="#2ca02c", linestyle="--", label=f"-MAE (-{m['mae_us']:.2f} µs)")
        ax.set_xlabel("Residual Prediction Error $e_k$ (µs)")
        ax.set_ylabel("Count (seconds)")
        ax.set_title(
            f"1-PPS Residual Error Distribution (MAE={m['mae_us']:.2f} µs, RMSE={m['rmse_us']:.2f} µs, Peak={m['peak_jitter_us']:.2f} µs)"
        )
        ax.grid(True, linestyle="--", alpha=0.4)
        ax.legend()
        fig.tight_layout()
        p3 = out_dir / "plot_residual_hist.png"
        fig.savefig(p3, dpi=300)
        plt.close(fig)

    print(f"[Plot] Saved plots in {out_dir}")


def main():
    parser = argparse.ArgumentParser(
        description="Analyze ESP32 vs DS3231 1-PPS Time Calibration Benchmark logs."
    )
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--input", type=str, help="Path to saved Serial monitor log or CSV file")
    group.add_argument("--port", type=str, help="Serial COM port to capture live data (e.g. COM5)")
    parser.add_argument("--baud", type=int, default=115200, help="Serial baudrate (default: 115200)")
    parser.add_argument("--duration", type=int, default=600, help="Capture duration in seconds for --port mode")
    parser.add_argument("--out", type=str, default="results", help="Output directory for CSV, plots and reports")
    parser.add_argument("--fs1", type=int, default=1000, help="Sampling rate #1 in Hz (default: 1000)")
    parser.add_argument("--fs2", type=int, default=10000, help="Sampling rate #2 in Hz (default: 10000)")
    args = parser.parse_args()

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    if args.port:
        csv_path = out_dir / "benchmark_data.csv"
        capture_from_serial(args.port, args.baud, args.duration, csv_path)
        input_path = csv_path
    else:
        input_path = Path(args.input)

    data = parse_input_file(input_path)
    clean_csv = out_dir / "benchmark_clean.csv"
    write_clean_csv(data, clean_csv)
    metrics = compute_metrics(data, fs1=args.fs1, fs2=args.fs2)
    write_reports(metrics, out_dir)
    generate_plots(data, metrics, out_dir)

    print("\n=== DONE ===")
    print(f"  Avg Drift        : {metrics['avg_drift_ppm']:+.3f} ppm")
    print(f"  Accumulated Err  : {metrics['cum_err_us']:+,d} us ({metrics['cum_err_ms']:+.3f} ms)")
    print(f"  1-PPS MAE / Peak : {metrics['mae_us']:.3f} us / {metrics['peak_jitter_us']:.3f} us")
    print(f"  Outputs saved to : {out_dir.resolve()}")


if __name__ == "__main__":
    main()
