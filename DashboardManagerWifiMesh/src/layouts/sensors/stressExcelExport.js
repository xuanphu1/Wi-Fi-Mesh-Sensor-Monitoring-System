import * as XLSX from "xlsx";

const INITIAL_CAPACITY = 16384;
const MAX_STORED_SAMPLES = 2_000_000;
const MAX_BATCH_LOG = 200_000;
const EXCEL_SHEET_MAX_ROWS = 500_000;

/**
 * Memory-efficient typed-array ring/growing buffer for high-rate stress test
 * telemetry (up to 10,000 Hz without GC pauses).
 */
export class StressRecordingBuffer {
  constructor() {
    this.capacity = INITIAL_CAPACITY;
    this.length = 0;
    this.totalSamplesReceived = 0;
    this.timestampsMs = new Float64Array(this.capacity);
    this.values = new Float32Array(this.capacity);
    this.seqs = new Uint32Array(this.capacity);
    this.ratesHz = new Uint16Array(this.capacity);
    this.batchLog = []; // { seq, sampleStart, count, rateHz, deviceT0Ms, serverRxMs, pcArrivalMs }
    this.lossMarks = []; // { index, expectedSeq, actualSeq, missingBatches, timestampMs }
    this.min = Infinity;
    this.max = -Infinity;
    this.sum = 0;
    this.droppedOverflow = 0;
    this.lastSeq = 0;
    this.lastEndTsMs = null;
  }

  _ensureCapacity(needed) {
    if (needed <= this.capacity) return;
    let nextCap = this.capacity;
    while (nextCap < needed) {
      nextCap = Math.min(MAX_STORED_SAMPLES, nextCap * 2);
      if (nextCap === MAX_STORED_SAMPLES) break;
    }
    if (nextCap <= this.capacity) return;

    const nextTs = new Float64Array(nextCap);
    nextTs.set(this.timestampsMs.subarray(0, this.length));
    this.timestampsMs = nextTs;

    const nextVals = new Float32Array(nextCap);
    nextVals.set(this.values.subarray(0, this.length));
    this.values = nextVals;

    const nextSeqs = new Uint32Array(nextCap);
    nextSeqs.set(this.seqs.subarray(0, this.length));
    this.seqs = nextSeqs;

    const nextRates = new Uint16Array(nextCap);
    nextRates.set(this.ratesHz.subarray(0, this.length));
    this.ratesHz = nextRates;

    this.capacity = nextCap;
  }

  appendBatch({ samples, seq, rateHz, batchArrivalMs, serverRxMs, t0Ms }) {
    if (!Array.isArray(samples) || samples.length === 0) return 0;

    const count = samples.length;
    const safeRate = Number.isFinite(Number(rateHz)) && Number(rateHz) > 0 ? Number(rateHz) : 1;
    const seqNum = Number.isFinite(Number(seq)) ? Math.max(0, Math.floor(Number(seq))) : 0;
    const hasValidDeviceClock =
      Number.isFinite(Number(t0Ms)) && Number(t0Ms) >= 1577836800000;
    const hasValidServerClock =
      Number.isFinite(Number(serverRxMs)) && Number(serverRxMs) >= 1577836800000;
    const pcMs = Number.isFinite(Number(batchArrivalMs)) ? Number(batchArrivalMs) : Date.now();

    // Always log raw per-batch timestamps (device t0Ms + Linux Server NTP rx ms + PC arrival ms)
    // for accurate 1-PPS clock-drift analysis even if waveform sample buffer reaches MAX_STORED_SAMPLES.
    if (this.batchLog.length < MAX_BATCH_LOG) {
      this.batchLog.push({
        seq: seqNum,
        sampleStart: this.totalSamplesReceived + 1,
        count,
        rateHz: safeRate,
        deviceT0Ms: hasValidDeviceClock ? Number(t0Ms) : 0,
        serverRxMs: hasValidServerClock ? Number(serverRxMs) : 0,
        pcArrivalMs: pcMs,
      });
    }
    this.totalSamplesReceived += count;

    const available = MAX_STORED_SAMPLES - this.length;
    if (available <= 0) {
      this.droppedOverflow += count;
      return 0;
    }

    const toWrite = Math.min(count, available);
    if (toWrite < count) {
      this.droppedOverflow += count - toWrite;
    }

    this._ensureCapacity(this.length + toWrite);

    const dtMs = 1000 / safeRate;
    const rateInt = Math.min(65535, Math.max(0, Math.round(safeRate)));

    // Keep oscilloscope sample timestamps strictly monotonic on the hardware sample clock (1000 / safeRate ms)
    // so FreeRTOS/Wi-Fi dequeue jitter in device t0Ms never causes batches to overlap backwards.
    // Raw unsmoothed per-batch timestamps are preserved intact in this.batchLog ("Batch_Timing" sheet).
    const rawBaseMs = hasValidDeviceClock
      ? Number(t0Ms)
      : pcMs - Math.max(0, count - 1) * dtMs;

    let baseTimeMs = rawBaseMs;
    if (this.length > 0 && this.lastEndTsMs !== null) {
      if (seqNum > 0 && this.lastSeq > 0 && seqNum > this.lastSeq) {
        const missingBatches = seqNum - this.lastSeq - 1;
        baseTimeMs = this.lastEndTsMs + dtMs + missingBatches * count * dtMs;
      } else {
        baseTimeMs = Math.max(rawBaseMs, this.lastEndTsMs + dtMs);
      }
    }

    const startIdx = this.length;
    for (let i = 0; i < toWrite; i++) {
      const val = Number(samples[i]);
      const safeVal = Number.isFinite(val) ? val : 0;
      const idx = startIdx + i;
      this.timestampsMs[idx] = baseTimeMs + i * dtMs;
      this.values[idx] = safeVal;
      this.seqs[idx] = seqNum;
      this.ratesHz[idx] = rateInt;

      if (safeVal < this.min) this.min = safeVal;
      if (safeVal > this.max) this.max = safeVal;
      this.sum += safeVal;
    }

    this.lastEndTsMs = baseTimeMs + (toWrite - 1) * dtMs;
    if (seqNum > 0) this.lastSeq = seqNum;
    this.length += toWrite;
    return toWrite;
  }

  recordLossMark(expectedSeq, actualSeq, missingBatches, timestampMs) {
    if (this.lossMarks.length >= 2000) return;
    this.lossMarks.push({
      index: Math.max(0, this.length - 1),
      expectedSeq,
      actualSeq,
      missingBatches,
      timestampMs,
    });
  }

  getStats() {
    if (this.length === 0) {
      return { min: null, max: null, avg: null };
    }
    return {
      min: this.min,
      max: this.max,
      avg: this.sum / this.length,
    };
  }
}

export function formatTimestampWithMs(epochMs) {
  if (!Number.isFinite(epochMs)) return "";
  const d = new Date(epochMs);
  if (!Number.isFinite(d.getTime())) return "";
  const pad2 = (n) => String(n).padStart(2, "0");
  const pad3 = (n) => String(Math.floor(n)).padStart(3, "0");
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${pad3(d.getMilliseconds())}`
  );
}

export function formatFileStamp(epochMs) {
  const d = new Date(epochMs || Date.now());
  const pad2 = (n) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_` +
    `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`
  );
}

function computeOlsSlopePpm(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 5) return null;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i];
    sumY += ys[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    num += dx * (ys[i] - meanY);
    den += dx * dx;
  }
  if (den <= 0) return null;
  return (num / den) * 1e6;
}

function computeUpperEnvelopePpm(xsMs, ysMs, binMs = 30000) {
  const n = Math.min(xsMs.length, ysMs.length);
  if (n < 20) return computeOlsSlopePpm(xsMs, ysMs);
  const totalSpan = xsMs[n - 1] - xsMs[0];
  if (totalSpan < binMs * 2) return computeOlsSlopePpm(xsMs, ysMs);

  const bins = new Map();
  for (let i = 0; i < n; i++) {
    const bIdx = Math.floor((xsMs[i] - xsMs[0]) / binMs);
    let arr = bins.get(bIdx);
    if (!arr) {
      arr = [];
      bins.set(bIdx, arr);
    }
    arr.push(ysMs[i]);
  }

  const envX = [];
  const envY = [];
  Array.from(bins.keys())
    .sort((a, b) => a - b)
    .forEach((bIdx) => {
      const arr = bins.get(bIdx);
      if (!arr || arr.length < 10) return;
      arr.sort((a, b) => a - b);
      const p98Idx = Math.min(arr.length - 1, Math.floor(arr.length * 0.98));
      envX.push(xsMs[0] + (bIdx + 0.5) * binMs);
      envY.push(arr[p98Idx]);
    });

  return envX.length >= 3 ? computeOlsSlopePpm(envX, envY) : computeOlsSlopePpm(xsMs, ysMs);
}

/**
 * Generates and downloads an authentic multi-sheet Microsoft Excel (.xlsx) workbook
 * containing Summary metadata, raw per-batch timing (Batch_Timing for 1-PPS drift analysis),
 * and full sample-by-sample values + timestamp column.
 * Safe to call both while a stress test is actively running and after stopping.
 */
export function exportStressSessionToExcel(session) {
  if (!session || !session.buffer) {
    throw new Error("No stress test recording data available.");
  }

  const buf = session.buffer;
  // Snapshot lengths so concurrent incoming WS frames do not mutate bounds during export
  const totalSamples = buf.length;
  const batchCount = Array.isArray(buf.batchLog) ? buf.batchLog.length : 0;
  const stats = buf.getStats();
  const exportAtMs = session.stoppedAtMs || Date.now();
  const startMs = session.startedAtMs || (totalSamples > 0 ? buf.timestampsMs[0] : exportAtMs);
  const durationSec = Math.max(0, (exportAtMs - startMs) / 1000);
  const totalBatchesExpected = session.batchesRx + session.lostBatches;
  const lossPct =
    totalBatchesExpected > 0 ? (session.lostBatches / totalBatchesExpected) * 100 : 0;
  const avgActualHz = durationSec > 0.05 ? totalSamples / durationSec : 0;

  // Prefer Linux Server NTP timestamp (serverRxMs) over Windows browser Date.now() when available
  const useServerRef =
    batchCount > 0 &&
    buf.batchLog[0].serverRxMs > 0 &&
    buf.batchLog[batchCount - 1].serverRxMs > 0;
  const refLabel = useServerRef ? "Server Linux (NTP)" : "PC Browser (Fallback)";

  // Build Batch_Timing rows + drift metrics vs Reference Wall Clock
  const batchHeader = [
    "Batch #",
    "Seq",
    "Sample Start #",
    "Batch Samples",
    "Rate (Hz)",
    "Device t0 (ISO)",
    "Device t0 (epoch ms)",
    "Server Linux Rx (ISO)",
    "Server Linux Rx (epoch ms)",
    "PC Browser Rx (ISO)",
    "PC Browser Rx (epoch ms)",
    "Expected Elapsed (ms)",
    "Device Elapsed (ms)",
    "Ref Elapsed (ms)",
    "Rate Drift vs Ref (ms)",
    "Device Clock vs Ref (ms)",
    "Device vs Expected (ms)",
  ];
  const batchRows = new Array(batchCount + 1);
  batchRows[0] = batchHeader;

  const refElapsedArr = [];
  const rateDriftArr = [];
  const devClockDriftArr = [];
  const devExpectedXArr = [];
  const devVsExpectedArr = [];
  let endRateDriftMs = null;
  let endDevClockDriftMs = null;
  let endDevVsExpectedMs = null;

  if (batchCount > 0) {
    const firstBatch = buf.batchLog[0];
    const firstSeq = firstBatch.seq;
    const firstRefMs = useServerRef ? firstBatch.serverRxMs : firstBatch.pcArrivalMs;
    const firstDevT0 = firstBatch.deviceT0Ms;
    let cumExpectedSamples = 0;
    let prevSeq = firstSeq;

    for (let i = 0; i < batchCount; i++) {
      const b = buf.batchLog[i];
      if (i > 0) {
        if (b.seq > prevSeq && prevSeq > 0) {
          cumExpectedSamples += (b.seq - prevSeq) * b.count;
        } else {
          cumExpectedSamples += b.count;
        }
        prevSeq = b.seq;
      }

      const refMs =
        useServerRef && b.serverRxMs > 0 ? b.serverRxMs : b.pcArrivalMs;
      const expectedElapsedMs = b.rateHz > 0 ? (cumExpectedSamples * 1000) / b.rateHz : 0;
      const refElapsedMs = refMs - firstRefMs;
      const hasDev = firstDevT0 > 0 && b.deviceT0Ms > 0;
      const devElapsedMs = hasDev ? b.deviceT0Ms - firstDevT0 : null;
      const rateDriftMs = expectedElapsedMs - refElapsedMs;
      const devClockDriftMs = hasDev ? devElapsedMs - refElapsedMs : null;
      const devVsExpectedMs = hasDev ? devElapsedMs - expectedElapsedMs : null;

      refElapsedArr.push(refElapsedMs);
      rateDriftArr.push(rateDriftMs);
      if (devClockDriftMs !== null) {
        devClockDriftArr.push(devClockDriftMs);
      }
      if (devVsExpectedMs !== null) {
        devExpectedXArr.push(expectedElapsedMs);
        devVsExpectedArr.push(devVsExpectedMs);
        endDevVsExpectedMs = devVsExpectedMs;
      }
      endRateDriftMs = rateDriftMs;
      if (devClockDriftMs !== null) {
        endDevClockDriftMs = devClockDriftMs;
      }

      batchRows[i + 1] = [
        i + 1,
        b.seq,
        b.sampleStart,
        b.count,
        b.rateHz,
        b.deviceT0Ms > 0 ? formatTimestampWithMs(b.deviceT0Ms) : "—",
        b.deviceT0Ms > 0 ? b.deviceT0Ms : "",
        b.serverRxMs > 0 ? formatTimestampWithMs(b.serverRxMs) : "—",
        b.serverRxMs > 0 ? b.serverRxMs : "",
        formatTimestampWithMs(b.pcArrivalMs),
        b.pcArrivalMs,
        Number(expectedElapsedMs.toFixed(3)),
        devElapsedMs !== null ? Number(devElapsedMs.toFixed(3)) : "",
        Number(refElapsedMs.toFixed(3)),
        Number(rateDriftMs.toFixed(3)),
        devClockDriftMs !== null ? Number(devClockDriftMs.toFixed(3)) : "",
        devVsExpectedMs !== null ? Number(devVsExpectedMs.toFixed(3)) : "",
      ];
    }
  }

  const measuredRateDriftPpm = computeOlsSlopePpm(refElapsedArr, rateDriftArr);
  const measuredRateDriftP98Ppm = computeUpperEnvelopePpm(refElapsedArr, rateDriftArr);
  const measuredDevClockDriftPpm =
    devClockDriftArr.length === refElapsedArr.length
      ? computeOlsSlopePpm(refElapsedArr, devClockDriftArr)
      : null;
  const measuredDevClockDriftP98Ppm =
    devClockDriftArr.length === refElapsedArr.length
      ? computeUpperEnvelopePpm(refElapsedArr, devClockDriftArr)
      : null;
  const measuredDevVsExpectedPpm =
    devVsExpectedArr.length >= 5
      ? computeOlsSlopePpm(devExpectedXArr, devVsExpectedArr)
      : null;

  const wb = XLSX.utils.book_new();

  // Sheet 1: Summary
  const summaryRows = [
    ["MSMS Stress Test Report", ""],
    ["Node MAC", session.mac || ""],
    ["Node Name", session.nodeName || session.mac || ""],
    ["Gateway ID", session.gwId || "—"],
    ["Status at Export", session.status === "running" ? "Running (Live Snapshot)" : "Completed"],
    ["Target Frequency (Hz)", session.targetHz ?? 0],
    ["Observed Avg Rate (Hz)", Number(avgActualHz.toFixed(2))],
    ["Waveform", session.wave || "triangle"],
    ["Encoding", session.encoding || "binary"],
    ["Reference Wall Clock", refLabel],
    ["Start Time", formatTimestampWithMs(startMs)],
    ["End / Snapshot Time", formatTimestampWithMs(exportAtMs)],
    ["Duration (s)", Number(durationSec.toFixed(3))],
    ["Total Samples Recorded", totalSamples],
    ["Batches Logged (Batch_Timing)", batchCount],
    ["Batches Received", session.batchesRx ?? 0],
    ["Lost Batches", session.lostBatches ?? 0],
    ["Packet Loss (%)", Number(lossPct.toFixed(3))],
    ["Device-Clock Drift vs Ref (ppm, P98 Jitter-Free)", measuredDevClockDriftP98Ppm !== null ? Number(measuredDevClockDriftP98Ppm.toFixed(2)) : "—"],
    ["Sample-Rate Drift vs Ref (ppm, P98 Jitter-Free)", measuredRateDriftP98Ppm !== null ? Number(measuredRateDriftP98Ppm.toFixed(2)) : "—"],
    ["Internal Device vs Expected (ppm, OLS)", measuredDevVsExpectedPpm !== null ? Number(measuredDevVsExpectedPpm.toFixed(2)) : "—"],
    ["Device-Clock Drift vs Ref (ppm, OLS)", measuredDevClockDriftPpm !== null ? Number(measuredDevClockDriftPpm.toFixed(2)) : "—"],
    ["Sample-Rate Drift vs Ref (ppm, OLS)", measuredRateDriftPpm !== null ? Number(measuredRateDriftPpm.toFixed(2)) : "—"],
    ["End Device-Clock Drift vs Ref (ms)", endDevClockDriftMs !== null ? Number(endDevClockDriftMs.toFixed(3)) : "—"],
    ["End Sample-Rate Drift vs Ref (ms)", endRateDriftMs !== null ? Number(endRateDriftMs.toFixed(3)) : "—"],
    ["End Internal Device vs Expected (ms)", endDevVsExpectedMs !== null ? Number(endDevVsExpectedMs.toFixed(3)) : "—"],
    ["Min Value", stats.min != null ? Number(stats.min.toFixed(4)) : "—"],
    ["Max Value", stats.max != null ? Number(stats.max.toFixed(4)) : "—"],
    ["Avg Value", stats.avg != null ? Number(stats.avg.toFixed(4)) : "—"],
  ];

  const summarySheet = XLSX.utils.aoa_to_sheet(summaryRows);
  summarySheet["!cols"] = [{ wch: 46 }, { wch: 34 }];
  XLSX.utils.book_append_sheet(wb, summarySheet, "Summary");

  // Sheet 2: Batch_Timing (raw device t0Ms + Linux Server NTP rx ms + PC browser rx ms)
  const batchSheet = XLSX.utils.aoa_to_sheet(batchRows);
  batchSheet["!cols"] = [
    { wch: 10 },
    { wch: 10 },
    { wch: 15 },
    { wch: 14 },
    { wch: 10 },
    { wch: 25 },
    { wch: 19 },
    { wch: 25 },
    { wch: 22 },
    { wch: 25 },
    { wch: 20 },
    { wch: 20 },
    { wch: 18 },
    { wch: 16 },
    { wch: 20 },
    { wch: 22 },
    { wch: 22 },
  ];
  XLSX.utils.book_append_sheet(wb, batchSheet, "Batch_Timing");

  // Sheet 2+: Stress_Data (with Time column + Received Value)
  const header = [
    "Sample #",
    "Timestamp",
    "Elapsed (ms)",
    "Value",
    "Seq",
    "Rate (Hz)",
  ];

  if (totalSamples === 0) {
    const emptySheet = XLSX.utils.aoa_to_sheet([header]);
    emptySheet["!cols"] = [
      { wch: 12 },
      { wch: 26 },
      { wch: 15 },
      { wch: 14 },
      { wch: 12 },
      { wch: 12 },
    ];
    XLSX.utils.book_append_sheet(wb, emptySheet, "Stress_Data");
  } else {
    const firstTs = buf.timestampsMs[0];
    const sheetCount = Math.ceil(totalSamples / EXCEL_SHEET_MAX_ROWS);

    for (let s = 0; s < sheetCount; s++) {
      const startIdx = s * EXCEL_SHEET_MAX_ROWS;
      const endIdx = Math.min(totalSamples, startIdx + EXCEL_SHEET_MAX_ROWS);
      const rows = new Array(endIdx - startIdx + 1);
      rows[0] = header;

      for (let i = startIdx; i < endIdx; i++) {
        const tsMs = buf.timestampsMs[i];
        const elapsedMs = Math.max(0, tsMs - firstTs);
        rows[i - startIdx + 1] = [
          i + 1,
          formatTimestampWithMs(tsMs),
          Number(elapsedMs.toFixed(3)),
          Number(buf.values[i].toFixed(4)),
          buf.seqs[i],
          buf.ratesHz[i],
        ];
      }

      const dataSheet = XLSX.utils.aoa_to_sheet(rows);
      dataSheet["!cols"] = [
        { wch: 12 },
        { wch: 26 },
        { wch: 15 },
        { wch: 14 },
        { wch: 12 },
        { wch: 12 },
      ];
      const sheetName = sheetCount === 1 ? "Stress_Data" : `Stress_Data_${s + 1}`;
      XLSX.utils.book_append_sheet(wb, dataSheet, sheetName);
    }
  }

  const safeMac = String(session.mac || "node").replace(/[^a-zA-Z0-9]/g, "");
  const stamp = formatFileStamp(startMs);
  const filename = `stress_test_${safeMac}_${session.targetHz || 0}Hz_${stamp}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}
