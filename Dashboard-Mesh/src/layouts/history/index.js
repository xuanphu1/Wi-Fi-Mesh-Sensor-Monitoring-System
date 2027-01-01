import { useEffect, useMemo, useState } from "react";
import Grid from "@mui/material/Grid";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import MenuItem from "@mui/material/MenuItem";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import Select from "@mui/material/Select";
import TextField from "@mui/material/TextField";
import Button from "@mui/material/Button";
import {
  IoDownloadOutline,
  IoRefreshOutline,
  IoCloudUploadOutline,
  IoAddOutline,
  IoRemoveOutline,
  IoContractOutline,
} from "react-icons/io5";

import DashboardLayout from "examples/LayoutContainers/DashboardLayout";
import DashboardNavbar from "examples/Navbars/DashboardNavbar";
import LineChart from "examples/Charts/LineCharts/LineChart";
import MsbImportDialog from "layouts/history/MsbImportDialog";
import { useMeshRealtime } from "context/meshRealtime";
import { useLanguage } from "context/language";
import { getHttpUrl } from "utils/wsConfig";
import { getAllSensorSchemas, sensorTypeToDbName } from "utils/meshUdpJsonSchema";
import {
  TOKENS,
  panelSx,
  wellSx,
  monoSx,
  tabularSx,
  sectionTitleSx,
  labelCapsSx,
  filterInputSx,
  selectMenuProps,
  secondaryBtnSx,
} from "assets/theme/surfaceStyles";

const QUICK_RANGES = [
  { key: "15m", label: "15m", ms: 15 * 60_000 },
  { key: "1h", label: "1h", ms: 60 * 60_000 },
  { key: "6h", label: "6h", ms: 6 * 3600_000 },
  { key: "24h", label: "24h", ms: 24 * 3600_000 },
  { key: "7d", label: "7d", ms: 7 * 24 * 3600_000 },
  { key: "all", label: "All", ms: 0 },
];

function toDateTimeLocalValue(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function normalizeMacRows(rows) {
  const map = new Map();
  (Array.isArray(rows) ? rows : []).forEach((r) => {
    const mac = String(r?.mac || r?.ip || "").trim().toUpperCase();
    if (!mac) return;
    if (!map.has(mac)) {
      map.set(mac, {
        mac,
        lastSeen: r?.lastSeen || null,
        sensors: Array.isArray(r?.sensors) ? r.sensors : [],
        sensorMeta: Array.isArray(r?.sensorMeta) ? r.sensorMeta : [],
      });
    }
  });
  return Array.from(map.values());
}

function buildSensorOptions(availableSensors = null) {
  const sensors = new Map();
  const hasFilter = Array.isArray(availableSensors);
  getAllSensorSchemas().forEach((schema) => {
    const dbName = schema.dbName;
    if (hasFilter && !availableSensors.includes(dbName)) return;
    if (!sensors.has(dbName)) sensors.set(dbName, { label: schema.displayName, fields: [] });
    (schema.fields || []).forEach((d) => {
      sensors.get(dbName).fields.push({ key: d.key, label: d.description || d.key, unit: d.unit || "" });
    });
  });

  if (!hasFilter || availableSensors.includes("System")) {
    if (!sensors.has("System")) sensors.set("System", { label: "System", fields: [] });
    sensors.get("System").fields.push(
      { key: "packetloss", label: "Packet Loss", unit: "%" },
      { key: "battery_pct", label: "Battery Level", unit: "%" }
    );
  }

  if (!hasFilter || availableSensors.includes("Gateway")) {
    if (!sensors.has("Gateway")) sensors.set("Gateway", { label: "Gateway", fields: [] });
    sensors.get("Gateway").fields.push(
      { key: "cpu_load", label: "CPU Load", unit: "%" },
      { key: "ram_used", label: "RAM Used", unit: "%" },
      { key: "wifi_rssi", label: "Wi-Fi RSSI", unit: "dBm" },
      { key: "battery_v", label: "Battery Voltage", unit: "V" },
      { key: "uptime_s", label: "Uptime", unit: "s" }
    );
  }

  const list = Array.from(sensors.entries()).map(([name, data]) => ({
    name,
    label: data.label,
    fields: data.fields,
  }));

  if (hasFilter) {
    const order = new Map(availableSensors.map((name, idx) => [name, idx]));
    return list.sort((a, b) => (order.get(a.name) ?? 999) - (order.get(b.name) ?? 999));
  }
  return list.sort((a, b) => a.label.localeCompare(b.label));
}

function History() {
  const { tr } = useLanguage();
  const {
    selectedGatewayId = "all",
    sensorCatalogVersion = 0,
    filteredNodes: liveNodes = [],
  } = useMeshRealtime() || {};
  const httpUrl = getHttpUrl();
  const [nodeMac, setNodeMac] = useState("");
  const [sensor, setSensor] = useState("");
  const [field, setField] = useState("");
  const [activePreset, setActivePreset] = useState("1h");
  const [fromLocal, setFromLocal] = useState(() => toDateTimeLocalValue(Date.now() - 60 * 60_000));
  const [toLocal, setToLocal] = useState("");
  const [macs, setMacs] = useState([]);
  const [samples, setSamples] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [retryCnt, setRetryCnt] = useState(0);
  const [msbDialogOpen, setMsbDialogOpen] = useState(false);
  const [zoomRange, setZoomRange] = useState(null);

  const handleSelectPreset = (preset) => {
    setActivePreset(preset.key);
    setFromLocal(preset.ms > 0 ? toDateTimeLocalValue(Date.now() - preset.ms) : "");
    setToLocal("");
  };

  const handleDownloadCsv = () => {
    if (!samples || samples.length === 0) return;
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
    a.download = `history_${(nodeMac || "unknown").replace(/:/g, "-")}_${sensor}_${field}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadAllMacCsv = () => {
    if (!nodeMac) return;
    const url = new URL("/api/history/export", httpUrl);
    url.searchParams.append("mac", nodeMac);
    if (fromLocal) {
      const d = new Date(fromLocal);
      if (Number.isFinite(d.getTime())) url.searchParams.append("from", d.toISOString());
    }
    if (toLocal) {
      const d = new Date(toLocal);
      if (Number.isFinite(d.getTime())) url.searchParams.append("to", d.toISOString());
    }
    window.location.href = url.toString();
  };

  // Load device MAC list + recorded per-node sensors from SQLite scoped to [fromLocal, toLocal]
  useEffect(() => {
    let disposed = false;
    const requestMeta = async () => {
      try {
        const metaUrl = new URL("/api/history/meta", httpUrl);
        metaUrl.searchParams.set("limit", "300");
        if (selectedGatewayId && selectedGatewayId !== "all") {
          metaUrl.searchParams.set("gw_id", selectedGatewayId);
        }
        if (fromLocal) {
          const d = new Date(fromLocal);
          if (Number.isFinite(d.getTime())) metaUrl.searchParams.set("from", d.toISOString());
        }
        if (toLocal) {
          const d = new Date(toLocal);
          if (Number.isFinite(d.getTime())) metaUrl.searchParams.set("to", d.toISOString());
        }
        const res = await fetch(metaUrl.toString());
        const data = await res.json();
        if (disposed) return;
        if (data.macs) {
          const list = normalizeMacRows(data.macs);
          setMacs(list);
          setNodeMac((prev) => {
            const trimmed = prev ? String(prev).trim().toUpperCase() : "";
            if (trimmed && list.some((m) => m.mac === trimmed)) return trimmed;
            return list[0]?.mac || "";
          });
        }
      } catch (err) {
        if (!disposed) setError(String(err.message));
      }
    };

    requestMeta();
    const timer = setInterval(requestMeta, 15000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [httpUrl, selectedGatewayId, fromLocal, toLocal, retryCnt]);

  const liveSensorsByMac = useMemo(() => {
    const map = new Map();
    (Array.isArray(liveNodes) ? liveNodes : []).forEach((n) => {
      const macKey = String(n?.mac || n?.id || "").trim().toUpperCase();
      if (!macKey) return;
      const detected = [];
      (Array.isArray(n.ports) ? n.ports : []).forEach((p) => {
        if (p && Number.isFinite(Number(p.sensorType)) && Number(p.sensorType) >= 0) {
          const dbName = sensorTypeToDbName(Number(p.sensorType));
          if (dbName && !detected.includes(dbName)) detected.push(dbName);
        }
      });
      map.set(macKey, { online: Boolean(n.online), sensors: detected });
    });
    return map;
  }, [liveNodes]);

  const effectiveMacs = useMemo(() => {
    const map = new Map();
    (Array.isArray(macs) ? macs : []).forEach((m) => {
      const macKey = String(m?.mac || "").trim().toUpperCase();
      if (!macKey) return;
      map.set(macKey, { ...m, mac: macKey });
    });
    liveSensorsByMac.forEach((info, macKey) => {
      if (!map.has(macKey)) {
        map.set(macKey, {
          mac: macKey,
          lastSeen: new Date().toISOString(),
          sensors: info.sensors.length > 0 ? [...info.sensors, "System"] : ["System"],
        });
      }
    });
    return Array.from(map.values());
  }, [macs, liveSensorsByMac]);

  // Show ONLY sensors recorded in SQLite (or currently attached) for THIS specific node
  const availableSensorsForMac = useMemo(() => {
    const macKey = String(nodeMac || "").trim().toUpperCase();
    if (!macKey) return [];
    const liveInfo = liveSensorsByMac.get(macKey);
    const macData = effectiveMacs.find((m) => m.mac === macKey);
    const dbSensors = Array.isArray(macData?.sensors) ? macData.sensors : [];

    const merged = [];
    (liveInfo?.sensors || []).forEach((s) => {
      if (s && s !== "System" && !merged.includes(s)) merged.push(s);
    });
    dbSensors.forEach((s) => {
      if (s && s !== "System" && !merged.includes(s)) merged.push(s);
    });
    if (merged.length > 0 || dbSensors.includes("System") || liveInfo) {
      merged.push("System");
    }
    return merged;
  }, [effectiveMacs, liveSensorsByMac, nodeMac]);

  const activeMacSensorMetaMap = useMemo(() => {
    const macKey = String(nodeMac || "").trim().toUpperCase();
    const macData = effectiveMacs.find((m) => m.mac === macKey);
    const map = new Map();
    (Array.isArray(macData?.sensorMeta) ? macData.sensorMeta : []).forEach((item) => {
      if (item && item.name) map.set(item.name, item);
    });
    return map;
  }, [effectiveMacs, nodeMac]);

  const activeLiveSensorSet = useMemo(() => {
    const macKey = String(nodeMac || "").trim().toUpperCase();
    const liveInfo = liveSensorsByMac.get(macKey);
    return new Set(liveInfo?.online ? liveInfo.sensors || [] : []);
  }, [liveSensorsByMac, nodeMac]);

  const sensorConfig = useMemo(
    () => buildSensorOptions(availableSensorsForMac),
    [availableSensorsForMac, sensorCatalogVersion]
  );

  const currentSensorFields = useMemo(() => {
    const match = sensorConfig.find((s) => s.name === sensor);
    return match ? match.fields : [];
  }, [sensorConfig, sensor]);

  useEffect(() => {
    if (sensorConfig.length > 0 && (!sensor || !sensorConfig.find((s) => s.name === sensor))) {
      setSensor(sensorConfig[0].name);
    }
  }, [sensorConfig, sensor]);

  useEffect(() => {
    if (currentSensorFields.length > 0 && (!field || !currentSensorFields.find((f) => f.key === field))) {
      setField(currentSensorFields[0].key);
    }
  }, [currentSensorFields, field]);

  useEffect(() => {
    if (!nodeMac && effectiveMacs.length > 0) setNodeMac(effectiveMacs[0].mac);
  }, [effectiveMacs, nodeMac]);

  // Fetch historical series from SQLite
  useEffect(() => {
    if (!nodeMac || !sensor || !field) {
      setSamples([]);
      return undefined;
    }

    let cancelled = false;
    setLoading(true);
    setError("");
    setZoomRange(null);
    const url = new URL("/api/history/series", httpUrl);
    url.searchParams.append("mac", nodeMac);
    url.searchParams.append("sensorName", sensor);
    url.searchParams.append("field", field);
    if (fromLocal) {
      const d = new Date(fromLocal);
      if (Number.isFinite(d.getTime())) url.searchParams.append("from", d.toISOString());
    }
    if (toLocal) {
      const d = new Date(toLocal);
      if (Number.isFinite(d.getTime())) url.searchParams.append("to", d.toISOString());
    }
    url.searchParams.append("limit", "2000");

    fetch(url.toString())
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        if (data.error) {
          setError(String(data.error));
          setLoading(false);
          return;
        }
        setSamples(Array.isArray(data.items) ? data.items : []);
        setLoading(false);
        setError("");
      })
      .catch((err) => {
        if (cancelled) return;
        setError("Failed to load history series: " + err.message);
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [nodeMac, sensor, field, fromLocal, toLocal, retryCnt, httpUrl]);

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
    setZoomRange({ min: nextMin, max: nextMax });
  };

  const selectedFieldMeta = useMemo(
    () => currentSensorFields.find((f) => f.key === field) || null,
    [currentSensorFields, field]
  );
  const unit = selectedFieldMeta?.unit || "";

  const chartData = useMemo(
    () => [
      {
        name: sensor ? `${sensor} · ${selectedFieldMeta?.label || field}` : field || "value",
        data: chartPoints,
      },
    ],
    [sensor, selectedFieldMeta, field, chartPoints]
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
      ? (pts.reduce((a, b) => a + b.y, 0) / pts.length).toFixed(2)
      : "—";
    const minVal = pts.length ? Math.min(...pts.map((s) => s.y)).toFixed(2) : "—";
    const maxVal = pts.length ? Math.max(...pts.map((s) => s.y)).toFixed(2) : "—";
    const durationMs =
      pts.length >= 2 ? pts[pts.length - 1].x - pts[0].x : 0;
    const totalSec = Math.floor(durationMs / 1000);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const dur = hrs > 0 ? `${hrs}h ${mins}m` : mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
    return { avg, min: minVal, max: maxVal, pts: pts.length, dur };
  }, [visiblePoints]);

  return (
    <DashboardLayout>
      <DashboardNavbar />

      {/* Filter Controls */}
      <Box sx={{ ...panelSx, mb: 2.5 }}>
        <Grid container spacing={2} alignItems="center">
          <Grid item xs={12} sm={6} lg={3}>
            <FormControl fullWidth size="small" sx={filterInputSx}>
              <InputLabel id="history-mac-label">{tr("Device MAC / IP", "Địa chỉ MAC / IP thiết bị")}</InputLabel>
              <Select
                labelId="history-mac-label"
                label={tr("Device MAC / IP", "Địa chỉ MAC / IP thiết bị")}
                value={nodeMac}
                onChange={(e) => setNodeMac(String(e.target.value || "").trim().toUpperCase())}
                MenuProps={selectMenuProps}
              >
                {effectiveMacs.length === 0 && (
                  <MenuItem value="" disabled>
                    {tr("No devices in database", "Chưa có thiết bị trong cơ sở dữ liệu")}
                  </MenuItem>
                )}
                {effectiveMacs.map((n) => (
                  <MenuItem key={n.mac} value={n.mac}>
                    {n.sensors?.includes("Gateway") ? `${n.mac} (Gateway)` : n.mac}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </Grid>

          <Grid item xs={12} sm={6} lg={3}>
            <FormControl fullWidth size="small" sx={filterInputSx}>
              <InputLabel id="history-sensor-label">{tr("Recorded Sensor", "Cảm biến đã ghi nhận")}</InputLabel>
              <Select
                labelId="history-sensor-label"
                label={tr("Recorded Sensor", "Cảm biến đã ghi nhận")}
                value={sensor}
                onChange={(e) => setSensor(e.target.value)}
                MenuProps={selectMenuProps}
              >
                {sensorConfig.map((s) => {
                  const meta = activeMacSensorMetaMap.get(s.name);
                  const isAttached = activeLiveSensorSet.has(s.name);
                  const cntText =
                    meta && Number(meta.sampleCount) > 0
                      ? `${Number(meta.sampleCount).toLocaleString()} ${tr("pts", "mẫu")}`
                      : "";
                  const suffix = [
                    isAttached ? tr("Live", "Đang gắn") : "",
                    cntText,
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <MenuItem key={s.name} value={s.name}>
                      {suffix ? `${s.label} (${suffix})` : s.label}
                    </MenuItem>
                  );
                })}
              </Select>
            </FormControl>
          </Grid>

          <Grid item xs={12} sm={6} lg={3}>
            <FormControl fullWidth size="small" sx={filterInputSx}>
              <InputLabel id="history-field-label">{tr("Metric Field", "Trường dữ liệu")}</InputLabel>
              <Select
                labelId="history-field-label"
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
              aria-label={tr("Quick Time Range", "Khoảng thời gian nhanh")}
              sx={{
                display: "inline-flex",
                width: "100%",
                p: "2px",
                borderRadius: "8px",
                backgroundColor: TOKENS.bgWell,
                border: `1px solid ${TOKENS.borderInput}`,
              }}
            >
              {QUICK_RANGES.map((r) => {
                const active = activePreset === r.key;
                return (
                  <Button
                    key={r.key}
                    size="small"
                    onClick={() => handleSelectPreset(r)}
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
                    {r.label}
                  </Button>
                );
              })}
            </Box>
          </Grid>

          <Grid item xs={12} sm={6} lg={4}>
            <TextField
              fullWidth
              size="small"
              type="datetime-local"
              label={tr("From Time", "Từ thời điểm")}
              value={fromLocal}
              onChange={(e) => {
                setActivePreset("");
                setFromLocal(e.target.value);
              }}
              InputLabelProps={{ shrink: true }}
              inputProps={{ step: 60 }}
              sx={filterInputSx}
            />
          </Grid>

          <Grid item xs={12} sm={6} lg={4}>
            <TextField
              fullWidth
              size="small"
              type="datetime-local"
              label={tr("To Time (blank = now)", "Đến thời điểm (trống = hiện tại)")}
              value={toLocal}
              onChange={(e) => {
                setActivePreset("");
                setToLocal(e.target.value);
              }}
              InputLabelProps={{ shrink: true }}
              inputProps={{ step: 60 }}
              sx={filterInputSx}
            />
          </Grid>

          <Grid item xs={12} lg={4} sx={{ display: "flex", justifyContent: { xs: "flex-start", lg: "flex-end" } }}>
            <Button
              size="small"
              disabled={!nodeMac || loading}
              onClick={() => setRetryCnt((c) => c + 1)}
              startIcon={<IoRefreshOutline size={14} />}
              sx={secondaryBtnSx}
            >
              {tr("Reload History", "Tải lại dữ liệu")}
            </Button>
          </Grid>
        </Grid>
      </Box>

      {/* Main Historical Chart Panel */}
      <Box sx={panelSx}>
        <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 1.5, mb: 2 }}>
          <Box>
            <Typography component="h2" sx={sectionTitleSx}>
              {tr("Historical Telemetry Chart", "Biểu đồ dữ liệu lịch sử")}
            </Typography>
            <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.25, ...monoSx }}>
              {nodeMac || "—"} · {sensor || "—"} · {selectedFieldMeta?.label || field || "—"} · {samples.length}{" "}
              {tr("sample(s)", "mẫu")}
            </Typography>
          </Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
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
                onClick={() => setZoomRange(null)}
                startIcon={<IoContractOutline size={14} />}
                sx={secondaryBtnSx}
              >
                {tr("Reset Zoom", "Khôi phục Zoom")}
              </Button>
            )}
            <Button
              size="small"
              disabled={samples.length === 0}
              onClick={handleDownloadCsv}
              startIcon={<IoDownloadOutline size={14} />}
              sx={secondaryBtnSx}
            >
              {tr("Export Chart CSV", "Xuất CSV biểu đồ")}
            </Button>
            <Button
              size="small"
              disabled={!nodeMac}
              onClick={handleDownloadAllMacCsv}
              startIcon={<IoDownloadOutline size={14} />}
              sx={secondaryBtnSx}
            >
              {tr("Export All Device CSV", "Xuất toàn bộ CSV thiết bị")}
            </Button>
            <Button
              size="small"
              onClick={() => setMsbDialogOpen(true)}
              startIcon={<IoCloudUploadOutline size={14} />}
              sx={{
                ...secondaryBtnSx,
                color: TOKENS.accent,
                borderColor: TOKENS.accentBorder,
                backgroundColor: TOKENS.accentTint,
                "&:hover": {
                  backgroundColor: "rgba(56, 189, 248, 0.2)",
                  borderColor: TOKENS.accent,
                  color: TOKENS.textPrimary,
                },
              }}
            >
              {tr("Import SD (.msb) → CSV", "Import file SD (.msb) → CSV")}
            </Button>
          </Box>
        </Box>

        {error && !loading && (
          <Box
            sx={{
              p: 1.5,
              mb: 2,
              borderRadius: "8px",
              backgroundColor: TOKENS.errorTint,
              border: `1px solid ${TOKENS.errorBorder}`,
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 1.5,
            }}
          >
            <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.error }}>
              {error}
            </Typography>
            <Button size="small" onClick={() => setRetryCnt((c) => c + 1)} startIcon={<IoRefreshOutline size={14} />} sx={secondaryBtnSx}>
              {tr("Retry", "Thử lại")}
            </Button>
          </Box>
        )}

        {loading && (
          <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, mb: 1.5 }}>
            {tr("Loading historical samples...", "Đang tải dữ liệu lịch sử...")}
          </Typography>
        )}

        <Box sx={{ height: 340, width: "100%" }}>
          <LineChart lineChartData={chartData} lineChartOptions={chartOptions} />
        </Box>

        {/* Summary Metrics Strip */}
        <Grid container spacing={1.5} mt={2}>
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
                <Typography sx={{ fontSize: "1.0625rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.5, ...monoSx, ...tabularSx }}>
                  {stat.value}
                </Typography>
              </Box>
            </Grid>
          ))}
        </Grid>
      </Box>

      <MsbImportDialog open={msbDialogOpen} onClose={() => setMsbDialogOpen(false)} />
    </DashboardLayout>
  );
}

export default History;
