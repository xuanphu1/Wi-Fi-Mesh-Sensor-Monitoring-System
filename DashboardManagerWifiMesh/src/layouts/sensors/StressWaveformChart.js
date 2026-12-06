import { useEffect, useRef, useState, useCallback } from "react";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import Button from "@mui/material/Button";
import { IoContractOutline, IoAddOutline, IoRemoveOutline } from "react-icons/io5";

import { TOKENS, monoSx } from "assets/theme/surfaceStyles";
import { useLanguage } from "context/language";
import { formatTimestampWithMs } from "./stressExcelExport";

const WINDOW_MODES = [
  { key: "12s", label: "12s", seconds: 12 },
  { key: "1.2s", label: "1.2s", seconds: 1.2 },
  { key: "5s", label: "5s", seconds: 5 },
  { key: "30s", label: "30s", seconds: 30 },
  { key: "full", label: "Full", seconds: 0 },
];

const PAD_LEFT = 58;
const PAD_RIGHT = 16;
const PAD_TOP = 14;
const PAD_BOTTOM = 28;

function formatElapsedShort(ms, spanMs = 12000) {
  if (!Number.isFinite(ms)) return "0.0s";
  if (ms < 1000 && spanMs < 5000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  const decimals = spanMs < 4000 ? 2 : spanMs < 30000 ? 1 : 0;
  if (s < 60) return `${s.toFixed(decimals === 0 ? 1 : decimals)}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (decimals === 0) {
    return `${m}m${Math.floor(rem).toString().padStart(2, "0")}s`;
  }
  const remStr = rem.toFixed(decimals).padStart(decimals + 3, "0");
  return `${m}m${remStr}s`;
}

function binarySearchTime(tsArr, length, targetMs) {
  let lo = 0;
  let hi = length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (tsArr[mid] < targetMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export default function StressWaveformChart({
  session,
  renderTick,
  height = 410,
  toolbarRight = null,
}) {
  const { tr } = useLanguage();
  const containerRef = useRef(null);
  const canvasRef = useRef(null);
  const [canvasWidth, setCanvasWidth] = useState(800);
  const [windowMode, setWindowMode] = useState("12s");
  // Custom zoom range in sample indices: { startIdx, endIdx } or null when auto-following windowMode
  const [zoomRange, setZoomRange] = useState(null);
  const [hoverInfo, setHoverInfo] = useState(null);

  const dragRef = useRef({ active: false, startX: 0, startIdx: 0, endIdx: 0 });
  const visibleRangeRef = useRef({ startIdx: 0, endIdx: 0, tStart: 0, tEnd: 0, tSpan: 1 });
  const sessionIdRef = useRef(session?.id || null);

  // Reset custom zoom when switching between sessions
  useEffect(() => {
    const nextId = session?.id || null;
    if (sessionIdRef.current !== nextId) {
      sessionIdRef.current = nextId;
      setZoomRange(null);
      setHoverInfo(null);
    }
  }, [session?.id]);

  // Responsive canvas sizing via ResizeObserver
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;
    const updateSize = () => {
      const w = Math.floor(el.getBoundingClientRect().width);
      if (w > 120) setCanvasWidth(w);
    };
    updateSize();
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(updateSize);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", updateSize);
    return () => window.removeEventListener("resize", updateSize);
  }, []);

  const computeRange = useCallback(() => {
    const buf = session?.buffer;
    const total = buf ? buf.length : 0;
    if (total === 0) return { startIdx: 0, endIdx: 0 };

    if (zoomRange) {
      const s = Math.max(0, Math.min(total - 1, Math.floor(zoomRange.startIdx)));
      const e = Math.max(s + 1, Math.min(total, Math.ceil(zoomRange.endIdx)));
      return { startIdx: s, endIdx: e };
    }

    const modeDef = WINDOW_MODES.find((m) => m.key === windowMode) || WINDOW_MODES[0];
    if (modeDef.seconds <= 0) {
      return { startIdx: 0, endIdx: total };
    }

    const latestTs = buf.timestampsMs[total - 1];
    const cutoffTs = latestTs - modeDef.seconds * 1000;
    const startIdx = binarySearchTime(buf.timestampsMs, total, cutoffTs);
    return { startIdx, endIdx: total };
  }, [session, windowMode, zoomRange]);

  // Paint waveform onto High-DPI canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(canvasWidth * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Background well
    ctx.fillStyle = TOKENS.bgWell;
    ctx.fillRect(0, 0, canvasWidth, height);

    const plotW = Math.max(40, canvasWidth - PAD_LEFT - PAD_RIGHT);
    const plotH = Math.max(40, height - PAD_TOP - PAD_BOTTOM);

    // Subtle plot border
    ctx.strokeStyle = TOKENS.borderSubtle;
    ctx.lineWidth = 1;
    ctx.strokeRect(PAD_LEFT + 0.5, PAD_TOP + 0.5, plotW - 1, plotH - 1);

    const buf = session?.buffer;
    const total = buf ? buf.length : 0;
    if (!buf || total === 0) {
      visibleRangeRef.current = { startIdx: 0, endIdx: 0, tStart: 0, tEnd: 0, tSpan: 1 };
      ctx.fillStyle = TOKENS.textMuted;
      ctx.font = '13px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        session?.status === "running"
          ? tr("Waiting for incoming stress test frames from node...", "Đang chờ gói dữ liệu Stress Test từ Node...")
          : tr(
              "Select a node and start a Stress Test to visualize the live oscilloscope waveform.",
              "Chọn Node và bắt đầu Stress Test để quan sát dạng sóng trực tiếp."
            ),
        PAD_LEFT + plotW / 2,
        PAD_TOP + plotH / 2
      );
      return;
    }

    const { startIdx, endIdx } = computeRange();
    const count = Math.max(1, endIdx - startIdx);

    const tsArr = buf.timestampsMs;
    const valArr = buf.values;
    const tOrigin = tsArr[0];
    const modeDef = WINDOW_MODES.find((m) => m.key === windowMode) || WINDOW_MODES[0];

    let tStart = tsArr[startIdx];
    let tEnd = tsArr[endIdx - 1];
    if (!zoomRange && modeDef.seconds > 0) {
      const windowMs = modeDef.seconds * 1000;
      const latestTs = tsArr[total - 1];
      if (latestTs - tOrigin < windowMs) {
        // Fixed oscilloscope sweep left-to-right across the full window (e.g. 0..12s)
        tStart = tOrigin;
        tEnd = tOrigin + windowMs;
      } else {
        // Rolling fixed-width window (e.g. latest 12s)
        tEnd = latestTs;
        tStart = latestTs - windowMs;
      }
    }
    const tSpan = Math.max(1, tEnd - tStart);
    visibleRangeRef.current = { startIdx, endIdx, tStart, tEnd, tSpan };

    // Find Y min/max across visible range
    let yMin = Infinity;
    let yMax = -Infinity;
    const stride = count > 200000 ? Math.floor(count / 200000) : 1;
    for (let i = startIdx; i < endIdx; i += stride) {
      const v = valArr[i];
      if (v < yMin) yMin = v;
      if (v > yMax) yMax = v;
    }
    // Always include endpoints
    if (valArr[endIdx - 1] < yMin) yMin = valArr[endIdx - 1];
    if (valArr[endIdx - 1] > yMax) yMax = valArr[endIdx - 1];

    if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) {
      yMin = 0;
      yMax = 1;
    }
    const rawSpan = yMax - yMin;
    const padY = rawSpan > 1e-6 ? rawSpan * 0.1 : Math.max(1, Math.abs(yMax) * 0.15 || 1);
    const vMin = yMin - padY;
    const vMax = yMax + padY;
    const vSpan = Math.max(1e-6, vMax - vMin);

    const valueToY = (v) => PAD_TOP + plotH - ((v - vMin) / vSpan) * plotH;
    const idxToX = (i) => {
      if (tSpan > 1) {
        return PAD_LEFT + ((tsArr[i] - tStart) / tSpan) * plotW;
      }
      if (count <= 1) return PAD_LEFT + plotW / 2;
      return PAD_LEFT + ((i - startIdx) / (count - 1)) * plotW;
    };

    // Horizontal gridlines & Y-axis labels
    const yTicks = 5;
    ctx.font = '11px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let t = 0; t <= yTicks; t++) {
      const frac = t / yTicks;
      const y = Math.round(PAD_TOP + frac * plotH) + 0.5;
      const val = vMax - frac * vSpan;

      ctx.strokeStyle = "#192233";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(PAD_LEFT, y);
      ctx.lineTo(PAD_LEFT + plotW, y);
      ctx.stroke();

      ctx.fillStyle = TOKENS.textMuted;
      const formatted = Math.abs(val) >= 1000 ? val.toFixed(0) : val.toFixed(1);
      ctx.fillText(formatted, PAD_LEFT - 8, y);
    }

    // Vertical gridlines & X-axis time labels
    const xTicks = Math.max(4, Math.min(8, Math.floor(plotW / 120)));
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (let t = 0; t <= xTicks; t++) {
      const frac = t / xTicks;
      const x = Math.round(PAD_LEFT + frac * plotW) + 0.5;
      const tsAtTick = tStart + frac * tSpan;

      ctx.strokeStyle = "#192233";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, PAD_TOP);
      ctx.lineTo(x, PAD_TOP + plotH);
      ctx.stroke();

      ctx.fillStyle = TOKENS.textMuted;
      ctx.fillText(`+${formatElapsedShort(tsAtTick - tOrigin, tSpan)}`, x, PAD_TOP + plotH + 8);
    }
    ctx.setLineDash([]);

    // Clip to plot area for waveform & markers
    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD_LEFT, PAD_TOP, plotW, plotH);
    ctx.clip();

    // Packet loss / sequence gap markers
    if (buf.lossMarks && buf.lossMarks.length > 0) {
      ctx.strokeStyle = "rgba(239, 68, 68, 0.75)";
      ctx.fillStyle = TOKENS.error;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      for (let m = 0; m < buf.lossMarks.length; m++) {
        const mark = buf.lossMarks[m];
        if (mark.index < startIdx || mark.index >= endIdx) continue;
        const x = idxToX(mark.index);
        ctx.beginPath();
        ctx.moveTo(x, PAD_TOP);
        ctx.lineTo(x, PAD_TOP + plotH);
        ctx.stroke();

        // Top warning triangle
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(x, PAD_TOP + 8);
        ctx.lineTo(x - 4, PAD_TOP + 1);
        ctx.lineTo(x + 4, PAD_TOP + 1);
        ctx.closePath();
        ctx.fill();
        ctx.setLineDash([4, 3]);
      }
      ctx.setLineDash([]);
    }

    // Waveform rendering:
    // If samples <= plotW * 2, draw exact polyline; otherwise use per-pixel min/max envelope
    // so every single peak/trough of a 10,000 Hz waveform stays visible at full fidelity.
    const traceColor =
      session?.wave === "sine"
        ? "#22C55E"
        : session?.wave === "off"
          ? "#F59E0B"
          : TOKENS.accent;

    ctx.strokeStyle = traceColor;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = "round";

    if (count <= plotW * 2) {
      ctx.beginPath();
      for (let i = startIdx; i < endIdx; i++) {
        const x = idxToX(i);
        const y = valueToY(valArr[i]);
        if (i === startIdx) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Draw crisp sample points when zoomed in closely
      if (count <= 140) {
        ctx.fillStyle = traceColor;
        for (let i = startIdx; i < endIdx; i++) {
          const x = idxToX(i);
          const y = valueToY(valArr[i]);
          ctx.beginPath();
          ctx.arc(x, y, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else {
      // DSO Peak-Detect decimation (first / min / max / last per pixel column)
      // Preserves exact waveform phase transitions without crossed envelope artifacts.
      const cols = Math.max(1, Math.floor(plotW));
      const firstBucket = new Float32Array(cols);
      const minBucket = new Float32Array(cols);
      const maxBucket = new Float32Array(cols);
      const lastBucket = new Float32Array(cols);
      const hasBucket = new Uint8Array(cols);

      for (let i = startIdx; i < endIdx; i++) {
        const rel = tSpan > 1 ? (tsArr[i] - tStart) / tSpan : (i - startIdx) / (count - 1);
        let col = Math.floor(rel * (cols - 1));
        if (col < 0) col = 0;
        else if (col >= cols) col = cols - 1;
        const v = valArr[i];
        if (!hasBucket[col]) {
          firstBucket[col] = v;
          minBucket[col] = v;
          maxBucket[col] = v;
          lastBucket[col] = v;
          hasBucket[col] = 1;
        } else {
          if (v < minBucket[col]) minBucket[col] = v;
          if (v > maxBucket[col]) maxBucket[col] = v;
          lastBucket[col] = v;
        }
      }

      ctx.beginPath();
      let hasPrev = false;
      let prevX = 0;
      let prevLastY = 0;
      for (let c = 0; c < cols; c++) {
        if (!hasBucket[c]) continue;
        const x = PAD_LEFT + c + 0.5;
        const yFirst = valueToY(firstBucket[c]);
        const yTop = valueToY(maxBucket[c]);
        const yBot = valueToY(minBucket[c]);
        const yLast = valueToY(lastBucket[c]);

        if (!hasPrev) {
          ctx.moveTo(x, yFirst);
          hasPrev = true;
        } else {
          ctx.moveTo(prevX, prevLastY);
          ctx.lineTo(x, yFirst);
        }

        if (Math.abs(yBot - yTop) >= 0.5) {
          ctx.moveTo(x, yTop);
          ctx.lineTo(x, yBot);
        } else {
          ctx.lineTo(x, yLast);
        }
        prevX = x;
        prevLastY = yLast;
      }
      ctx.stroke();
    }

    // Hover crosshair
    if (hoverInfo && hoverInfo.x >= PAD_LEFT && hoverInfo.x <= PAD_LEFT + plotW) {
      ctx.strokeStyle = "rgba(241, 245, 249, 0.35)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hoverInfo.x, PAD_TOP);
      ctx.lineTo(hoverInfo.x, PAD_TOP + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      if (Number.isFinite(hoverInfo.value)) {
        const cy = valueToY(hoverInfo.value);
        ctx.fillStyle = "#F1F5F9";
        ctx.strokeStyle = traceColor;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(hoverInfo.x, cy, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    ctx.restore();
  }, [session, renderTick, canvasWidth, height, computeRange, hoverInfo, windowMode, zoomRange, tr]);

  const handleWheel = (e) => {
    const buf = session?.buffer;
    if (!buf || buf.length < 4) return;
    e.preventDefault();
    const rect = canvasRef.current.getBoundingClientRect();
    const plotW = Math.max(40, canvasWidth - PAD_LEFT - PAD_RIGHT);
    const relX = Math.max(0, Math.min(1, (e.clientX - rect.left - PAD_LEFT) / plotW));

    const { startIdx, endIdx } = visibleRangeRef.current;
    const span = Math.max(2, endIdx - startIdx);
    const factor = e.deltaY < 0 ? 0.72 : 1.38;
    const nextSpan = Math.max(8, Math.min(buf.length, Math.round(span * factor)));

    if (nextSpan >= buf.length) {
      setZoomRange(null);
      return;
    }

    const anchor = startIdx + span * relX;
    let nextStart = Math.round(anchor - nextSpan * relX);
    let nextEnd = nextStart + nextSpan;
    if (nextStart < 0) {
      nextStart = 0;
      nextEnd = nextSpan;
    }
    if (nextEnd > buf.length) {
      nextEnd = buf.length;
      nextStart = Math.max(0, buf.length - nextSpan);
    }
    setZoomRange({ startIdx: nextStart, endIdx: nextEnd });
  };

  const handleZoomButton = (factor) => {
    const buf = session?.buffer;
    if (!buf || buf.length < 4) return;
    const { startIdx, endIdx } = visibleRangeRef.current;
    const span = Math.max(2, endIdx - startIdx);
    const nextSpan = Math.max(8, Math.min(buf.length, Math.round(span * factor)));
    if (nextSpan >= buf.length) {
      setZoomRange(null);
      return;
    }
    const mid = (startIdx + endIdx) / 2;
    let nextStart = Math.round(mid - nextSpan / 2);
    let nextEnd = nextStart + nextSpan;
    if (nextStart < 0) {
      nextStart = 0;
      nextEnd = nextSpan;
    }
    if (nextEnd > buf.length) {
      nextEnd = buf.length;
      nextStart = Math.max(0, buf.length - nextSpan);
    }
    setZoomRange({ startIdx: nextStart, endIdx: nextEnd });
  };

  const handleMouseDown = (e) => {
    const buf = session?.buffer;
    if (!buf || buf.length < 4) return;
    const { startIdx, endIdx } = visibleRangeRef.current;
    dragRef.current = { active: true, startX: e.clientX, startIdx, endIdx };
  };

  const handleMouseMove = (e) => {
    const buf = session?.buffer;
    if (!buf || buf.length === 0) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const plotW = Math.max(40, canvasWidth - PAD_LEFT - PAD_RIGHT);
    const x = e.clientX - rect.left;

    if (dragRef.current.active) {
      const dx = e.clientX - dragRef.current.startX;
      const span = Math.max(1, dragRef.current.endIdx - dragRef.current.startIdx);
      const shift = Math.round((-dx / plotW) * span);
      let nextStart = dragRef.current.startIdx + shift;
      let nextEnd = dragRef.current.endIdx + shift;
      if (nextStart < 0) {
        nextStart = 0;
        nextEnd = Math.min(buf.length, span);
      }
      if (nextEnd > buf.length) {
        nextEnd = buf.length;
        nextStart = Math.max(0, buf.length - span);
      }
      setZoomRange({ startIdx: nextStart, endIdx: nextEnd });
      return;
    }

    if (x < PAD_LEFT || x > PAD_LEFT + plotW) {
      setHoverInfo(null);
      return;
    }

    const { startIdx, endIdx, tStart, tSpan } = visibleRangeRef.current;
    const count = Math.max(1, endIdx - startIdx);
    const rel = Math.max(0, Math.min(1, (x - PAD_LEFT) / plotW));

    let sampleIdx;
    if (tSpan > 1) {
      const targetTs = tStart + rel * tSpan;
      sampleIdx = Math.max(
        startIdx,
        Math.min(endIdx - 1, binarySearchTime(buf.timestampsMs, endIdx, targetTs))
      );
    } else {
      sampleIdx = Math.max(
        startIdx,
        Math.min(endIdx - 1, startIdx + Math.round(rel * (count - 1)))
      );
    }

    const snappedX =
      tSpan > 1
        ? PAD_LEFT + ((buf.timestampsMs[sampleIdx] - tStart) / tSpan) * plotW
        : x;

    setHoverInfo({
      x: snappedX,
      sampleIdx,
      timestampMs: buf.timestampsMs[sampleIdx],
      elapsedMs: Math.max(0, buf.timestampsMs[sampleIdx] - buf.timestampsMs[0]),
      value: buf.values[sampleIdx],
      seq: buf.seqs[sampleIdx],
      rateHz: buf.ratesHz[sampleIdx],
    });
  };

  const handleMouseUpOrLeave = () => {
    dragRef.current.active = false;
  };

  const totalSamples = session?.buffer?.length || 0;
  const visibleCount = Math.max(0, visibleRangeRef.current.endIdx - visibleRangeRef.current.startIdx);

  return (
    <Box>
      {/* Chart Toolbar */}
      <Box
        sx={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1,
          mb: 1.25,
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
          <Box
            role="group"
            aria-label="Oscilloscope time window"
            sx={{
              display: "inline-flex",
              alignItems: "center",
              p: "2px",
              borderRadius: "8px",
              backgroundColor: TOKENS.bgWell,
              border: `1px solid ${TOKENS.borderSubtle}`,
            }}
          >
            {WINDOW_MODES.map((m) => {
              const active = !zoomRange && windowMode === m.key;
              return (
                <Button
                  key={m.key}
                  size="small"
                  onClick={() => {
                    setWindowMode(m.key);
                    setZoomRange(null);
                  }}
                  sx={{
                    minWidth: 0,
                    px: 1.25,
                    py: 0.3,
                    minHeight: "26px",
                    fontSize: "0.75rem",
                    fontWeight: 600,
                    textTransform: "none",
                    borderRadius: "6px",
                    ...monoSx,
                    backgroundColor: active ? TOKENS.accentTint : "transparent",
                    color: active ? TOKENS.accent : TOKENS.textSecondary,
                    border: `1px solid ${active ? TOKENS.accentBorder : "transparent"}`,
                    transition: "color 150ms ease, background-color 150ms ease",
                    "&:hover": {
                      color: TOKENS.textPrimary,
                      backgroundColor: active ? TOKENS.accentTint : "rgba(255,255,255,0.04)",
                    },
                  }}
                >
                  {m.label}
                </Button>
              );
            })}
          </Box>
          {zoomRange && (
            <Typography sx={{ fontSize: "0.75rem", color: TOKENS.warning, ...monoSx }}>
              Zoomed · {visibleCount.toLocaleString()} / {totalSamples.toLocaleString()} pts
            </Typography>
          )}
        </Box>

        <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, flexWrap: "wrap" }}>
          <Box
            sx={{
              display: "inline-flex",
              alignItems: "center",
              borderRadius: "7px",
              border: `1px solid ${TOKENS.borderDefault}`,
              backgroundColor: TOKENS.bgWell,
              overflow: "hidden",
            }}
          >
            <Button
              size="small"
              onClick={() => handleZoomButton(0.6)}
              disabled={totalSamples < 4}
              aria-label="Zoom in waveform"
              title="Zoom in"
              sx={{
                minWidth: 0,
                px: 1,
                minHeight: "28px",
                borderRadius: 0,
                color: TOKENS.textSecondary,
                "&:hover": { color: TOKENS.textPrimary, backgroundColor: TOKENS.bgHover },
              }}
            >
              <IoAddOutline size={14} />
            </Button>
            <Button
              size="small"
              onClick={() => handleZoomButton(1.6)}
              disabled={totalSamples < 4}
              aria-label="Zoom out waveform"
              title="Zoom out"
              sx={{
                minWidth: 0,
                px: 1,
                minHeight: "28px",
                borderRadius: 0,
                borderLeft: `1px solid ${TOKENS.borderSubtle}`,
                borderRight: `1px solid ${TOKENS.borderSubtle}`,
                color: TOKENS.textSecondary,
                "&:hover": { color: TOKENS.textPrimary, backgroundColor: TOKENS.bgHover },
              }}
            >
              <IoRemoveOutline size={14} />
            </Button>
            <Button
              size="small"
              onClick={() => {
                setZoomRange(null);
                setWindowMode("12s");
              }}
              disabled={totalSamples === 0}
              startIcon={<IoContractOutline size={13} />}
              sx={{
                minWidth: 0,
                px: 1.25,
                minHeight: "28px",
                borderRadius: 0,
                fontSize: "0.75rem",
                fontWeight: 500,
                textTransform: "none",
                color: TOKENS.textSecondary,
                "&:hover": { color: TOKENS.textPrimary, backgroundColor: TOKENS.bgHover },
              }}
            >
              Reset
            </Button>
          </Box>
          {toolbarRight}
        </Box>
      </Box>

      {/* Canvas Container */}
      <Box
        ref={containerRef}
        sx={{
          position: "relative",
          width: "100%",
          borderRadius: "8px",
          overflow: "hidden",
          border: `1px solid ${TOKENS.borderDefault}`,
          backgroundColor: TOKENS.bgWell,
          userSelect: "none",
        }}
      >
        <canvas
          ref={canvasRef}
          style={{
            display: "block",
            width: `${canvasWidth}px`,
            height: `${height}px`,
            cursor: dragRef.current.active ? "grabbing" : "crosshair",
          }}
          onWheel={handleWheel}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUpOrLeave}
          onMouseLeave={() => {
            handleMouseUpOrLeave();
            setHoverInfo(null);
          }}
          onDoubleClick={() => {
            setZoomRange(null);
            setWindowMode("12s");
          }}
        />

        {/* Hover Telemetry Readout */}
        {hoverInfo && (
          <Box
            sx={{
              position: "absolute",
              top: 10,
              left: hoverInfo.x > canvasWidth * 0.62 ? 72 : undefined,
              right: hoverInfo.x <= canvasWidth * 0.62 ? 24 : undefined,
              pointerEvents: "none",
              backgroundColor: "rgba(19, 26, 39, 0.94)",
              border: `1px solid ${TOKENS.borderStrong}`,
              borderRadius: "6px",
              px: 1.25,
              py: 0.75,
              boxShadow: "0 8px 20px rgba(0,0,0,0.45)",
            }}
          >
            <Typography sx={{ fontSize: "0.6875rem", color: TOKENS.textSecondary, ...monoSx }}>
              {formatTimestampWithMs(hoverInfo.timestampMs)}
            </Typography>
            <Box sx={{ display: "flex", alignItems: "baseline", gap: 1.5, mt: 0.25 }}>
              <Typography sx={{ fontSize: "0.875rem", fontWeight: 700, color: TOKENS.accent, ...monoSx }}>
                {Number.isFinite(hoverInfo.value) ? hoverInfo.value.toFixed(3) : "—"}
              </Typography>
              <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, ...monoSx }}>
                +{formatElapsedShort(hoverInfo.elapsedMs)} · #{(hoverInfo.sampleIdx + 1).toLocaleString()} · seq {hoverInfo.seq}
              </Typography>
            </Box>
          </Box>
        )}
      </Box>

      <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.75 }}>
        {tr(
          "Scroll to zoom · Drag to pan · Double-click to reset · Red dashed markers indicate sequence loss.",
          "Cuộn chuột để zoom · Kéo để trượt · Nhấp đúp để đặt lại 12s · Vạch đỏ đứt báo vị trí mất gói."
        )}
      </Typography>
    </Box>
  );
}
