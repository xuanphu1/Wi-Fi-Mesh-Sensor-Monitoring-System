import React, { useMemo, useState } from "react";
import Grid from "@mui/material/Grid";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Dialog from "@mui/material/Dialog";
import DialogTitle from "@mui/material/DialogTitle";
import DialogContent from "@mui/material/DialogContent";
import DialogActions from "@mui/material/DialogActions";
import TextField from "@mui/material/TextField";
import FormControl from "@mui/material/FormControl";
import Select from "@mui/material/Select";
import MenuItem from "@mui/material/MenuItem";
import LinearProgress from "@mui/material/LinearProgress";
import {
  IoTimeOutline,
  IoCreateOutline,
  IoTrashOutline,
  IoCloseOutline,
} from "react-icons/io5";

import DashboardLayout from "examples/LayoutContainers/DashboardLayout";
import DashboardNavbar from "examples/Navbars/DashboardNavbar";
import SdCardManagerPanel from "components/SdCardManagerPanel";
import { useMeshRealtime } from "context/meshRealtime";
import { useLanguage } from "context/language";
import { resolveMrrErrorCode } from "utils/mrsErrorCodes";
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
  dialogPaperSx,
  primaryBtnSx,
  secondaryBtnSx,
  dangerBtnSx,
} from "assets/theme/surfaceStyles";

function fmtInt(value, suffix = "") {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${Math.round(value)}${suffix}`;
}

function fmtNumber(value, digits = 1, suffix = "") {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${value.toFixed(digits)}${suffix}`;
}

function fmtUptime(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return "—";
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m ${sec}s`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

function FlatGauge({ title, value, color = TOKENS.accent, detail }) {
  const valid = typeof value === "number" && Number.isFinite(value);
  const clamped = valid ? Math.max(0, Math.min(100, value)) : 0;
  const r = 46;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - clamped / 100);

  return (
    <Box sx={{ ...panelSx, height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "space-between" }}>
      <Box sx={{ width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center", mb: 1.5 }}>
        <Typography sx={labelCapsSx}>{title}</Typography>
        <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, ...monoSx }}>
          {valid ? `${Math.round(clamped)}%` : "—"}
        </Typography>
      </Box>

      <Box sx={{ position: "relative", width: 120, height: 120, display: "grid", placeItems: "center", my: 0.5 }}>
        <svg width="120" height="120" viewBox="0 0 120 120" role="img" aria-label={`${title} ${valid ? Math.round(clamped) : 0}%`}>
          <circle cx="60" cy="60" r={r} fill="none" stroke={TOKENS.borderSubtle} strokeWidth="9" />
          <circle
            cx="60"
            cy="60"
            r={r}
            fill="none"
            stroke={color}
            strokeWidth="9"
            strokeLinecap="round"
            strokeDasharray={circ}
            strokeDashoffset={offset}
            transform="rotate(-90 60 60)"
          />
        </svg>
        <Typography
          sx={{
            position: "absolute",
            fontSize: "1.375rem",
            fontWeight: 600,
            color: TOKENS.textPrimary,
            ...monoSx,
          }}
        >
          {valid ? `${Math.round(clamped)}%` : "—"}
        </Typography>
      </Box>

      <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 1 }}>
        {detail || "Real-time utilization"}
      </Typography>
    </Box>
  );
}

function buildPolyline(series, key, minY, maxY, width, height, pad) {
  const values = series
    .map((p, idx) => ({ idx, value: p[key] }))
    .filter((p) => typeof p.value === "number" && Number.isFinite(p.value));
  if (values.length === 0) return "";
  const spanX = Math.max(1, series.length - 1);
  const spanY = Math.max(1, maxY - minY);
  return values
    .map(({ idx, value }) => {
      const x = pad.l + (idx / spanX) * (width - pad.l - pad.r);
      const y = pad.t + (1 - (value - minY) / spanY) * (height - pad.t - pad.b);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

function LineChartPanel({ title, subtitle, series, lines, minY, maxY, yLabels, height = 210, xStartLabel, xEndLabel }) {
  const width = 760;
  const pad = { l: 46, r: 16, t: 16, b: 28 };
  const rows = yLabels && yLabels.length ? yLabels : [maxY, (maxY + minY) / 2, minY];

  return (
    <Box sx={{ ...panelSx, height: "100%", display: "flex", flexDirection: "column" }}>
      <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 1, mb: 1.5 }}>
        <Box>
          <Typography component="h3" sx={sectionTitleSx}>{title}</Typography>
          {subtitle && (
            <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.25 }}>{subtitle}</Typography>
          )}
        </Box>
        {lines.length > 0 && (
          <Box sx={{ display: "flex", gap: 2 }}>
            {lines.map((line) => (
              <Box key={line.key} sx={{ display: "inline-flex", alignItems: "center", gap: 0.75 }}>
                <Box sx={{ width: 8, height: 8, borderRadius: "2px", backgroundColor: line.color }} />
                <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>{line.label}</Typography>
              </Box>
            ))}
          </Box>
        )}
      </Box>

      <Box sx={{ width: "100%", flex: 1 }}>
        <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} role="img" aria-label={title} style={{ display: "block" }}>
          {rows.map((v) => {
            const num = typeof v === "number" ? v : parseFloat(String(v));
            const y = pad.t + (1 - (num - minY) / Math.max(1, maxY - minY)) * (height - pad.t - pad.b);
            return (
              <g key={String(v)}>
                <line x1={pad.l} y1={y} x2={width - pad.r} y2={y} stroke={TOKENS.borderSubtle} strokeWidth="1" />
                <text x={pad.l - 8} y={y + 4} fill={TOKENS.textMuted} fontSize="11" textAnchor="end" fontFamily={TOKENS.fontMono}>
                  {v}
                </text>
              </g>
            );
          })}
          {lines.map((line) => (
            <polyline
              key={line.key}
              fill="none"
              points={buildPolyline(series, line.key, minY, maxY, width, height, pad)}
              stroke={line.color}
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}
          <text x={pad.l} y={height - 6} fill={TOKENS.textMuted} fontSize="11" fontFamily={TOKENS.fontMono}>
            {xStartLabel}
          </text>
          <text x={width - pad.r} y={height - 6} fill={TOKENS.textMuted} fontSize="11" textAnchor="end" fontFamily={TOKENS.fontMono}>
            {xEndLabel}
          </text>
        </svg>
      </Box>
    </Box>
  );
}

function GatewayEventLogs({ logs }) {
  const { tr } = useLanguage();
  const [levelFilter, setLevelFilter] = useState("all");

  const filtered = useMemo(() => {
    if (levelFilter === "all") return logs;
    return logs.filter((l) => String(l.level || "").toLowerCase() === levelFilter);
  }, [logs, levelFilter]);

  return (
    <Box sx={panelSx}>
      <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 1.5, mb: 1.5 }}>
        <Typography component="h3" sx={sectionTitleSx}>
          {tr("Gateway Event Logs", "Nhật ký sự kiện Gateway")}
        </Typography>
        <FormControl size="small" sx={{ minWidth: 140, ...filterInputSx }}>
          <Select
            value={levelFilter}
            onChange={(e) => setLevelFilter(e.target.value)}
            inputProps={{ "aria-label": tr("Filter gateway log level", "Lọc mức độ log Gateway") }}
            MenuProps={selectMenuProps}
          >
            <MenuItem value="all">{tr("All Levels", "Tất cả mức độ")}</MenuItem>
            <MenuItem value="info">Info</MenuItem>
            <MenuItem value="warn">Warning</MenuItem>
            <MenuItem value="error">Error</MenuItem>
          </Select>
        </FormControl>
      </Box>

      <Box sx={{ overflowX: "auto", border: `1px solid ${TOKENS.borderSubtle}`, borderRadius: "8px" }}>
        <Box
          component="table"
          sx={{
            width: "100%",
            borderCollapse: "collapse",
            "& th": {
              color: TOKENS.textMuted,
              fontSize: "0.6875rem",
              fontWeight: 600,
              textTransform: "uppercase",
              letterSpacing: "0.06em",
              textAlign: "left",
              padding: "10px 14px",
              backgroundColor: TOKENS.bgShell,
              borderBottom: `1px solid ${TOKENS.borderDefault}`,
            },
            "& td": {
              color: TOKENS.textPrimary,
              fontSize: "0.8125rem",
              padding: "10px 14px",
              borderBottom: `1px solid ${TOKENS.borderSubtle}`,
            },
            "& tbody tr:last-of-type td": { borderBottom: "none" },
            "& tbody tr:hover": { backgroundColor: TOKENS.bgHover },
          }}
        >
          <thead>
            <tr>
              <th style={{ width: "120px" }}>{tr("Time", "Thời gian")}</th>
              <th style={{ width: "100px" }}>{tr("Level", "Mức")}</th>
              <th>{tr("Message", "Nội dung")}</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={3} style={{ color: TOKENS.textSecondary, textAlign: "center", padding: "24px" }}>
                  No gateway events recorded.
                </td>
              </tr>
            ) : (
              filtered.slice(0, 10).map((log) => (
                <tr key={log.id}>
                  <td style={{ fontFamily: TOKENS.fontMono, color: TOKENS.textSecondary }}>
                    {new Date(log.timeIso).toLocaleTimeString([], { hour12: false })}
                  </td>
                  <td>
                    <Box component="span" sx={statusBadgeSx(String(log.level).toLowerCase() === "error" ? "error" : String(log.level).toLowerCase() === "warn" ? "warning" : "info")}>
                      {log.level}
                    </Box>
                  </td>
                  <td style={{ color: TOKENS.textSecondary, fontFamily: TOKENS.fontMono, fontSize: "0.75rem" }}>
                    {log.message}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </Box>
      </Box>

      <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 1.25, ...tabularSx }}>
        Showing {Math.min(10, filtered.length)} of {filtered.length} event(s)
      </Typography>
    </Box>
  );
}

function Gateway() {
  const { tr } = useLanguage();
  const {
    gatewayStatus,
    gatewaySeries,
    gatewayLogs,
    rootStatus,
    rootStatusByGw = {},
    wsOpen,
    sendTimeSync,
    gateways = [],
    filteredGateways = [],
    selectedGatewayId = "all",
    setSelectedGatewayId,
    updateGatewayMeta,
    deleteGateway,
    filteredNodes = [],
  } = useMeshRealtime() || {};

  const [syncFeedback, setSyncFeedback] = useState(null);
  const [editGw, setEditGw] = useState(null);
  const [editName, setEditName] = useState("");
  const [editLocation, setEditLocation] = useState("");
  const [editLatitude, setEditLatitude] = useState("");
  const [editLongitude, setEditLongitude] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [confirmDeleteGw, setConfirmDeleteGw] = useState(null);
  const [isDeletingGw, setIsDeletingGw] = useState(false);

  const selectedGateway = gateways.find((gw) => gw.gw_id === selectedGatewayId) || null;
  const hasSelectedGateway = Boolean(selectedGatewayId && selectedGatewayId !== "all");
  const selectedRoot = hasSelectedGateway ? rootStatusByGw[selectedGatewayId] || null : rootStatus;
  const rootRuntimeErrors = useMemo(() => {
    const codes = Array.isArray(selectedRoot?.runtimeErrors) ? selectedRoot.runtimeErrors : [];
    return codes.map((c) => resolveMrrErrorCode(c));
  }, [selectedRoot]);

  const g = gatewayStatus;
  const series = gatewaySeries || [];

  const handleSyncTime = () => {
    const ok = sendTimeSync && sendTimeSync();
    setSyncFeedback(
      ok
        ? { tone: "success", text: tr("RTC sync command sent to gateway.", "Đã gửi lệnh đồng bộ RTC xuống Gateway.") }
        : { tone: "warning", text: tr("WebSocket disconnected.", "Mất kết nối WebSocket.") }
    );
    setTimeout(() => setSyncFeedback(null), 3500);
  };

  const handleOpenEdit = (gw) => {
    setEditGw(gw);
    setEditName(gw.name || gw.gw_id);
    setEditLocation(gw.location || "");
    setEditLatitude(gw.latitude != null ? String(gw.latitude) : "");
    setEditLongitude(gw.longitude != null ? String(gw.longitude) : "");
    setEditNotes(gw.notes || "");
  };

  const handleSaveEdit = async () => {
    if (!editGw || !updateGatewayMeta) return;
    setIsSaving(true);
    await updateGatewayMeta(editGw.gw_id, {
      name: editName,
      location: editLocation,
      latitude: editLatitude !== "" ? Number(editLatitude) : null,
      longitude: editLongitude !== "" ? Number(editLongitude) : null,
      notes: editNotes,
    });
    setIsSaving(false);
    setEditGw(null);
  };

  const visibleGateways =
    selectedGatewayId && selectedGatewayId !== "all" ? filteredGateways : gateways;
  const totalGateways = visibleGateways.length;
  const onlineGateways = visibleGateways.filter((gw) => gw.status === "online").length;
  const uniqueMeshes = new Set(visibleGateways.map((gw) => gw.mesh_id || "mesh-default")).size;
  const totalNodes = filteredNodes.length;

  return (
    <DashboardLayout>
      <DashboardNavbar />

      {/* Header Action Bar */}
      <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 1.5, mb: 2.5 }}>
        <Typography sx={{ fontSize: "0.875rem", color: TOKENS.textSecondary }}>
          {tr(
            "Manage regional ESP32 gateway stations, inspect live CPU/RAM/RSSI telemetry, and synchronize RTC clocks.",
            "Quản lý các trạm ESP32 Gateway, theo dõi thông số CPU/RAM/RSSI trực tiếp và đồng bộ đồng hồ RTC."
          )}
        </Typography>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
          {syncFeedback && (
            <Box component="span" sx={statusBadgeSx(syncFeedback.tone)}>
              {syncFeedback.text}
            </Box>
          )}
          <Button
            variant="contained"
            onClick={handleSyncTime}
            disabled={!wsOpen}
            startIcon={<IoTimeOutline size={16} />}
            sx={primaryBtnSx}
          >
            {tr("Sync RTC Time", "Đồng bộ thời gian RTC")}
          </Button>
        </Box>
      </Box>

      {/* Summary Strip */}
      <Grid container spacing={2} mb={2.5}>
        {[
          { label: tr("Total Gateways", "Tổng số Gateway"), value: totalGateways, color: TOKENS.textPrimary },
          { label: tr("Gateways Online", "Gateway Online"), value: `${onlineGateways} / ${totalGateways}`, color: onlineGateways > 0 ? TOKENS.success : TOKENS.textPrimary },
          { label: tr("Active Meshes", "Mạng Mesh hoạt động"), value: uniqueMeshes, color: TOKENS.textPrimary },
          { label: tr("Total Mesh Nodes", "Tổng số Mesh Node"), value: totalNodes, color: TOKENS.textPrimary },
        ].map((item) => (
          <Grid item xs={6} md={3} key={item.label}>
            <Box sx={panelSx}>
              <Typography sx={labelCapsSx}>{item.label}</Typography>
              <Typography sx={{ fontSize: "1.5rem", fontWeight: 600, color: item.color, mt: 0.75, ...tabularSx }}>
                {item.value}
              </Typography>
            </Box>
          </Grid>
        ))}
      </Grid>

      {/* Gateway Station Cards */}
      <Typography component="h2" sx={{ ...sectionTitleSx, mb: 1.5 }}>
        {tr("Registered Gateway Stations", "Danh sách trạm Gateway đã đăng ký")}
      </Typography>

      {visibleGateways.length === 0 ? (
        <Box sx={{ ...panelSx, py: 4, textAlign: "center", mb: 3 }}>
          <Typography sx={{ fontSize: "0.875rem", color: TOKENS.textSecondary }}>
            No gateways have reported yet. Connect an ESP32 Gateway to the WebSocket server to register automatically.
          </Typography>
        </Box>
      ) : (
        <Grid container spacing={2} mb={3}>
          {visibleGateways.map((gw) => {
            const isSelected = selectedGatewayId === gw.gw_id;
            const isOnline = gw.status === "online";
            const gwNodes = filteredNodes.filter((n) => (n.gw_id || "gw-default") === gw.gw_id);
            const displayId = gw.mac || gw.root_mac || (gw.gw_id === "gw-default" && gatewayStatus?.mac ? gatewayStatus.mac : gw.gw_id || "—");

            return (
              <Grid item xs={12} md={6} lg={4} key={gw.gw_id}>
                <Box
                  sx={{
                    ...panelSx,
                    height: "100%",
                    display: "flex",
                    flexDirection: "column",
                    borderColor: isSelected ? TOKENS.accent : TOKENS.borderDefault,
                    transition: "border-color 150ms ease",
                  }}
                >
                  <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 1, mb: 1.5 }}>
                    <Box sx={{ minWidth: 0 }}>
                      <Typography sx={{ fontSize: "0.9375rem", fontWeight: 600, color: TOKENS.textPrimary }} noWrap>
                        {gw.name || gw.gw_id}
                      </Typography>
                      <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.25, ...monoSx }} noWrap>
                        {displayId}
                      </Typography>
                    </Box>
                    <Box component="span" sx={statusBadgeSx(isOnline ? "success" : "error")}>
                      {isOnline ? "Online" : "Offline"}
                    </Box>
                  </Box>

                  <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75, mb: 2, fontSize: "0.8125rem" }}>
                    <Box sx={{ display: "flex", justifyContent: "space-between", gap: 1 }}>
                      <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary }}>Location</Typography>
                      <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textPrimary, fontWeight: 500, textAlign: "right" }}>
                        {gw.location || "Unassigned"}
                        {gw.latitude != null && gw.longitude != null && (
                          <span style={{ color: TOKENS.textMuted, marginLeft: 6, fontFamily: TOKENS.fontMono, fontSize: "0.75rem" }}>
                            ({Number(gw.latitude).toFixed(3)}, {Number(gw.longitude).toFixed(3)})
                          </span>
                        )}
                      </Typography>
                    </Box>
                    <Box sx={{ display: "flex", justifyContent: "space-between", gap: 1 }}>
                      <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary }}>Mesh Network</Typography>
                      <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textPrimary, ...monoSx }}>
                        {gw.mesh_id || "mesh-default"}
                      </Typography>
                    </Box>
                    <Box sx={{ display: "flex", justifyContent: "space-between", gap: 1 }}>
                      <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary }}>Connected Nodes</Typography>
                      <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textPrimary, fontWeight: 600, ...monoSx }}>
                        {gwNodes.length || gw.node_count || 0}
                      </Typography>
                    </Box>
                  </Box>

                  <Box sx={{ display: "flex", gap: 1, mt: "auto" }}>
                    <Button
                      fullWidth
                      size="small"
                      onClick={() => setSelectedGatewayId && setSelectedGatewayId(isSelected ? "all" : gw.gw_id)}
                      sx={isSelected ? primaryBtnSx : secondaryBtnSx}
                    >
                      {isSelected ? tr("Selected", "Đang chọn") : tr("Inspect Telemetry", "Xem thông số")}
                    </Button>
                    <IconButton
                      size="small"
                      aria-label={`Edit gateway ${gw.name || gw.gw_id}`}
                      onClick={() => handleOpenEdit(gw)}
                      sx={{
                        width: 36,
                        height: 36,
                        borderRadius: "8px",
                        border: `1px solid ${TOKENS.borderStrong}`,
                        color: TOKENS.textSecondary,
                        "&:hover": { color: TOKENS.textPrimary, backgroundColor: TOKENS.bgElevated },
                      }}
                    >
                      <IoCreateOutline size={16} />
                    </IconButton>
                    <IconButton
                      size="small"
                      aria-label={`Delete gateway ${gw.name || gw.gw_id}`}
                      onClick={() => setConfirmDeleteGw(gw)}
                      sx={{
                        width: 36,
                        height: 36,
                        borderRadius: "8px",
                        border: `1px solid ${TOKENS.errorBorder}`,
                        color: TOKENS.error,
                        "&:hover": { backgroundColor: TOKENS.errorTint },
                      }}
                    >
                      <IoTrashOutline size={16} />
                    </IconButton>
                  </Box>
                </Box>
              </Grid>
            );
          })}
        </Grid>
      )}

      {/* Selected Gateway Telemetry Section */}
      {!hasSelectedGateway ? (
        <Box sx={{ ...panelSx, py: 4, textAlign: "center", borderStyle: "dashed" }}>
          <Typography sx={{ fontSize: "0.9375rem", fontWeight: 600, color: TOKENS.textPrimary }}>
            {tr("No Gateway Selected for Live Telemetry", "Chưa chọn Gateway để xem thông số trực tiếp")}
          </Typography>
          <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, mt: 0.75 }}>
            {tr(
              'Click "Inspect Telemetry" on any gateway station above (or choose one in the topbar selector) to view CPU, RAM, RSSI trends, and event logs.',
              'Nhấn "Xem thông số" ở một trạm Gateway phía trên (hoặc chọn trên thanh tiêu đề) để xem CPU, RAM, RSSI và nhật ký sự kiện.'
            )}
          </Typography>
        </Box>
      ) : (
        <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 1 }}>
            <Box>
              <Typography component="h2" sx={sectionTitleSx}>
                Hardware Telemetry — {selectedGateway?.name || selectedGatewayId}
              </Typography>
              <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.25, ...monoSx }}>
                ID: {selectedGateway?.mac || selectedGateway?.root_mac || selectedGatewayId}
              </Typography>
            </Box>
            <Button
              size="small"
              onClick={() => setSelectedGatewayId && setSelectedGatewayId("all")}
              startIcon={<IoCloseOutline size={15} />}
              sx={secondaryBtnSx}
            >
              Close Telemetry
            </Button>
          </Box>

          {/* Mesh Root Coordinator Telemetry */}
          <Box sx={panelSx}>
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 1, mb: 2 }}>
              <Box>
                <Typography component="h3" sx={sectionTitleSx}>
                  Mesh Root Coordinator
                </Typography>
                <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.25, ...monoSx }}>
                  {selectedRoot?.mac
                    ? `MAC: ${selectedRoot.mac} · FW v${selectedRoot.firmwareVersion || "0.0.0"} · Ch ${selectedRoot.wifiChannel ?? "—"}`
                    : "Waiting for root_status telemetry from Root ESP32"}
                </Typography>
              </Box>
              <Box component="span" sx={statusBadgeSx(selectedRoot ? "info" : "neutral")}>
                {selectedRoot ? `Uptime ${fmtUptime(selectedRoot.uptimeS)}` : "No Root Telemetry"}
              </Box>
            </Box>

            <Grid container spacing={2}>
              <Grid item xs={6} md={3}>
                <Box sx={wellSx}>
                  <Typography sx={labelCapsSx}>Child Nodes (TCP)</Typography>
                  <Typography sx={{ fontSize: "1.25rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.5, ...monoSx }}>
                    {selectedRoot ? selectedRoot.connectedNodes : "—"}
                  </Typography>
                  <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.25 }}>
                    Connected to Root
                  </Typography>
                </Box>
              </Grid>
              <Grid item xs={6} md={3}>
                <Box sx={wellSx}>
                  <Typography sx={labelCapsSx}>UART Queue</Typography>
                  <Typography sx={{ fontSize: "1.25rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.5, ...monoSx }}>
                    {selectedRoot ? `${selectedRoot.uartQueueUsed} / ${selectedRoot.uartQueueTotal}` : "—"}
                  </Typography>
                  <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.25 }}>
                    Root → Gateway buffer
                  </Typography>
                </Box>
              </Grid>
              <Grid item xs={6} md={3}>
                <Box sx={wellSx}>
                  <Typography sx={labelCapsSx}>Frames / Dropped</Typography>
                  <Typography
                    sx={{
                      fontSize: "1.25rem",
                      fontWeight: 600,
                      color: selectedRoot && selectedRoot.droppedFrames > 0 ? TOKENS.warning : TOKENS.textPrimary,
                      mt: 0.5,
                      ...monoSx,
                    }}
                  >
                    {selectedRoot ? `${selectedRoot.rxFrames}/s · ${selectedRoot.droppedFrames}` : "—"}
                  </Typography>
                  <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.25 }}>
                    RX rate · dropped frames
                  </Typography>
                </Box>
              </Grid>
              <Grid item xs={6} md={3}>
                <Box sx={wellSx}>
                  <Typography sx={labelCapsSx}>Free Heap · Battery</Typography>
                  <Typography sx={{ fontSize: "1.25rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.5, ...monoSx }}>
                    {selectedRoot
                      ? `${selectedRoot.freeHeapKb != null ? `${selectedRoot.freeHeapKb} KB` : "—"} · ${
                          selectedRoot.batteryPercent != null ? `${selectedRoot.batteryPercent}%` : "—"
                        }`
                      : "—"}
                  </Typography>
                  <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.25 }}>
                    {selectedRoot?.isCharging === 1 ? "External / Charging" : selectedRoot?.isCharging === 0 ? "Battery Power" : "Power source"}
                  </Typography>
                </Box>
              </Grid>
            </Grid>

            {rootRuntimeErrors.length > 0 && (
              <Box sx={{ mt: 2, display: "flex", flexDirection: "column", gap: 1 }}>
                {rootRuntimeErrors.map((item, idx) => (
                  <Box key={`${item.rawCode || "rerr"}-${idx}`} sx={{ ...wellSx, borderColor: TOKENS.warningBorder }}>
                    <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.warning, ...monoSx }}>
                      {item.normalized || item.rawCode} — {item.summary}
                    </Typography>
                    {item.matches?.[0] && (
                      <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.25 }}>
                        [{item.matches[0].moduleLabel}] {item.matches[0].description}
                      </Typography>
                    )}
                  </Box>
                ))}
              </Box>
            )}
          </Box>

          {/* 4 Live Key Readouts */}
          <Grid container spacing={2}>
            <Grid item xs={12} sm={6} md={3}>
              <Box sx={panelSx}>
                <Typography sx={labelCapsSx}>Stream Status</Typography>
                <Box sx={{ mt: 1 }}>
                  <Box component="span" sx={statusBadgeSx(g ? "success" : wsOpen ? "warning" : "error")}>
                    {g ? "Active" : wsOpen ? "Waiting for status" : "WS Disconnected"}
                  </Box>
                </Box>
              </Box>
            </Grid>
            <Grid item xs={12} sm={6} md={3}>
              <Box sx={panelSx}>
                <Typography sx={labelCapsSx}>MAC Address</Typography>
                <Typography sx={{ fontSize: "0.9375rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.75, ...monoSx }} noWrap>
                  {g?.mac || g?.staMac || g?.sta_mac || selectedGateway?.mac || selectedGateway?.root_mac || "—"}
                </Typography>
              </Box>
            </Grid>
            <Grid item xs={12} sm={6} md={3}>
              <Box sx={panelSx}>
                <Typography sx={labelCapsSx}>Wi-Fi RSSI</Typography>
                <Typography sx={{ fontSize: "1.125rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.5, ...monoSx }}>
                  {fmtInt(g?.wifiRssi, " dBm")}
                </Typography>
              </Box>
            </Grid>
            <Grid item xs={12} sm={6} md={3}>
              <Box sx={panelSx}>
                <Typography sx={labelCapsSx}>Uptime</Typography>
                <Typography sx={{ fontSize: "1.125rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.5, ...monoSx }}>
                  {fmtUptime(g?.uptimeS)}
                </Typography>
              </Box>
            </Grid>
          </Grid>

          {/* Gauges & CPU/RAM Chart */}
          <Grid container spacing={2}>
            <Grid item xs={12} sm={6} lg={3}>
              <FlatGauge title="CPU Load" value={g?.cpuLoadPercent} color={TOKENS.accent} detail="ESP32 core usage" />
            </Grid>
            <Grid item xs={12} sm={6} lg={3}>
              <FlatGauge
                title="RAM Used"
                value={g?.ramUsedPercent}
                color={TOKENS.success}
                detail={g?.ramUsedKb != null ? `${Math.round(g.ramUsedKb)} KB allocated` : "Heap utilization"}
              />
            </Grid>
            <Grid item xs={12} lg={6}>
              <LineChartPanel
                title="CPU & RAM History"
                subtitle="Recent 50 samples"
                series={series}
                minY={0}
                maxY={100}
                yLabels={[100, 75, 50, 25, 0]}
                lines={[
                  { key: "cpu", label: "CPU %", color: TOKENS.accent },
                  { key: "ram", label: "RAM %", color: TOKENS.success },
                ]}
                height={200}
                xStartLabel="Oldest"
                xEndLabel="Now"
              />
            </Grid>
          </Grid>

          {/* RSSI History */}
          <LineChartPanel
            title="Wi-Fi Uplink RSSI (dBm)"
            subtitle="Values <= -85 dBm indicate weak uplink signal"
            series={series}
            minY={-100}
            maxY={-20}
            yLabels={[-20, -40, -60, -80, -100]}
            lines={[{ key: "rssi", label: "RSSI (dBm)", color: TOKENS.warning }]}
            height={190}
            xStartLabel="Oldest"
            xEndLabel="Now"
          />

          {/* Hardware Details */}
          <Grid container spacing={2}>
            <Grid item xs={12} md={4}>
              <Box sx={panelSx}>
                <Typography sx={labelCapsSx}>Power &amp; Battery</Typography>
                <Typography sx={{ fontSize: "0.9375rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.75, ...monoSx }}>
                  {fmtNumber(g?.batteryVoltageV, 2, " V")} · {fmtInt(g?.batteryPercent, "%")}
                </Typography>
                <LinearProgress
                  variant="determinate"
                  value={Math.max(0, Math.min(100, g?.batteryPercent || 0))}
                  sx={{
                    mt: 1.5,
                    height: 6,
                    borderRadius: 3,
                    backgroundColor: TOKENS.borderSubtle,
                    "& .MuiLinearProgress-bar": { backgroundColor: TOKENS.accent },
                  }}
                />
              </Box>
            </Grid>
            <Grid item xs={12} md={4}>
              <Box sx={panelSx}>
                <Typography sx={labelCapsSx}>Wi-Fi &amp; IP Network</Typography>
                <Typography sx={{ fontSize: "0.9375rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.75 }}>
                  {g?.wifiSsid || "Unknown SSID"}
                </Typography>
                <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.5, ...monoSx }}>
                  IP: {g?.staIp || selectedGateway?.ip || "—"} · GW: {g?.staGateway || "—"}
                </Typography>
              </Box>
            </Grid>
            <Grid item xs={12} md={4}>
              <Box sx={panelSx}>
                <Typography sx={labelCapsSx}>Hardware Profile</Typography>
                <Typography sx={{ fontSize: "0.9375rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.75, ...monoSx }}>
                  {g?.clientType || "esp32"} · {fmtInt(g?.ramUsedKb, " KB")}
                </Typography>
                <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.5, ...monoSx }}>
                  Internal Temp: {g?.chipTempInternalSupported ? fmtNumber(g?.chipTempC, 1, " °C") : "N/A"}
                  {" · "}
                  SD:{" "}
                  <span
                    style={{
                      color:
                        g?.sdUsedPct != null && Number(g.sdUsedPct) >= 80
                          ? TOKENS.error
                          : TOKENS.textSecondary,
                      fontWeight: g?.sdUsedPct != null && Number(g.sdUsedPct) >= 80 ? 700 : 400,
                    }}
                  >
                    {g?.sdReady ? `${Math.round(Number(g.sdUsedPct ?? 0))}%` : "0%"}
                  </span>
                </Typography>
              </Box>
            </Grid>
          </Grid>

          <SdCardManagerPanel
            scope="gateway"
            gwId={selectedGatewayId}
            deviceLabel={selectedGateway?.name || selectedGatewayId}
            initialStatus={g}
            online={Boolean(selectedGateway?.status === "online" || g)}
            title={tr("Gateway SD Card Storage", "Quản lý thẻ nhớ SD Gateway")}
          />

          <GatewayEventLogs logs={gatewayLogs || []} />
        </Box>
      )}

      {/* Edit Gateway Metadata Dialog */}
      <Dialog open={Boolean(editGw)} onClose={() => setEditGw(null)} PaperProps={{ sx: { ...dialogPaperSx, width: "100%", maxWidth: 480 } }}>
        <DialogTitle sx={{ fontSize: "1rem", fontWeight: 600, color: TOKENS.textPrimary }}>
          Configure Gateway: {editGw?.name || editGw?.gw_id}
        </DialogTitle>
        <DialogContent>
          <Box sx={{ display: "flex", flexDirection: "column", gap: 2, pt: 1 }}>
            <TextField
              label="Gateway Station Name"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              fullWidth
              size="small"
              sx={filterInputSx}
            />
            <TextField
              label="Location / Zone"
              placeholder="e.g., Greenhouse 1, Sector A"
              value={editLocation}
              onChange={(e) => setEditLocation(e.target.value)}
              fullWidth
              size="small"
              sx={filterInputSx}
            />
            <Grid container spacing={1.5}>
              <Grid item xs={12} sm={6}>
                <TextField
                  label="Latitude"
                  placeholder="10.8231"
                  value={editLatitude}
                  onChange={(e) => setEditLatitude(e.target.value)}
                  fullWidth
                  size="small"
                  sx={filterInputSx}
                />
              </Grid>
              <Grid item xs={12} sm={6}>
                <TextField
                  label="Longitude"
                  placeholder="106.6297"
                  value={editLongitude}
                  onChange={(e) => setEditLongitude(e.target.value)}
                  fullWidth
                  size="small"
                  sx={filterInputSx}
                />
              </Grid>
            </Grid>
            <TextField
              label="Engineering Notes"
              value={editNotes}
              onChange={(e) => setEditNotes(e.target.value)}
              fullWidth
              multiline
              rows={2}
              size="small"
              sx={filterInputSx}
            />
          </Box>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setEditGw(null)} sx={secondaryBtnSx}>
            Cancel
          </Button>
          <Button variant="contained" disabled={isSaving} onClick={handleSaveEdit} sx={primaryBtnSx}>
            {isSaving ? "Saving..." : "Save Changes"}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Delete Gateway Confirmation Dialog */}
      <Dialog open={Boolean(confirmDeleteGw)} onClose={() => setConfirmDeleteGw(null)} PaperProps={{ sx: { ...dialogPaperSx, width: "100%", maxWidth: 420 } }}>
        <DialogTitle sx={{ fontSize: "1rem", fontWeight: 600, color: TOKENS.error }}>
          Delete Gateway Station
        </DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: "0.875rem", color: TOKENS.textPrimary }}>
            Are you sure you want to delete <strong>{confirmDeleteGw?.name || confirmDeleteGw?.gw_id}</strong> ({confirmDeleteGw?.gw_id})?
          </Typography>
          <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, mt: 1 }}>
            This permanently removes the gateway record and its associated history from the database.
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setConfirmDeleteGw(null)} sx={secondaryBtnSx}>
            Cancel
          </Button>
          <Button
            disabled={isDeletingGw}
            onClick={async () => {
              if (!confirmDeleteGw || !deleteGateway) return;
              setIsDeletingGw(true);
              await deleteGateway(confirmDeleteGw.gw_id);
              setIsDeletingGw(false);
              setConfirmDeleteGw(null);
            }}
            sx={dangerBtnSx}
          >
            {isDeletingGw ? "Deleting..." : "Confirm Delete"}
          </Button>
        </DialogActions>
      </Dialog>
    </DashboardLayout>
  );
}

export default Gateway;
