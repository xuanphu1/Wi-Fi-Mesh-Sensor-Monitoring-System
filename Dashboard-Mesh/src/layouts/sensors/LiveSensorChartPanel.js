import { useEffect, useMemo, useRef, useState } from "react";
import PropTypes from "prop-types";
import Grid from "@mui/material/Grid";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import MenuItem from "@mui/material/MenuItem";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import Select from "@mui/material/Select";
import Button from "@mui/material/Button";
import {
  IoDownloadOutline,
  IoTrashOutline,
  IoPauseOutline,
  IoPlayOutline,
  IoAddOutline,
  IoRemoveOutline,
  IoContractOutline,
} from "react-icons/io5";

import LineChart from "examples/Charts/LineCharts/LineChart";
import { useLanguage } from "context/language";
import { getHttpUrl } from "utils/wsConfig";
import { getAllSensorSchemas, sensorTypeToDbName } from "utils/meshUdpJsonSchema";
import {
  TOKENS,
  panelSx,
  wellSx,
  monoSx,
  tabularSx,
  statusBadgeSx,
  sectionTitleSx,
  labelCapsSx,
  filterInputSx,
  selectMenuProps,
  secondaryBtnSx,
} from "assets/theme/surfaceStyles";

const LIVE_WINDOWS = [
  { key: 60, label: "1m" },
  { key: 300, label: "5m" },
  { key: 900, label: "15m" },
  { key: 3600, label: "1h" },
  { key: 0, label: "All" },
];

const MAX_LIVE_SAMPLES = 2500;

function buildLiveSensorOptions(availableDbNames) {
  const schemas = getAllSensorSchemas();
  const byDbName = new Map();
  schemas.forEach((s) => {
    byDbName.set(s.dbName, {
      name: s.dbName,
      sensorType: s.sensorType,
      label: s.displayName,
      fields: (s.fields || []).map((f) => ({
        key: f.key,
        label: f.description || f.key,
        unit: f.unit || "",
      })),
    });
  });
  byDbName.set("System", {
    name: "System",
    sensorType: -1,
    label: "System",
    fields: [
      { key: "battery_pct", label: "Battery Level", unit: "%" },
      { key: "packetloss", label: "Packet Loss", unit: "%" },
    ],
  });

  const out = [];
  (availableDbNames || []).forEach((dbName) => {
    const entry = byDbName.get(dbName);
    if (entry && !out.some((x) => x.name === entry.name)) {
      out.push(entry);
    }
  });
  return out;
}

function LiveSensorChartPanel({
  meshNodes = [],
  latestSensors = [],
  wsConnected = false,
  subscribeBurst = null,
  sensorCatalogVersion = 0,
  selectedTarget = null,
  onTargetChange = null,
}) {
  const { tr } = useLanguage();
  const httpUrl = getHttpUrl();
  const [nodeMac, setNodeMac] = useState("");
  const [sensor, setSensor] = useState("");
  const [field, setField] = useState("");
  const [liveWindowSec, setLiveWindowSec] = useState(300);
  const [samples, setSamples] = useState([]);
  const [paused, setPaused] = useState(false);
  const [zoomRange, setZoomRange] = useState(null);

  const selectionRef = useRef({ nodeMac: "", sensor: "", field: "", liveWindowSec: 300 });
  const pausedRef = useRef(false);
  const lastIngestedKeyRef = useRef("");
  const lastBurstRxMsRef = useRef(0);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  // Sync external channel selection (e.g. clicking a row in the Live Sensor table)
  useEffect(() => {
    if (!selectedTarget) return;
    if (selectedTarget.nodeMac) setNodeMac(String(selectedTarget.nodeMac).trim().toUpperCase());
    if (selectedTarget.sensor) setSensor(String(selectedTarget.sensor));
    if (selectedTarget.field) setField(String(selectedTarget.field));
  }, [selectedTarget]);

  // Build list of live/active nodes and ONLY the sensors physically attached to each node
  const liveNodeOptions = useMemo(() => {
    const byMac = new Map();

    (Array.isArray(meshNodes) ? meshNodes : []).forEach((n) => {
      const mac = String(n?.mac || n?.id || n?.ip || "").trim().toUpperCase();
      if (!mac) return;
      const detected = [];
      (Array.isArray(n.ports) ? n.ports : []).forEach((p) => {
        if (p && Number.isFinite(Number(p.sensorType)) && Number(p.sensorType) >= 0) {
          const dbName = sensorTypeToDbName(Number(p.sensorType));
          if (dbName && !detected.includes(dbName)) detected.push(dbName);
        }
      });
      byMac.set(mac, {
        mac,
        online: Boolean(n.online),
        label: n.name && n.name !== "Mesh Node" ? `${mac} (${n.name})` : mac,
        sensors: detected,
        nodeObj: n,
      });
    });

    // Also include sensors seen in latestSensors if a port hasn't propagated yet
    (Array.isArray(latestSensors) ? latestSensors : []).forEach((s) => {
      const mac = String(s?.nodeIp || "").trim().toUpperCase();
      if (!mac) return;
      let entry = byMac.get(mac);
      if (!entry) {
        entry = { mac, online: true, label: mac, sensors: [], nodeObj: null };
        byMac.set(mac, entry);
      }
      if (Number.isFinite(Number(s.sensorType)) && Number(s.sensorType) >= 0) {
        const dbName = sensorTypeToDbName(Number(s.sensorType));
        if (dbName && !entry.sensors.includes(dbName)) entry.sensors.push(dbName);
      }
    });

    return Array.from(byMac.values())
      .map((entry) => ({
        ...entry,
        sensors: [...entry.sensors, "System"],
      }))
      .sort((a, b) => {
        if (a.online !== b.online) return a.online ? -1 : 1;
        return a.mac.localeCompare(b.mac);
      });
  }, [meshNodes, latestSensors]);

  // Auto-select first online node when current selection is empty or removed
  useEffect(() => {
    if (liveNodeOptions.length === 0) return;
    if (!nodeMac || !liveNodeOptions.some((n) => n.mac === nodeMac)) {
      setNodeMac(liveNodeOptions[0].mac);
    }
  }, [liveNodeOptions, nodeMac]);

  const activeNodeMeta = useMemo(
    () => liveNodeOptions.find((n) => n.mac === nodeMac) || null,
    [liveNodeOptions, nodeMac]
  );

  const sensorConfig = useMemo(
    () => buildLiveSensorOptions(activeNodeMeta?.sensors || []),
    [activeNodeMeta, sensorCatalogVersion]
  );

  const currentSensorMeta = useMemo(
    () => sensorConfig.find((s) => s.name === sensor) || null,
    [sensorConfig, sensor]
  );

  const currentSensorFields = useMemo(
    () => (currentSensorMeta ? currentSensorMeta.fields : []),
    [currentSensorMeta]
  );

  useEffect(() => {
    if (sensorConfig.length > 0 && (!sensor || !sensorConfig.some((s) => s.name === sensor))) {
      setSensor(sensorConfig[0].name);
    }
  }, [sensorConfig, sensor]);

  useEffect(() => {
    if (currentSensorFields.length > 0 && (!field || !currentSensorFields.some((f) => f.key === field))) {
      setField(currentSensorFields[0].key);
    }
  }, [currentSensorFields, field]);

  useEffect(() => {
    selectionRef.current = { nodeMac, sensor, field, liveWindowSec };
    if (onTargetChange && nodeMac && sensor && field) {
      onTargetChange({ nodeMac, sensor, field });
    }
  }, [nodeMac, sensor, field, liveWindowSec, onTargetChange]);

  // Seed initial rolling window from backend history series when selection or window changes
  useEffect(() => {
    if (!nodeMac || !sensor || !field) {
      setSamples([]);
      return undefined;
    }
    let cancelled = false;
    lastIngestedKeyRef.current = "";
    lastBurstRxMsRef.current = 0;
    setZoomRange(null);
    const url = new URL("/api/history/series", httpUrl);
    url.searchParams.append("mac", nodeMac);
    url.searchParams.append("sensorName", sensor);
    url.searchParams.append("field", field);
    if (liveWindowSec > 0) {
      url.searchParams.append("from", new Date(Date.now() - liveWindowSec * 1000).toISOString());
    }
    url.searchParams.append("limit", "1000");

    fetch(url.toString())
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        setSamples(Array.isArray(data?.items) ? data.items : []);
      })
      .catch(() => {
        if (!cancelled) setSamples([]);
      });

    return () => {
      cancelled = true;
    };
  }, [nodeMac, sensor, field, liveWindowSec, httpUrl]);

  // Append low-rate (1..10 Hz) sensor / System updates from live context
  useEffect(() => {
    if (paused || !nodeMac || !sensor || !field) return;
    // Avoid mixing browser clock points with high-rate burst t0Ms stream (prevents backward zigzag lines)
    if (sensor !== "System" && Date.now() - lastBurstRxMsRef.current < 3000) return;
    const nodeObj = activeNodeMeta?.nodeObj;
    if (!nodeObj || !nodeObj.online) return;

    let val = null;
    let stamp = nodeObj.lastSeenIso || "";

    if (sensor === "System") {
      if (field === "battery_pct" && Number.isFinite(Number(nodeObj.b))) {
        val = Number(nodeObj.b);
      } else if (field === "packetloss" && Number.isFinite(Number(nodeObj.packetLoss))) {
        val = Number(nodeObj.packetLoss);
      }
    } else {
      const targetType = currentSensorMeta?.sensorType;
      const matched = (Array.isArray(latestSensors) ? latestSensors : []).find((s) => {
        if (String(s?.nodeIp || "").trim().toUpperCase() !== nodeMac) return false;
        const typeOk =
          targetType != null && targetType >= 0
            ? Number(s.sensorType) === Number(targetType)
            : sensorTypeToDbName(Number(s.sensorType)) === sensor;
        return typeOk && s.fieldKey === field;
      });
      if (matched && Number.isFinite(Number(matched.value))) {
        val = Number(matched.value);
        stamp = matched.updatedAtIso || matched.lastSeenIso || stamp;
      }
    }

    if (val === null) return;
    const dedupKey = `${nodeMac}|${sensor}|${field}|${stamp}|${val}`;
    if (dedupKey === lastIngestedKeyRef.current) return;
    lastIngestedKeyRef.current = dedupKey;

    const nowMs = Date.now();
    const cutoffMs = liveWindowSec > 0 ? nowMs - liveWindowSec * 1000 : 0;
    setSamples((prev) => {
      const lastPrevMs = prev.length > 0 ? new Date(prev[prev.length - 1].time).getTime() : 0;
      const safeMs = Number.isFinite(lastPrevMs) && lastPrevMs > nowMs ? lastPrevMs + 1 : nowMs;
      const next = [...prev, { time: new Date(safeMs).toISOString(), value: val }];
      const trimmed =
        cutoffMs > 0
          ? next.filter((item) => {
              const t = new Date(item.time).getTime();
              return Number.isFinite(t) && t >= cutoffMs;
            })
          : next;
      return trimmed.length > MAX_LIVE_SAMPLES
        ? trimmed.slice(trimmed.length - MAX_LIVE_SAMPLES)
        : trimmed;
    });
  }, [paused, activeNodeMeta, latestSensors, nodeMac, sensor, field, liveWindowSec, currentSensorMeta]);

  // Subscribe directly to high-rate multi-field MSBIN v4 batches (100..1000 Hz)
  useEffect(() => {
    if (typeof subscribeBurst !== "function") return undefined;
    return subscribeBurst((msg) => {
      if (!msg || msg.stressTest || pausedRef.current) return;
      const sel = selectionRef.current;
      if (!sel.nodeMac || !sel.sensor || !sel.field || sel.sensor === "System") return;
      const msgMac = String(msg.mac || msg.M || "").trim().toUpperCase();
      if (msgMac !== sel.nodeMac) return;

      const schemas = getAllSensorSchemas();
      const targetSchema = schemas.find((s) => s.dbName === sel.sensor);
      if (!targetSchema || Number(msg.sensorType) !== Number(targetSchema.sensorType)) return;

      const fieldsList = Array.isArray(targetSchema.fields) ? targetSchema.fields : [];
      const fieldIdx = fieldsList.findIndex((f) => f && f.key === sel.field);
      const fc = Math.max(1, Number(msg.fieldCount || 1));
      if (fieldIdx < 0 || fieldIdx >= fc) return;

      const nowMs = Date.now();
      const cutoffMs = sel.liveWindowSec > 0 ? nowMs - sel.liveWindowSec * 1000 : 0;
      const batchPts = [];

      if (Array.isArray(msg.samples) && msg.samples.length >= fc) {
        const nTimeSamples = Math.floor(msg.samples.length / fc);
        const rateHz = Math.max(1, Number(msg.rateHz || msg.fs || 100));
        const dtMs = 1000 / rateHz;
        const baseMs =
          Number.isFinite(Number(msg.t0Ms)) && Number(msg.t0Ms) >= 1577836800000
            ? Number(msg.t0Ms)
            : nowMs - nTimeSamples * dtMs;
        const stride = Math.max(1, Math.ceil(nTimeSamples / 10));
        for (let s = 0; s < nTimeSamples; s += stride) {
          const v = Number(msg.samples[s * fc + fieldIdx]);
          if (Number.isFinite(v)) {
            batchPts.push({ time: new Date(Math.round(baseMs + s * dtMs)).toISOString(), value: v });
          }
        }
      } else if (Array.isArray(msg.latestFields) && Number.isFinite(Number(msg.latestFields[fieldIdx]))) {
        batchPts.push({ time: new Date(nowMs).toISOString(), value: Number(msg.latestFields[fieldIdx]) });
      }

      if (batchPts.length > 0) {
        lastBurstRxMsRef.current = nowMs;
        setSamples((prev) => {
          const lastPrevMs = prev.length > 0 ? new Date(prev[prev.length - 1].time).getTime() : 0;
          const monotonic = batchPts.filter((pt) => {
            const t = new Date(pt.time).getTime();
            return Number.isFinite(t) && (!Number.isFinite(lastPrevMs) || t >= lastPrevMs);
          });
          if (monotonic.length === 0) return prev;
          const next = [...prev, ...monotonic];
          const trimmed =
            cutoffMs > 0
              ? next.filter((item) => {
                  const t = new Date(item.time).getTime();
                  return Number.isFinite(t) && t >= cutoffMs;
                })
              : next;
          return trimmed.length > MAX_LIVE_SAMPLES
            ? trimmed.slice(trimmed.length - MAX_LIVE_SAMPLES)
            : trimmed;
        });
      }
    });
  }, [subscribeBurst]);

  const chartPoints = useMemo(
    () =>
      samples
        .map((s) => ({ x: new Date(s.time).getTime(), y: Number(s.value) }))
        .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)),
    [samples]
  );

  const visiblePoints = useMemo(() => {
    if (!zoomRange) return chartPoints;
    return chartPoints.filter((p) => p.x >= zoomRange.min && p.x <= zoomRange.max);
  }, [chartPoints, zoomRange]);

  const handleZoomStep = (factor) => {
    if (chartPoints.length < 2) return;
    const fullMin = chartPoints[0].x;
    const fullMax = chartPoints[chartPoints.length - 1].x;
    const curMin = zoomRange ? zoomRange.min : fullMin;
    const curMax = zoomRange ? zoomRange.max : fullMax;
    const span = Math.max(100, curMax - curMin);
    const center = (curMin + curMax) / 2;
    const nextSpan = span * factor;
    if (nextSpan >= fullMax - fullMin) {
      setZoomRange(null);
      return;
    }
    const clampedSpan = Math.max(200, nextSpan);
    const nextMin = Math.max(fullMin, Math.round(center - clampedSpan / 2));
    const nextMax = Math.min(fullMax, Math.round(center + clampedSpan / 2));
    setPaused(true);
    setZoomRange({ min: nextMin, max: nextMax });
  };

  const handleResetZoom = () => {
    setZoomRange(null);
  };

  const handleTogglePause = () => {
    setPaused((prev) => {
      if (prev) setZoomRange(null);
      return !prev;
    });
  };

  const selectedFieldMeta = useMemo(
    () => currentSensorFields.find((f) => f.key === field) || null,
    [currentSensorFields, field]
  );
  const unit = selectedFieldMeta?.unit || "";

  const chartData = useMemo(
    () => [
      {
        name: currentSensorMeta
          ? `${currentSensorMeta.label} · ${selectedFieldMeta?.label || field}`
          : field || "value",
        data: chartPoints,
      },
    ],
    [currentSensorMeta, selectedFieldMeta, field, chartPoints]
  );

  const chartOptions = useMemo(
    () => ({
      chart: {
        background: "transparent",
        foreColor: TOKENS.textSecondary,
        fontFamily: TOKENS.fontSans,
        zoom: { enabled: true, type: "x", autoScaleYaxis: true },
        toolbar: {
          show: true,
          autoSelected: "zoom",
          tools: {
            download: false,
            selection: true,
            zoom: true,
            zoomin: true,
            zoomout: true,
            pan: true,
            reset: true,
          },
        },
        events: {
          zoomed: (_ctx, { xaxis }) => {
            if (xaxis && Number.isFinite(xaxis.min) && Number.isFinite(xaxis.max)) {
              setPaused(true);
              setZoomRange({ min: Math.round(xaxis.min), max: Math.round(xaxis.max) });
            }
          },
          beforeResetZoom: () => {
            setZoomRange(null);
          },
        },
        animations: { enabled: false },
        dropShadow: { enabled: false },
      },
      theme: { mode: "dark" },
      colors: [TOKENS.accent],
      stroke: { curve: "straight", width: 2 },
      dataLabels: { enabled: false },
      fill: {
        type: "gradient",
        gradient: {
          shadeIntensity: 1,
          opacityFrom: 0.22,
          opacityTo: 0.0,
          stops: [0, 100],
        },
      },
      grid: { borderColor: TOKENS.borderSubtle, strokeDashArray: 3 },
      tooltip: { theme: "dark" },
      xaxis: {
        type: "datetime",
        min: zoomRange ? zoomRange.min : undefined,
        max: zoomRange ? zoomRange.max : undefined,
        axisBorder: { color: TOKENS.borderDefault },
        axisTicks: { color: TOKENS.borderDefault },
        labels: {
          datetimeUTC: false,
          style: { colors: TOKENS.textMuted, fontSize: "11px", fontFamily: TOKENS.fontMono },
          formatter: (val) =>
            val
              ? new Date(val).toLocaleTimeString([], {
                  hour12: false,
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                })
              : "",
        },
      },
      yaxis: {
        title: {
          text: unit ? `Value (${unit})` : "Value",
          style: { color: TOKENS.textSecondary, fontSize: "11px" },
        },
        labels: {
          style: { colors: TOKENS.textMuted, fontSize: "11px", fontFamily: TOKENS.fontMono },
        },
      },
    }),
    [unit, zoomRange]
  );

  const summary = useMemo(() => {
    const pts = visiblePoints;
    const avg = pts.length
      ? (pts.reduce((a, b) => a + b.y, 0) / pts.length).toFixed(3)
      : "—";
    const minVal = pts.length ? Math.min(...pts.map((s) => s.y)).toFixed(3) : "—";
    const maxVal = pts.length ? Math.max(...pts.map((s) => s.y)).toFixed(3) : "—";
    const durationMs =
      pts.length >= 2 ? pts[pts.length - 1].x - pts[0].x : 0;
    const totalSec = Math.floor(durationMs / 1000);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const dur = hrs > 0 ? `${hrs}h ${mins}m` : mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
    const latestVal = pts.length > 0 ? pts[pts.length - 1].y : null;
    return { avg, min: minVal, max: maxVal, pts: pts.length, dur, latestVal };
  }, [visiblePoints]);

  const handleExportCsv = () => {
    if (!samples.length) return;
    const header = "Time,Value\n";
    const rows = samples
      .map((s) => {
        let timeStr = s.time;
        try {
          timeStr = new Date(s.time).toISOString();
        } catch {}
        return `${timeStr},${s.value}`;
      })
      .join("\n");
    const blob = new Blob([header + rows], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `live_${(nodeMac || "node").replace(/:/g, "-")}_${sensor}_${field}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Box sx={{ ...panelSx, mb: 2.5 }}>
      {/* Header & Controls */}
      <Box
        sx={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: 1.5,
          mb: 2,
        }}
      >
        <Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.25, flexWrap: "wrap" }}>
            <Typography component="h2" sx={sectionTitleSx}>
              {tr("Real-Time Sensor Chart", "Đồ thị cảm biến trực tiếp")}
            </Typography>
            <Box
              component="span"
              sx={{
                ...statusBadgeSx(paused ? "warning" : wsConnected ? "success" : "warning"),
                ...monoSx,
              }}
            >
              <Box
                sx={{
                  width: 6,
                  height: 6,
                  borderRadius: "50%",
                  backgroundColor: paused ? TOKENS.warning : wsConnected ? TOKENS.success : TOKENS.warning,
                }}
              />
              {paused
                ? tr("PAUSED", "TẠM DỪNG")
                : wsConnected
                  ? "LIVE"
                  : tr("RECONNECTING", "ĐANG KẾT NỐI")}
            </Box>
            {zoomRange && (
              <Box component="span" sx={{ ...statusBadgeSx("info"), ...monoSx }}>
                ZOOM
              </Box>
            )}
            {summary.latestVal != null && (
              <Typography
                component="span"
                sx={{ fontSize: "0.9375rem", fontWeight: 700, color: TOKENS.accent, ...monoSx }}
              >
                {summary.latestVal.toFixed(3)}
                {unit ? ` ${unit}` : ""}
              </Typography>
            )}
          </Box>
          <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.25, ...monoSx }}>
            {nodeMac || "—"} · {currentSensorMeta?.label || sensor || "—"} ·{" "}
            {selectedFieldMeta?.label || field || "—"} · {samples.length} {tr("sample(s)", "mẫu")}
          </Typography>
        </Box>

        <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
          <Button
            size="small"
            onClick={handleTogglePause}
            startIcon={paused ? <IoPlayOutline size={14} /> : <IoPauseOutline size={14} />}
            sx={{
              ...secondaryBtnSx,
              color: paused ? TOKENS.success : TOKENS.warning,
              borderColor: paused ? TOKENS.successBorder : TOKENS.warningBorder,
              backgroundColor: paused ? TOKENS.successTint : TOKENS.warningTint,
            }}
          >
            {paused ? tr("Resume", "Tiếp tục") : tr("Pause", "Tạm dừng")}
          </Button>
          <Button
            size="small"
            disabled={chartPoints.length < 2}
            onClick={() => handleZoomStep(0.5)}
            startIcon={<IoAddOutline size={14} />}
            sx={secondaryBtnSx}
          >
            Zoom +
          </Button>
          <Button
            size="small"
            disabled={!zoomRange}
            onClick={() => handleZoomStep(2)}
            startIcon={<IoRemoveOutline size={14} />}
            sx={secondaryBtnSx}
          >
            Zoom -
          </Button>
          {zoomRange && (
            <Button
              size="small"
              onClick={handleResetZoom}
              startIcon={<IoContractOutline size={14} />}
              sx={secondaryBtnSx}
            >
              {tr("Reset Zoom", "Khôi phục Zoom")}
            </Button>
          )}
          <Button
            size="small"
            disabled={samples.length === 0}
            onClick={() => {
              setSamples([]);
              setZoomRange(null);
            }}
            startIcon={<IoTrashOutline size={14} />}
            sx={secondaryBtnSx}
          >
            {tr("Clear", "Xóa đồ thị")}
          </Button>
          <Button
            size="small"
            disabled={samples.length === 0}
            onClick={handleExportCsv}
            startIcon={<IoDownloadOutline size={14} />}
            sx={secondaryBtnSx}
          >
            {tr("Export Live CSV", "Xuất CSV Live")}
          </Button>
        </Box>
      </Box>

      {/* Channel & Window Selector */}
      <Grid container spacing={2} alignItems="center" mb={2}>
        <Grid item xs={12} sm={6} lg={3}>
          <FormControl fullWidth size="small" sx={filterInputSx}>
            <InputLabel id="live-mac-label">{tr("Live Node", "Node đang hoạt động")}</InputLabel>
            <Select
              labelId="live-mac-label"
              label={tr("Live Node", "Node đang hoạt động")}
              value={nodeMac}
              onChange={(e) => setNodeMac(String(e.target.value || "").trim().toUpperCase())}
              MenuProps={selectMenuProps}
            >
              {liveNodeOptions.length === 0 && (
                <MenuItem value="" disabled>
                  {tr("No active nodes", "Chưa có Node trực tuyến")}
                </MenuItem>
              )}
              {liveNodeOptions.map((n) => (
                <MenuItem key={n.mac} value={n.mac}>
                  {n.label}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
        </Grid>

        <Grid item xs={12} sm={6} lg={3}>
          <FormControl fullWidth size="small" sx={filterInputSx}>
            <InputLabel id="live-sensor-label">{tr("Attached Sensor", "Cảm biến đang gắn")}</InputLabel>
            <Select
              labelId="live-sensor-label"
              label={tr("Attached Sensor", "Cảm biến đang gắn")}
              value={sensor}
              onChange={(e) => setSensor(e.target.value)}
              MenuProps={selectMenuProps}
            >
              {sensorConfig.map((s) => (
                <MenuItem key={s.name} value={s.name}>
                  {s.label}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
        </Grid>

        <Grid item xs={12} sm={6} lg={3}>
          <FormControl fullWidth size="small" sx={filterInputSx}>
            <InputLabel id="live-field-label">{tr("Metric Field", "Trường dữ liệu")}</InputLabel>
            <Select
              labelId="live-field-label"
              label={tr("Metric Field", "Trường dữ liệu")}
              value={field}
              onChange={(e) => setField(e.target.value)}
              MenuProps={selectMenuProps}
            >
              {currentSensorFields.map((s) => (
                <MenuItem key={s.key} value={s.key}>
                  {s.label} {s.unit ? `(${s.unit})` : ""}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
        </Grid>

        <Grid item xs={12} sm={6} lg={3}>
          <Box
            role="group"
            aria-label={tr("Live Rolling Window", "Khung thời gian Live")}
            sx={{
              display: "inline-flex",
              width: "100%",
              p: "2px",
              borderRadius: "8px",
              backgroundColor: TOKENS.bgWell,
              border: `1px solid ${TOKENS.borderInput}`,
            }}
          >
            {LIVE_WINDOWS.map((w) => {
              const active = liveWindowSec === w.key;
              return (
                <Button
                  key={w.key}
                  size="small"
                  onClick={() => setLiveWindowSec(w.key)}
                  sx={{
                    flex: 1,
                    minWidth: 0,
                    px: 0.75,
                    py: 0.35,
                    minHeight: "34px",
                    fontSize: "0.75rem",
                    fontWeight: 600,
                    textTransform: "none",
                    borderRadius: "6px",
                    ...monoSx,
                    backgroundColor: active ? TOKENS.accentTint : "transparent",
                    color: active ? TOKENS.accent : TOKENS.textSecondary,
                    border: `1px solid ${active ? TOKENS.accentBorder : "transparent"}`,
                    "&:hover": {
                      color: TOKENS.textPrimary,
                      backgroundColor: active ? TOKENS.accentTint : "rgba(255,255,255,0.04)",
                    },
                  }}
                >
                  {w.label}
                </Button>
              );
            })}
          </Box>
        </Grid>
      </Grid>

      {/* Chart */}
      <Box sx={{ height: 300, width: "100%" }}>
        <LineChart lineChartData={chartData} lineChartOptions={chartOptions} />
      </Box>

      {/* Summary Strip */}
      <Grid container spacing={1.5} mt={1.5}>
        {[
          { label: tr("Average", "Trung bình"), value: summary.avg !== "—" ? `${summary.avg}${unit ? ` ${unit}` : ""}` : "—" },
          { label: tr("Minimum", "Nhỏ nhất"), value: summary.min !== "—" ? `${summary.min}${unit ? ` ${unit}` : ""}` : "—" },
          { label: tr("Maximum", "Lớn nhất"), value: summary.max !== "—" ? `${summary.max}${unit ? ` ${unit}` : ""}` : "—" },
          { label: tr("Samples", "Số mẫu"), value: String(summary.pts) },
          { label: tr("Timespan", "Khoảng thời gian"), value: summary.dur },
        ].map((stat) => (
          <Grid item xs={6} sm={4} md key={stat.label}>
            <Box sx={wellSx}>
              <Typography sx={labelCapsSx}>{stat.label}</Typography>
              <Typography
                sx={{
                  fontSize: "1rem",
                  fontWeight: 600,
                  color: TOKENS.textPrimary,
                  mt: 0.4,
                  ...monoSx,
                  ...tabularSx,
                }}
              >
                {stat.value}
              </Typography>
            </Box>
          </Grid>
        ))}
      </Grid>
    </Box>
  );
}

LiveSensorChartPanel.propTypes = {
  meshNodes: PropTypes.arrayOf(PropTypes.object),
  latestSensors: PropTypes.arrayOf(PropTypes.object),
  wsConnected: PropTypes.bool,
  subscribeBurst: PropTypes.func,
  sensorCatalogVersion: PropTypes.number,
  selectedTarget: PropTypes.shape({
    nodeMac: PropTypes.string,
    sensor: PropTypes.string,
    field: PropTypes.string,
  }),
  onTargetChange: PropTypes.func,
};

export default LiveSensorChartPanel;
