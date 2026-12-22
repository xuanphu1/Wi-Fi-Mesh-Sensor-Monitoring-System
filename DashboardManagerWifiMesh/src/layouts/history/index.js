import { useEffect, useMemo, useRef, useState } from "react";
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
  IoRadioOutline,
  IoTimeOutline,
  IoCloudUploadOutline,
} from "react-icons/io5";

import DashboardLayout from "examples/LayoutContainers/DashboardLayout";
import DashboardNavbar from "examples/Navbars/DashboardNavbar";
import LineChart from "examples/Charts/LineCharts/LineChart";
import MsbImportDialog from "layouts/history/MsbImportDialog";
import { useMeshRealtime } from "context/meshRealtime";
import { useLanguage } from "context/language";
import { getWebSocketUrl, getHttpUrl } from "utils/wsConfig";
import {
  getAllSensorSchemas,
  isMeshUdpSensorPayload,
  parseMeshUdpSensorPayload,
} from "utils/meshUdpJsonSchema";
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

function toDateTimeLocalValue(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function normalizeMacRows(rows) {
  const map = new Map();
  (Array.isArray(rows) ? rows : []).forEach((r) => {
    const mac = String(r?.mac || r?.ip || "").trim();
    if (!mac) return;
    if (!map.has(mac)) map.set(mac, { mac, lastSeen: r?.lastSeen || null, sensors: r?.sensors || [] });
  });
  return Array.from(map.values());
}

function buildSensorOptions(availableSensors = null) {
  const sensors = new Map();
  getAllSensorSchemas().forEach((schema) => {
    const dbName = schema.dbName;
    if (availableSensors && !availableSensors.includes(dbName)) return;
    if (!sensors.has(dbName)) sensors.set(dbName, { label: schema.displayName, fields: [] });
    (schema.fields || []).forEach((d) => {
      sensors.get(dbName).fields.push({ key: d.key, label: d.description || d.key, unit: d.unit || "" });
    });
  });

  if (!availableSensors || availableSensors.includes("System")) {
    if (!sensors.has("System")) sensors.set("System", { label: "System", fields: [] });
    sensors.get("System").fields.push(
      { key: "packetloss", label: "Packet Loss", unit: "%" },
      { key: "battery_pct", label: "Battery Level", unit: "%" }
    );
  }

  if (!availableSensors || availableSensors.includes("Gateway")) {
    if (!sensors.has("Gateway")) sensors.set("Gateway", { label: "Gateway", fields: [] });
    sensors.get("Gateway").fields.push(
      { key: "cpu_load", label: "CPU Load", unit: "%" },
      { key: "ram_used", label: "RAM Used", unit: "%" },
      { key: "wifi_rssi", label: "Wi-Fi RSSI", unit: "dBm" },
      { key: "battery_v", label: "Battery Voltage", unit: "V" },
      { key: "uptime_s", label: "Uptime", unit: "s" }
    );
  }

  return Array.from(sensors.entries())
    .map(([name, data]) => ({ name, label: data.label, fields: data.fields }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

function History() {
  const { tr } = useLanguage();
  const { selectedGatewayId = "all", sensorCatalogVersion = 0 } = useMeshRealtime() || {};
  const wsUrl = getWebSocketUrl();
  const httpUrl = getHttpUrl();
  const [nodeMac, setNodeMac] = useState("");
  const [sensor, setSensor] = useState("");
  const [field, setField] = useState("");
  const [liveMode, setLiveMode] = useState(true);
  const [liveWindowSec, setLiveWindowSec] = useState(300); // default 5m rolling live window
  const [fromLocal, setFromLocal] = useState(() => toDateTimeLocalValue(Date.now() - 60 * 60_000));
  const [macs, setMacs] = useState([]);
  const [samples, setSamples] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [retryCnt, setRetryCnt] = useState(0);
  const [wsConnected, setWsConnected] = useState(false);
  const [msbDialogOpen, setMsbDialogOpen] = useState(false);

  const wsRef = useRef(null);
  const selectionRef = useRef({
    nodeMac: "",
    sensor: "",
    field: "",
    liveMode: true,
    liveWindowSec: 300,
  });

  useEffect(() => {
    selectionRef.current = { nodeMac, sensor, field, liveMode, liveWindowSec };
  }, [nodeMac, sensor, field, liveMode, liveWindowSec]);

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
    window.location.href = url.toString();
  };

  const availableSensorsForMac = useMemo(() => {
    if (!nodeMac) return null;
    const macData = macs.find((m) => m.mac === nodeMac);
    return macData && Array.isArray(macData.sensors) && macData.sensors.length > 0 ? macData.sensors : null;
  }, [macs, nodeMac]);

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
    if (!nodeMac && macs.length > 0) setNodeMac(macs[0].mac);
  }, [macs, nodeMac]);

  useEffect(() => {
    if (!wsUrl) {
      setError("WebSocket URL is not configured.");
      return undefined;
    }
    let disposed = false;
    let reconnectTimer;
    let metaTimer;

    const requestMeta = async () => {
      try {
        const metaUrl = new URL("/api/history/meta", httpUrl);
        metaUrl.searchParams.set("limit", "300");
        if (selectedGatewayId && selectedGatewayId !== "all") {
          metaUrl.searchParams.set("gw_id", selectedGatewayId);
        }
        const res = await fetch(metaUrl.toString());
        const data = await res.json();
        if (data.macs) {
          const list = normalizeMacRows(data.macs);
          setMacs(list);
          setNodeMac((prev) => {
            const trimmed = prev ? String(prev).trim() : "";
            if (trimmed && list.some((m) => m.mac === trimmed)) return trimmed;
            return list[0]?.mac || "";
          });
        }
      } catch (err) {
        setError(String(err.message));
      }
    };

    requestMeta();

    const open = () => {
      if (disposed) return;
      try {
        wsRef.current = new WebSocket(wsUrl);
      } catch {
        reconnectTimer = setTimeout(open, 3000);
        return;
      }

      wsRef.current.onopen = () => {
        setWsConnected(true);
        requestMeta();
        metaTimer = setInterval(requestMeta, 5000);
      };

      wsRef.current.onmessage = (ev) => {
        if (typeof ev.data !== "string") return;
        try {
          const msg = JSON.parse(ev.data);
          if (!msg || typeof msg !== "object") return;

          if (msg.type === "welcome" && Array.isArray(msg.nodeSnapshot)) {
            const fallbackMacs = normalizeMacRows(
              msg.nodeSnapshot.map((n) => ({ mac: n?.mac || n?.ip, lastSeen: n?.lastSeen || null }))
            );
            if (fallbackMacs.length > 0) {
              setMacs((prev) => (prev.length > 0 ? prev : fallbackMacs));
              setNodeMac((prev) => (prev ? String(prev).trim() : "") || fallbackMacs[0]?.mac || "");
            }
            return;
          }

          const sel = selectionRef.current;
          if (!sel.liveMode || !sel.nodeMac || !sel.sensor || !sel.field) return;

          const targetMacUpper = sel.nodeMac.trim().toUpperCase();
          let matchedValue = null;

          // 1. Live Mesh Node sensor telemetry (MSBIN v2 or JSON)
          if (isMeshUdpSensorPayload(msg)) {
            const parsedRes = parseMeshUdpSensorPayload(msg);
            if (parsedRes.ok && parsedRes.data) {
              const p = parsedRes.data;
              const msgMacUpper = String(p.staIpv4 || "").trim().toUpperCase();
              if (msgMacUpper === targetMacUpper) {
                if (sel.sensor === "System") {
                  if (sel.field === "battery_pct" && Number.isFinite(p.batteryPercent)) {
                    matchedValue = p.batteryPercent;
                  } else if (sel.field === "packetloss" && Number.isFinite(p.packetLoss)) {
                    matchedValue = p.packetLoss;
                  }
                } else {
                  const schemas = getAllSensorSchemas();
                  const targetSchema = schemas.find((s) => s.dbName === sel.sensor);
                  for (const portRow of p.ports || []) {
                    const typeMatches =
                      (targetSchema && Number(portRow.sensorType) === Number(targetSchema.sensorType)) ||
                      `SENSOR_${String(portRow.sensorName || "").toUpperCase().replace(/[^A-Z0-9]/g, "")}` ===
                        String(sel.sensor).toUpperCase().replace(/[^A-Z0-9_]/g, "");
                    if (!typeMatches) continue;
                    const reading = (portRow.readings || []).find((r) => r.key === sel.field);
                    if (reading && Number.isFinite(Number(reading.value))) {
                      matchedValue = Number(reading.value);
                      break;
                    }
                  }
                }
              }
            }
          } else if (msg.type === "gateway_status" && sel.sensor === "Gateway") {
            // 2. Live Gateway metrics
            const gwMacUpper = String(msg.mac || msg.sta_mac || "").trim().toUpperCase();
            if (gwMacUpper && gwMacUpper === targetMacUpper) {
              const gwFieldMap = {
                cpu_load: msg.cpu_load_percent,
                ram_used: msg.ram_used_percent,
                wifi_rssi: msg.wifi_rssi,
                battery_v: msg.battery_voltage_v,
                uptime_s: msg.uptime_s,
              };
              const val = Number(gwFieldMap[sel.field]);
              if (Number.isFinite(val)) matchedValue = val;
            }
          } else if (
            msg.type === "packetloss_update" &&
            sel.sensor === "System" &&
            sel.field === "packetloss" &&
            msg.data &&
            typeof msg.data === "object"
          ) {
            const entry = Object.entries(msg.data).find(
              ([k]) => String(k).trim().toUpperCase() === targetMacUpper
            );
            if (entry && Number.isFinite(Number(entry[1]))) {
              matchedValue = Number(entry[1]);
            }
          }

          if (matchedValue !== null && Number.isFinite(matchedValue)) {
            const nowMs = Date.now();
            const nowIso = new Date(nowMs).toISOString();
            const cutoffMs = sel.liveWindowSec > 0 ? nowMs - sel.liveWindowSec * 1000 : 0;
            setSamples((prev) => {
              const next = [...prev, { time: nowIso, value: matchedValue }];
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
        } catch {}
      };

      wsRef.current.onclose = () => {
        setWsConnected(false);
        if (disposed) return;
        if (metaTimer) clearInterval(metaTimer);
        reconnectTimer = setTimeout(open, 3000);
      };

      wsRef.current.onerror = () => {
        setError("Unable to reach telemetry server.");
        setLoading(false);
      };
    };

    open();
    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (metaTimer) clearInterval(metaTimer);
      if (wsRef.current) {
        wsRef.current.onopen = null;
        wsRef.current.onmessage = null;
        wsRef.current.onclose = null;
        wsRef.current.onerror = null;
        wsRef.current.close();
      }
    };
  }, [wsUrl, httpUrl, selectedGatewayId]);

  useEffect(() => {
    if (!nodeMac || !sensor || !field) {
      setSamples([]);
      return;
    }

    setLoading(true);
    setError("");
    const from = liveMode
      ? liveWindowSec > 0
        ? new Date(Date.now() - liveWindowSec * 1000).toISOString()
        : null
      : fromLocal
        ? new Date(fromLocal).toISOString()
        : null;
    const url = new URL("/api/history/series", httpUrl);
    url.searchParams.append("mac", nodeMac);
    url.searchParams.append("sensorName", sensor);
    url.searchParams.append("field", field);
    if (from) url.searchParams.append("from", from);
    url.searchParams.append("limit", "2000");

    fetch(url.toString())
      .then((res) => res.json())
      .then((data) => {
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
        setError("Failed to load history series: " + err.message);
        setLoading(false);
      });
  }, [nodeMac, sensor, field, fromLocal, liveMode, liveWindowSec, retryCnt, httpUrl]);

  const chartPoints = useMemo(
    () =>
      samples
        .map((s) => ({ x: new Date(s.time).getTime(), y: Number(s.value) }))
        .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)),
    [samples]
  );

  const selectedFieldMeta = useMemo(() => currentSensorFields.find((f) => f.key === field) || null, [currentSensorFields, field]);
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
        toolbar: { show: false },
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
        axisBorder: { color: TOKENS.borderDefault },
        axisTicks: { color: TOKENS.borderDefault },
        labels: {
          datetimeUTC: false,
          style: { colors: TOKENS.textMuted, fontSize: "11px", fontFamily: TOKENS.fontMono },
          formatter: (val) =>
            val ? new Date(val).toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "",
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
    [unit]
  );

  const summary = useMemo(() => {
    const avg = chartPoints.length
      ? (chartPoints.reduce((a, b) => a + b.y, 0) / chartPoints.length).toFixed(2)
      : "—";
    const minVal = chartPoints.length ? Math.min(...chartPoints.map((s) => s.y)).toFixed(2) : "—";
    const maxVal = chartPoints.length ? Math.max(...chartPoints.map((s) => s.y)).toFixed(2) : "—";
    const durationMs = chartPoints.length >= 2 ? chartPoints[chartPoints.length - 1].x - chartPoints[0].x : 0;
    const totalSec = Math.floor(durationMs / 1000);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const dur =
      hrs > 0
        ? `${hrs}h ${mins}m`
        : mins > 0
          ? `${mins}m ${secs}s`
          : `${secs}s`;
    const latestVal = chartPoints.length > 0 ? chartPoints[chartPoints.length - 1].y : null;
    return { avg, min: minVal, max: maxVal, pts: chartPoints.length, dur, latestVal };
  }, [chartPoints]);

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
                onChange={(e) => setNodeMac(String(e.target.value || "").trim())}
                MenuProps={selectMenuProps}
              >
                {macs.length === 0 && (
                  <MenuItem value="" disabled>
                    {tr("No devices in database", "Chưa có thiết bị trong cơ sở dữ liệu")}
                  </MenuItem>
                )}
                {macs.map((n) => (
                  <MenuItem key={n.mac} value={n.mac}>
                    {n.sensors?.includes("Gateway") ? `${n.mac} (Gateway)` : n.mac}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </Grid>

          <Grid item xs={12} sm={6} lg={3}>
            <FormControl fullWidth size="small" sx={filterInputSx}>
              <InputLabel id="history-sensor-label">{tr("Sensor Source", "Nguồn cảm biến")}</InputLabel>
              <Select
                labelId="history-sensor-label"
                label={tr("Sensor Source", "Nguồn cảm biến")}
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
            {liveMode ? (
              <Box>
                <Typography sx={{ fontSize: "0.7rem", color: TOKENS.textMuted, mb: 0.45 }}>
                  {tr("Live Rolling Window", "Khung thời gian Live")}
                </Typography>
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
                          minHeight: "32px",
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
              </Box>
            ) : (
              <TextField
                fullWidth
                size="small"
                type="datetime-local"
                label={tr("Start Time", "Thời gian bắt đầu")}
                value={fromLocal}
                onChange={(e) => setFromLocal(e.target.value)}
                InputLabelProps={{ shrink: true }}
                inputProps={{ step: 60 }}
                sx={filterInputSx}
              />
            )}
          </Grid>
        </Grid>
      </Box>

      {/* Main Chart Panel */}
      <Box sx={panelSx}>
        <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 1.5, mb: 2 }}>
          <Box>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1.25, flexWrap: "wrap" }}>
              <Typography component="h2" sx={sectionTitleSx}>
                {tr("Telemetry Time Series", "Biểu đồ dữ liệu theo thời gian")}
              </Typography>
              {liveMode && (
                <Box
                  component="span"
                  sx={{
                    ...statusBadgeSx(wsConnected ? "success" : "warning"),
                    ...monoSx,
                  }}
                >
                  <Box
                    sx={{
                      width: 6,
                      height: 6,
                      borderRadius: "50%",
                      backgroundColor: wsConnected ? TOKENS.success : TOKENS.warning,
                    }}
                  />
                  {wsConnected ? "LIVE" : tr("RECONNECTING", "ĐANG KẾT NỐI")}
                </Box>
              )}
              {liveMode && summary.latestVal != null && (
                <Typography
                  component="span"
                  sx={{
                    fontSize: "0.9375rem",
                    fontWeight: 700,
                    color: TOKENS.accent,
                    ...monoSx,
                  }}
                >
                  {summary.latestVal.toFixed(2)}
                  {unit ? ` ${unit}` : ""}
                </Typography>
              )}
            </Box>
            <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.25, ...monoSx }}>
              {nodeMac || "—"} · {sensor || "—"} · {selectedFieldMeta?.label || field || "—"} · {samples.length}{" "}
              {tr("sample(s)", "mẫu")}
            </Typography>
          </Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
            {/* Live / History Mode Toggle */}
            <Box
              role="group"
              aria-label={tr("Chart Mode", "Chế độ biểu đồ")}
              sx={{
                display: "inline-flex",
                p: "2px",
                borderRadius: "8px",
                backgroundColor: TOKENS.bgWell,
                border: `1px solid ${TOKENS.borderDefault}`,
              }}
            >
              <Button
                size="small"
                onClick={() => setLiveMode(true)}
                startIcon={<IoRadioOutline size={14} />}
                sx={{
                  minWidth: 0,
                  px: 1.4,
                  py: 0.4,
                  minHeight: "30px",
                  fontSize: "0.75rem",
                  fontWeight: 600,
                  textTransform: "none",
                  borderRadius: "6px",
                  backgroundColor: liveMode ? TOKENS.successTint : "transparent",
                  color: liveMode ? TOKENS.success : TOKENS.textSecondary,
                  border: `1px solid ${liveMode ? TOKENS.successBorder : "transparent"}`,
                  "&:hover": {
                    color: TOKENS.textPrimary,
                    backgroundColor: liveMode ? TOKENS.successTint : "rgba(255,255,255,0.04)",
                  },
                }}
              >
                Live
              </Button>
              <Button
                size="small"
                onClick={() => setLiveMode(false)}
                startIcon={<IoTimeOutline size={14} />}
                sx={{
                  minWidth: 0,
                  px: 1.4,
                  py: 0.4,
                  minHeight: "30px",
                  fontSize: "0.75rem",
                  fontWeight: 600,
                  textTransform: "none",
                  borderRadius: "6px",
                  backgroundColor: !liveMode ? TOKENS.accentTint : "transparent",
                  color: !liveMode ? TOKENS.accent : TOKENS.textSecondary,
                  border: `1px solid ${!liveMode ? TOKENS.accentBorder : "transparent"}`,
                  "&:hover": {
                    color: TOKENS.textPrimary,
                    backgroundColor: !liveMode ? TOKENS.accentTint : "rgba(255,255,255,0.04)",
                  },
                }}
              >
                {tr("History", "Lịch sử")}
              </Button>
            </Box>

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
              Retry
            </Button>
          </Box>
        )}

        {loading && (
          <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, mb: 1.5 }}>
            Loading historical samples...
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
