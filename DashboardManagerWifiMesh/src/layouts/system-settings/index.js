import React, { useState, useEffect, useMemo } from "react";
import Grid from "@mui/material/Grid";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import TextField from "@mui/material/TextField";
import Button from "@mui/material/Button";
import Switch from "@mui/material/Switch";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import LinearProgress from "@mui/material/LinearProgress";
import MenuItem from "@mui/material/MenuItem";
import ReactApexChart from "react-apexcharts";
import { IoSaveOutline, IoRefreshOutline, IoOpenOutline, IoLanguageOutline } from "react-icons/io5";

import DashboardLayout from "examples/LayoutContainers/DashboardLayout";
import DashboardNavbar from "examples/Navbars/DashboardNavbar";
import { useDashboardRealtime } from "hooks/useDashboardRealtime";
import { useLanguage } from "context/language";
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
  primaryBtnSx,
  secondaryBtnSx,
} from "assets/theme/surfaceStyles";

const PREFS_STORAGE_KEY = "msms_console_preferences_v1";

const DEFAULT_PREFS = {
  systemTimeout: 60,
  refreshMs: 1000,
  emailEnabled: true,
  severityFilters: { info: true, warning: true, critical: true },
  sensorThresholds: {
    0: { temp: 35, hum: 80, press: 1013 },
    1: { co2: 800 },
    2: { pm1: 35, pm25: 35, pm10: 50 },
    3: { temp: 35, hum: 80 },
    4: { temp: 35, hum: 80 },
  },
};

const SENSOR_METRICS = {
  0: [
    { key: "temp", en: "Temperature Threshold (°C)", vi: "Ngưỡng nhiệt độ (°C)" },
    { key: "hum", en: "Humidity Threshold (%)", vi: "Ngưỡng độ ẩm (%)" },
    { key: "press", en: "Pressure Threshold (hPa)", vi: "Ngưỡng áp suất (hPa)" },
  ],
  1: [{ key: "co2", en: "CO2 Threshold (ppm)", vi: "Ngưỡng CO2 (ppm)" }],
  2: [
    { key: "pm1", en: "PM1.0 Threshold (µg/m³)", vi: "Ngưỡng PM1.0 (µg/m³)" },
    { key: "pm25", en: "PM2.5 Threshold (µg/m³)", vi: "Ngưỡng PM2.5 (µg/m³)" },
    { key: "pm10", en: "PM10 Threshold (µg/m³)", vi: "Ngưỡng PM10 (µg/m³)" },
  ],
  3: [
    { key: "temp", en: "Temperature Threshold (°C)", vi: "Ngưỡng nhiệt độ (°C)" },
    { key: "hum", en: "Humidity Threshold (%)", vi: "Ngưỡng độ ẩm (%)" },
  ],
  4: [
    { key: "temp", en: "Temperature Threshold (°C)", vi: "Ngưỡng nhiệt độ (°C)" },
    { key: "hum", en: "Humidity Threshold (%)", vi: "Ngưỡng độ ẩm (%)" },
  ],
};

function loadSavedPrefs() {
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_PREFS,
      ...parsed,
      severityFilters: { ...DEFAULT_PREFS.severityFilters, ...(parsed.severityFilters || {}) },
      sensorThresholds: { ...DEFAULT_PREFS.sensorThresholds, ...(parsed.sensorThresholds || {}) },
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function formatUptime(secs) {
  if (!secs || Number.isNaN(secs)) return "0s";
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = Math.floor(secs % 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function SystemSettings() {
  const { serverMetrics, serverMetricsSeries } = useDashboardRealtime();
  const { lang, setLang, tr } = useLanguage();
  const [initialHwInfo, setInitialHwInfo] = useState(null);

  const initialPrefs = useMemo(() => loadSavedPrefs(), []);
  const [systemTimeout, setSystemTimeout] = useState(initialPrefs.systemTimeout);
  const [refreshMs, setRefreshMs] = useState(initialPrefs.refreshMs);
  const [selectedSensor, setSelectedSensor] = useState(1);
  const [sensorThresholds, setSensorThresholds] = useState(initialPrefs.sensorThresholds);
  const [emailEnabled, setEmailEnabled] = useState(initialPrefs.emailEnabled);
  const [severityFilters, setSeverityFilters] = useState(initialPrefs.severityFilters);
  const [savedNotice, setSavedNotice] = useState("");

  useEffect(() => {
    fetch("/api/system/info")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) setInitialHwInfo(data);
      })
      .catch(() => {});
  }, []);

  const handleSaveSettings = () => {
    try {
      window.localStorage.setItem(
        PREFS_STORAGE_KEY,
        JSON.stringify({ systemTimeout, refreshMs, emailEnabled, severityFilters, sensorThresholds })
      );
      setSavedNotice(tr("Saved to local console preferences.", "Đã lưu cấu hình vào trình duyệt."));
      setTimeout(() => setSavedNotice(""), 3500);
    } catch {
      setSavedNotice(
        tr(
          "Unable to persist preferences to browser storage.",
          "Không thể lưu cấu hình vào bộ nhớ trình duyệt."
        )
      );
    }
  };

  const handleResetSettings = () => {
    setSystemTimeout(DEFAULT_PREFS.systemTimeout);
    setRefreshMs(DEFAULT_PREFS.refreshMs);
    setSensorThresholds(DEFAULT_PREFS.sensorThresholds);
    setEmailEnabled(DEFAULT_PREFS.emailEnabled);
    setSeverityFilters(DEFAULT_PREFS.severityFilters);
    try {
      window.localStorage.removeItem(PREFS_STORAGE_KEY);
    } catch {}
    setSavedNotice(tr("Restored default preferences.", "Đã khôi phục cài đặt mặc định."));
    setTimeout(() => setSavedNotice(""), 3000);
  };

  const hw = serverMetrics?.hardware || initialHwInfo?.hardware || {};
  const currentMetrics = serverMetrics || initialHwInfo?.metrics || null;

  const chartData = useMemo(() => {
    if (!serverMetricsSeries || serverMetricsSeries.length === 0) {
      const now = Date.now();
      return [
        { name: "CPU Load (%)", data: [{ x: now, y: currentMetrics ? Number(currentMetrics.cpuLoadPercent || 0) : 0 }] },
        { name: "RAM Used (%)", data: [{ x: now, y: currentMetrics ? Number(currentMetrics.ramUsedPercent || 0) : 0 }] },
      ];
    }
    return [
      {
        name: "CPU Load (%)",
        data: serverMetricsSeries.map((s) => ({ x: s.t, y: Number((s.cpu || 0).toFixed(1)) })),
      },
      {
        name: "RAM Used (%)",
        data: serverMetricsSeries.map((s) => ({ x: s.t, y: Number((s.ram || 0).toFixed(1)) })),
      },
    ];
  }, [serverMetricsSeries, currentMetrics]);

  const chartOptions = useMemo(
    () => ({
      chart: {
        toolbar: { show: false },
        animations: { enabled: false },
        background: "transparent",
        fontFamily: TOKENS.fontSans,
        foreColor: TOKENS.textSecondary,
        dropShadow: { enabled: false },
      },
      theme: { mode: "dark" },
      tooltip: {
        theme: "dark",
        x: { format: "HH:mm:ss" },
        y: { formatter: (val) => `${val}%` },
      },
      dataLabels: { enabled: false },
      stroke: { curve: "straight", width: 2 },
      xaxis: {
        type: "datetime",
        labels: {
          style: { colors: TOKENS.textMuted, fontSize: "11px", fontFamily: TOKENS.fontMono },
          formatter: (val) =>
            val ? new Date(val).toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "",
        },
        axisBorder: { color: TOKENS.borderDefault },
        axisTicks: { color: TOKENS.borderDefault },
      },
      yaxis: {
        min: 0,
        max: 100,
        tickAmount: 4,
        labels: {
          style: { colors: TOKENS.textMuted, fontSize: "11px", fontFamily: TOKENS.fontMono },
          formatter: (val) => `${Math.round(val)}%`,
        },
      },
      legend: {
        show: true,
        position: "top",
        horizontalAlign: "right",
        labels: { colors: TOKENS.textSecondary },
        fontSize: "12px",
      },
      grid: { strokeDashArray: 3, borderColor: TOKENS.borderSubtle },
      fill: { type: "solid", opacity: 0.1 },
      colors: [TOKENS.accent, TOKENS.success],
    }),
    []
  );

  const cpuPercent = currentMetrics ? Math.round(currentMetrics.cpuLoadPercent || 0) : 0;
  const ramPercent = currentMetrics ? Math.round(currentMetrics.ramUsedPercent || 0) : 0;
  const ramUsedGb = currentMetrics ? ((currentMetrics.ramUsedMb || 0) / 1024).toFixed(1) : "0.0";
  const ramTotalGb = currentMetrics ? ((currentMetrics.ramTotalMb || 0) / 1024).toFixed(1) : "0.0";

  return (
    <DashboardLayout>
      <DashboardNavbar />

      <Grid container spacing={2.5} mb={2.5} alignItems="stretch">
        {/* LEFT: Console Preferences & Thresholds */}
        <Grid item xs={12} lg={5}>
          <Box sx={{ ...panelSx, height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 2.5 }}>
            <Box>
              <Typography component="h2" sx={sectionTitleSx}>
                {tr("Console Preferences & Thresholds", "Tùy chọn Giao diện & Ngưỡng cảnh báo")}
              </Typography>
              <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.25, mb: 2 }}>
                {tr(
                  "Stored locally in this browser for language, alert filtering, and UI refresh preferences.",
                  "Lưu cục bộ trên trình duyệt cho ngôn ngữ hiển thị, lọc cảnh báo và chu kỳ làm mới UI."
                )}
              </Typography>

              {/* Language Switcher */}
              <Box
                sx={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 1.25,
                  p: "12px 14px",
                  mb: 2,
                  borderRadius: "8px",
                  backgroundColor: TOKENS.bgWell,
                  border: `1px solid ${TOKENS.borderSubtle}`,
                }}
              >
                <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                  <IoLanguageOutline size={17} color={TOKENS.accent} />
                  <Box>
                    <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textPrimary }}>
                      {tr("Interface Language", "Ngôn ngữ giao diện")}
                    </Typography>
                    <Typography sx={{ fontSize: "0.72rem", color: TOKENS.textMuted }}>
                      {tr(
                        "Applies immediately · Technical terms preserved",
                        "Áp dụng tức thì · Giữ nguyên thuật ngữ chuyên ngành"
                      )}
                    </Typography>
                  </Box>
                </Box>

                <Box
                  role="group"
                  aria-label={tr("Interface Language", "Ngôn ngữ giao diện")}
                  sx={{
                    display: "inline-flex",
                    p: "2px",
                    borderRadius: "8px",
                    backgroundColor: TOKENS.bgSurface,
                    border: `1px solid ${TOKENS.borderDefault}`,
                  }}
                >
                  {[
                    { code: "en", label: "English" },
                    { code: "vi", label: "Tiếng Việt" },
                  ].map((opt) => {
                    const active = lang === opt.code;
                    return (
                      <Button
                        key={opt.code}
                        size="small"
                        onClick={() => setLang(opt.code)}
                        sx={{
                          minWidth: 84,
                          px: 1.5,
                          py: 0.45,
                          minHeight: "28px",
                          fontSize: "0.75rem",
                          fontWeight: 600,
                          textTransform: "none",
                          borderRadius: "6px",
                          backgroundColor: active ? TOKENS.accentTint : "transparent",
                          color: active ? TOKENS.accent : TOKENS.textSecondary,
                          border: `1px solid ${active ? TOKENS.accentBorder : "transparent"}`,
                          "&:hover": {
                            color: TOKENS.textPrimary,
                            backgroundColor: active ? TOKENS.accentTint : "rgba(255,255,255,0.04)",
                          },
                        }}
                      >
                        {opt.label}
                      </Button>
                    );
                  })}
                </Box>
              </Box>

              <Grid container spacing={1.5}>
                <Grid item xs={12} sm={6}>
                  <TextField
                    fullWidth
                    size="small"
                    type="number"
                    label={tr("Node Stale Timeout (s)", "Timeout mất tín hiệu Node (s)")}
                    value={systemTimeout}
                    onChange={(e) => setSystemTimeout(Number(e.target.value))}
                    sx={filterInputSx}
                  />
                </Grid>
                <Grid item xs={12} sm={6}>
                  <TextField
                    fullWidth
                    size="small"
                    type="number"
                    label={tr("UI Refresh Interval (ms)", "Chu kỳ làm mới UI (ms)")}
                    value={refreshMs}
                    onChange={(e) => setRefreshMs(Number(e.target.value))}
                    sx={filterInputSx}
                  />
                </Grid>

                <Grid item xs={12} mt={1}>
                  <Typography sx={{ ...labelCapsSx, mb: 1.25 }}>
                    {tr("Sensor Alert Thresholds", "Ngưỡng cảnh báo cảm biến")}
                  </Typography>
                  <TextField
                    select
                    fullWidth
                    size="small"
                    label={tr("Sensor Model", "Loại cảm biến")}
                    value={selectedSensor}
                    onChange={(e) => setSelectedSensor(Number(e.target.value))}
                    SelectProps={{ MenuProps: selectMenuProps }}
                    sx={filterInputSx}
                  >
                    <MenuItem value={0}>
                      {tr("SENSOR_BME280 (Temp / Humidity / Pressure)", "SENSOR_BME280 (Nhiệt độ / Độ ẩm / Áp suất)")}
                    </MenuItem>
                    <MenuItem value={1}>SENSOR_MHZ14A (CO2 ppm)</MenuItem>
                    <MenuItem value={2}>SENSOR_PMS7003 (PM1 / PM2.5 / PM10)</MenuItem>
                    <MenuItem value={3}>
                      {tr("SENSOR_DHT22 (Temp / Humidity)", "SENSOR_DHT22 (Nhiệt độ / Độ ẩm)")}
                    </MenuItem>
                    <MenuItem value={4}>
                      {tr("SENSOR_AHT10 (Temp / Humidity)", "SENSOR_AHT10 (Nhiệt độ / Độ ẩm)")}
                    </MenuItem>
                  </TextField>
                </Grid>

                {SENSOR_METRICS[selectedSensor].map((metric) => (
                  <Grid item xs={12} sm={SENSOR_METRICS[selectedSensor].length > 1 ? 6 : 12} key={metric.key}>
                    <TextField
                      fullWidth
                      size="small"
                      type="number"
                      label={tr(metric.en, metric.vi)}
                      value={sensorThresholds[selectedSensor]?.[metric.key] ?? ""}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setSensorThresholds((prev) => ({
                          ...prev,
                          [selectedSensor]: { ...prev[selectedSensor], [metric.key]: val },
                        }));
                      }}
                      sx={filterInputSx}
                    />
                  </Grid>
                ))}
              </Grid>
            </Box>

            <Box sx={{ pt: 2, borderTop: `1px solid ${TOKENS.borderSubtle}` }}>
              {savedNotice && (
                <Typography sx={{ fontSize: "0.75rem", color: TOKENS.success, mb: 1.5, fontWeight: 500 }}>
                  {savedNotice}
                </Typography>
              )}
              <Box sx={{ display: "flex", gap: 1.25, flexWrap: "wrap" }}>
                <Button variant="contained" onClick={handleSaveSettings} startIcon={<IoSaveOutline size={15} />} sx={primaryBtnSx}>
                  {tr("Save Local Preferences", "Lưu cài đặt")}
                </Button>
                <Button onClick={handleResetSettings} startIcon={<IoRefreshOutline size={15} />} sx={secondaryBtnSx}>
                  {tr("Reset Defaults", "Khôi phục mặc định")}
                </Button>
              </Box>
            </Box>
          </Box>
        </Grid>

        {/* RIGHT: Host Server Metrics */}
        <Grid item xs={12} lg={7}>
          <Box sx={{ ...panelSx, height: "100%", display: "flex", flexDirection: "column", gap: 2 }}>
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 1 }}>
              <Box>
                <Typography component="h2" sx={sectionTitleSx}>
                  {tr("Host Server Telemetry", "Thông số Host Server")}
                </Typography>
                <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.25, ...monoSx }}>
                  {hw.hostname || "MSMS-SERVER"} · {hw.osPlatform || "Windows"} ({hw.osArch || "x64"}) · Port {hw.port || 9090}
                </Typography>
              </Box>
              <Box component="span" sx={statusBadgeSx("success")}>
                Online
              </Box>
            </Box>

            <Grid container spacing={1.5}>
              <Grid item xs={6} sm={3}>
                <Box sx={wellSx}>
                  <Typography sx={labelCapsSx}>CPU Load</Typography>
                  <Typography sx={{ fontSize: "1.25rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.5, ...monoSx }}>
                    {cpuPercent}%
                  </Typography>
                  <LinearProgress
                    variant="determinate"
                    value={cpuPercent}
                    sx={{
                      mt: 0.75,
                      height: 5,
                      borderRadius: 2,
                      backgroundColor: TOKENS.borderSubtle,
                      "& .MuiLinearProgress-bar": {
                        backgroundColor: cpuPercent > 80 ? TOKENS.error : cpuPercent > 60 ? TOKENS.warning : TOKENS.accent,
                      },
                    }}
                  />
                  <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.5 }}>
                    {hw.cpuCores || "—"} cores
                  </Typography>
                </Box>
              </Grid>

              <Grid item xs={6} sm={3}>
                <Box sx={wellSx}>
                  <Typography sx={labelCapsSx}>RAM Used</Typography>
                  <Typography sx={{ fontSize: "1.25rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.5, ...monoSx }}>
                    {ramPercent}%
                  </Typography>
                  <LinearProgress
                    variant="determinate"
                    value={ramPercent}
                    sx={{
                      mt: 0.75,
                      height: 5,
                      borderRadius: 2,
                      backgroundColor: TOKENS.borderSubtle,
                      "& .MuiLinearProgress-bar": { backgroundColor: TOKENS.success },
                    }}
                  />
                  <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.5, ...monoSx }}>
                    {ramUsedGb}/{ramTotalGb} GB
                  </Typography>
                </Box>
              </Grid>

              <Grid item xs={6} sm={3}>
                <Box sx={wellSx}>
                  <Typography sx={labelCapsSx}>Host Uptime</Typography>
                  <Typography sx={{ fontSize: "0.9375rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.75, ...monoSx }} noWrap>
                    {formatUptime(currentMetrics?.uptimeS)}
                  </Typography>
                  <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.75, ...monoSx }} noWrap>
                    Node: {formatUptime(currentMetrics?.nodeUptimeS)}
                  </Typography>
                </Box>
              </Grid>

              <Grid item xs={6} sm={3}>
                <Box sx={wellSx}>
                  <Typography sx={labelCapsSx}>Runtime</Typography>
                  <Typography sx={{ fontSize: "0.9375rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.75, ...monoSx }}>
                    Node {hw.nodeVersion || "v20+"}
                  </Typography>
                  <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.75, ...tabularSx }}>
                    {currentMetrics?.connectedClients ?? 1} WS client(s)
                  </Typography>
                </Box>
              </Grid>
            </Grid>

            <Box sx={{ ...wellSx, display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
              <Typography sx={{ fontSize: "0.8125rem", fontWeight: 500, color: TOKENS.textPrimary }}>
                {hw.cpuBrand || "Host CPU"} {hw.cpuSpeed ? `@ ${hw.cpuSpeed}` : ""}
              </Typography>
              <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>
                OS: {hw.osDistro || hw.osPlatform || "Windows"} {hw.osRelease || ""}
              </Typography>
            </Box>

            <Box sx={{ flex: 1, minHeight: 210 }}>
              <Typography sx={{ ...labelCapsSx, mb: 0.5 }}>
                {tr("CPU & RAM Utilization", "Biểu đồ tải CPU & RAM")}
              </Typography>
              <Box sx={{ height: 195 }}>
                <ReactApexChart options={chartOptions} series={chartData} type="area" height="100%" />
              </Box>
            </Box>
          </Box>
        </Grid>
      </Grid>

      {/* Row 2: Alert Preferences & Gateway Portal */}
      <Grid container spacing={2.5}>
        <Grid item xs={12} lg={6}>
          <Box sx={panelSx}>
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 1 }}>
              <Typography component="h2" sx={sectionTitleSx}>
                {tr("Alert Notification Filters", "Bộ lọc thông báo cảnh báo")}
              </Typography>
              <Switch
                checked={emailEnabled}
                onChange={(e) => setEmailEnabled(e.target.checked)}
                inputProps={{ "aria-label": tr("Enable alert notifications", "Bật thông báo cảnh báo") }}
              />
            </Box>
            <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, mb: 1.5 }}>
              {tr(
                "Select which severity levels surface in the console notification preferences.",
                "Chọn các mức độ nghiêm trọng sẽ hiển thị trong thông báo của hệ thống."
              )}
            </Typography>
            <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap" }}>
              {[
                { key: "info", label: tr("Info", "Thông tin (Info)") },
                { key: "warning", label: tr("Warning", "Cảnh báo (Warning)") },
                { key: "critical", label: tr("Critical", "Nghiêm trọng (Critical)") },
              ].map((sev) => (
                <FormControlLabel
                  key={sev.key}
                  control={
                    <Checkbox
                      size="small"
                      checked={Boolean(severityFilters[sev.key])}
                      onChange={(e) =>
                        setSeverityFilters((prev) => ({ ...prev, [sev.key]: e.target.checked }))
                      }
                      sx={{ color: TOKENS.textMuted, "&.Mui-checked": { color: TOKENS.accent } }}
                    />
                  }
                  label={<Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textPrimary }}>{sev.label}</Typography>}
                />
              ))}
            </Box>
          </Box>
        </Grid>

        <Grid item xs={12} lg={6}>
          <Box sx={{ ...panelSx, height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 2 }}>
            <Box>
              <Typography component="h2" sx={sectionTitleSx}>
                {tr("Gateway Web Portal & Host Administration", "Cổng Web Gateway & Quản trị Host")}
              </Typography>
              <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, mt: 0.5 }}>
                {tr(
                  "Access the local ESP32 Gateway HTTP portal directly on the LAN. Server daemon restarts and SQLite file backups are managed via the host CLI.",
                  "Truy cập trực tiếp cổng HTTP nội bộ của ESP32 Gateway trong mạng LAN. Việc khởi động lại Server và sao lưu SQLite được quản lý qua CLI trên máy chủ."
                )}
              </Typography>
            </Box>
            <Box>
              <Button
                component="a"
                href="http://meshgateway.local"
                target="_blank"
                rel="noreferrer"
                endIcon={<IoOpenOutline size={14} />}
                sx={secondaryBtnSx}
              >
                {tr("Open http://meshgateway.local", "Mở http://meshgateway.local")}
              </Button>
            </Box>
          </Box>
        </Grid>
      </Grid>
    </DashboardLayout>
  );
}

export default SystemSettings;
