import { useMemo } from "react";
import { NavLink } from "react-router-dom";
import Grid from "@mui/material/Grid";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import Divider from "@mui/material/Divider";
import { IoChevronForwardOutline } from "react-icons/io5";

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
} from "assets/theme/surfaceStyles";

function formatMetric(v, unit = "") {
  if (typeof v !== "number" || Number.isNaN(v)) return "—";
  return `${v.toFixed(2)}${unit ? ` ${unit}` : ""}`;
}

function formatLatency(latencyMs) {
  if (typeof latencyMs !== "number" || Number.isNaN(latencyMs)) return "—";
  if (latencyMs < 1000) return `${Math.round(latencyMs)} ms`;
  return `${(latencyMs / 1000).toFixed(2)} s`;
}

function formatRate(bytesPerSec) {
  if (typeof bytesPerSec !== "number" || !Number.isFinite(bytesPerSec)) return "0 B/s";
  if (bytesPerSec >= 1024) return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
  return `${Math.round(bytesPerSec)} B/s`;
}

function countUniqueFirmware(nodes) {
  const set = new Set(nodes.map((n) => String(n.firmwareVersion || "").trim()).filter(Boolean));
  return set.size;
}

function MiniSparkline({ data = [], color = TOKENS.accent, width = 120, height = 32 }) {
  if (!Array.isArray(data) || data.length < 2) return null;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = Math.max(0.01, max - min);
  const padY = 3;
  const innerH = height - padY * 2;
  const pts = data
    .map((val, i) => {
      const x = (i / (data.length - 1)) * width;
      const y = padY + innerH - ((val - min) / span) * innerH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" style={{ display: "block" }}>
      <polyline fill="none" stroke={color} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" points={pts} />
    </svg>
  );
}

function KpiCard({ label, value, subtext, tone = "neutral", mono = false }) {
  const dotColors = {
    success: TOKENS.success,
    warning: TOKENS.warning,
    error: TOKENS.error,
    info: TOKENS.accent,
    neutral: TOKENS.textMuted,
  };

  return (
    <Box sx={{ ...panelSx, height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 1 }}>
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
        <Typography sx={labelCapsSx}>{label}</Typography>
        {tone !== "neutral" && (
          <Box
            sx={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              backgroundColor: dotColors[tone] || TOKENS.textMuted,
              flexShrink: 0,
            }}
          />
        )}
      </Box>
      <Typography
        sx={{
          fontSize: "1.5rem",
          fontWeight: 600,
          color: TOKENS.textPrimary,
          lineHeight: 1.2,
          ...(mono ? monoSx : tabularSx),
        }}
      >
        {value}
      </Typography>
      {subtext && (
        <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, ...tabularSx }}>
          {subtext}
        </Typography>
      )}
    </Box>
  );
}

function problemMeta(node, tr) {
  if (!node.online) return { text: "Offline", tone: "error" };
  if (Array.isArray(node.runtimeErrors) && node.runtimeErrors.length > 0) {
    return {
      text: tr(`${node.runtimeErrors.length} runtime error(s)`, `${node.runtimeErrors.length} lỗi runtime`),
      tone: "warning",
    };
  }
  if (typeof node.latencyMs === "number" && Number.isFinite(node.latencyMs)) {
    if (node.latencyMs > 86400000 || node.latencyMs < 0) {
      return { text: tr("Invalid RTC", "RTC không hợp lệ"), tone: "warning" };
    }
    if (node.latencyMs >= 2000) {
      return { text: `Latency ${formatLatency(node.latencyMs)}`, tone: "info" };
    }
  }
  return { text: tr("No RTC sync", "Chưa sync RTC"), tone: "warning" };
}

function Dashboard() {
  const { tr } = useLanguage();
  const {
    connected,
    nodeStats,
    nodes,
    deviceInfo,
    latestSensors,
    throughput,
    lastUpdateIso,
  } = useDashboardRealtime();

  const latestSensorRows = latestSensors.slice(0, 6);

  const runtimeErrorNodes = useMemo(
    () => nodes.filter((n) => Array.isArray(n.runtimeErrors) && n.runtimeErrors.length > 0),
    [nodes]
  );

  const nodesWithoutRtc = useMemo(
    () => nodes.filter((n) => n.online && (typeof n.latencyMs !== "number" || Number.isNaN(n.latencyMs))),
    [nodes]
  );

  const highLatencyNodes = useMemo(
    () => nodes.filter((n) => typeof n.latencyMs === "number" && Number.isFinite(n.latencyMs) && n.latencyMs >= 2000),
    [nodes]
  );

  const problemNodes = useMemo(
    () =>
      [...nodes]
        .filter(
          (n) =>
            !n.online ||
            (Array.isArray(n.runtimeErrors) && n.runtimeErrors.length > 0) ||
            (typeof n.latencyMs === "number" && Number.isFinite(n.latencyMs) && n.latencyMs >= 2000) ||
            (!n.latencyMs && n.online)
        )
        .sort((a, b) => {
          const score = (node) => {
            if (!node.online) return 0;
            if (Array.isArray(node.runtimeErrors) && node.runtimeErrors.length > 0) return 1;
            if (typeof node.latencyMs === "number" && Number.isFinite(node.latencyMs) && node.latencyMs >= 2000) return 2;
            return 3;
          };
          const diff = score(a) - score(b);
          if (diff !== 0) return diff;
          return String(a.id || a.ip).localeCompare(String(b.id || b.ip));
        })
        .slice(0, 5),
    [nodes]
  );

  const firmwareVariantCount = useMemo(() => countUniqueFirmware(nodes), [nodes]);

  const hostRows = [
    { label: tr("SSID / Interface", "SSID / Giao diện mạng"), value: deviceInfo.ssid || tr("Unknown", "Chưa rõ") },
    { label: "Router Gateway", value: deviceInfo.gatewayIp || "—", mono: true },
    { label: "Server IP", value: deviceInfo.staIp || "—", mono: true },
    { label: tr("MAC Address", "Địa chỉ MAC"), value: deviceInfo.mac || "—", mono: true },
  ];

  return (
    <DashboardLayout>
      <DashboardNavbar />

      {/* Primary KPI Strip */}
      <Grid container spacing={2} mb={2.5}>
        <Grid item xs={12} sm={6} xl={3}>
          <KpiCard
            label={tr("Gateway Stream", "Kết nối Gateway")}
            value={connected ? tr("Connected", "Đã kết nối") : tr("Disconnected", "Ngắt kết nối")}
            subtext={
              connected
                ? tr("Receiving mesh telemetry", "Đang nhận dữ liệu Mesh")
                : tr("Waiting for gateway packets", "Đang chờ gói tin từ Gateway")
            }
            tone={connected ? "success" : "error"}
          />
        </Grid>
        <Grid item xs={12} sm={6} xl={3}>
          <KpiCard
            label="Mesh Nodes"
            value={`${nodeStats.online} / ${nodeStats.total}`}
            subtext={
              nodeStats.offline > 0
                ? `${nodeStats.offline} offline`
                : tr("All registered nodes online", "Tất cả Node đã đăng ký đều Online")
            }
            tone={nodeStats.total === 0 ? "neutral" : nodeStats.offline > 0 ? "warning" : "success"}
          />
        </Grid>
        <Grid item xs={12} sm={6} xl={3}>
          <KpiCard
            label={tr("Runtime Errors", "Lỗi Runtime")}
            value={String(runtimeErrorNodes.length)}
            subtext={
              runtimeErrorNodes.length > 0
                ? tr("Nodes reporting error codes", "Có Node báo mã lỗi")
                : tr("No active runtime faults", "Không có lỗi hoạt động")
            }
            tone={runtimeErrorNodes.length > 0 ? "warning" : "success"}
          />
        </Grid>
        <Grid item xs={12} sm={6} xl={3}>
          <KpiCard
            label={tr("Last Telemetry Sync", "Đồng bộ dữ liệu gần nhất")}
            value={lastUpdateIso ? new Date(lastUpdateIso).toLocaleTimeString([], { hour12: false }) : "--:--:--"}
            subtext={`${tr("Stream", "Lưu lượng")} ${formatRate(throughput.currentBytesPerSec)} · Avg ${formatRate(throughput.averageBytesPerSec)}`}
            tone={connected ? "info" : "neutral"}
            mono
          />
        </Grid>
      </Grid>

      {/* Row 2: Network Health & Problem Nodes */}
      <Grid container spacing={2} mb={2.5} alignItems="stretch">
        <Grid item xs={12} xl={6}>
          <Box sx={{ ...panelSx, height: "100%" }}>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 2 }}>
              <Typography component="h2" sx={sectionTitleSx}>
                {tr("Network Health Summary", "Tình trạng mạng Mesh")}
              </Typography>
              <Typography
                component={NavLink}
                to="/nodes"
                sx={{ fontSize: "0.75rem", fontWeight: 500, color: TOKENS.accent, "&:hover": { textDecoration: "underline" } }}
              >
                {tr("Inspect nodes", "Xem các Node")}
              </Typography>
            </Box>

            <Grid container spacing={1.5}>
              <Grid item xs={12} sm={6}>
                <Box sx={{ ...wellSx, height: "100%" }}>
                  <Typography sx={labelCapsSx}>{tr("High Latency (>= 2s)", "Độ trễ cao (>= 2s)")}</Typography>
                  <Typography sx={{ fontSize: "1.375rem", fontWeight: 600, color: highLatencyNodes.length > 0 ? TOKENS.warning : TOKENS.textPrimary, mt: 0.75, ...tabularSx }}>
                    {highLatencyNodes.length}
                  </Typography>
                  <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.5 }}>
                    {tr("Clock delta exceeding 2000 ms", "Lệch thời gian vượt 2000 ms")}
                  </Typography>
                </Box>
              </Grid>

              <Grid item xs={12} sm={6}>
                <Box sx={{ ...wellSx, height: "100%" }}>
                  <Typography sx={labelCapsSx}>{tr("Missing RTC Sync", "Chưa đồng bộ RTC")}</Typography>
                  <Typography sx={{ fontSize: "1.375rem", fontWeight: 600, color: nodesWithoutRtc.length > 0 ? TOKENS.warning : TOKENS.textPrimary, mt: 0.75, ...tabularSx }}>
                    {nodesWithoutRtc.length}
                  </Typography>
                  <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.5 }}>
                    {tr("Online nodes without valid RTC", "Node Online chưa có thời gian RTC hợp lệ")}
                  </Typography>
                </Box>
              </Grid>

              <Grid item xs={12} sm={6}>
                <Box sx={{ ...wellSx, height: "100%" }}>
                  <Typography sx={labelCapsSx}>{tr("Firmware Variants", "Phiên bản Firmware")}</Typography>
                  <Typography sx={{ fontSize: "1.375rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.75, ...tabularSx }}>
                    {firmwareVariantCount}
                  </Typography>
                  <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.5 }}>
                    {tr("Unique builds across fleet", "Số bản Firmware đang chạy trong mạng")}
                  </Typography>
                </Box>
              </Grid>

              <Grid item xs={12} sm={6}>
                <Box sx={{ ...wellSx, height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
                  <Typography sx={labelCapsSx}>{tr("WebSocket Throughput", "Lưu lượng WebSocket")}</Typography>
                  <Box sx={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 1, mt: 0.75 }}>
                    <Box>
                      <Typography sx={{ fontSize: "1.25rem", fontWeight: 600, color: TOKENS.textPrimary, ...monoSx }}>
                        {formatRate(throughput.currentBytesPerSec)}
                      </Typography>
                      <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, ...monoSx }}>
                        Avg {formatRate(throughput.averageBytesPerSec)}
                      </Typography>
                    </Box>
                    <MiniSparkline data={throughput.kbps} color={TOKENS.accent} width={96} height={28} />
                  </Box>
                </Box>
              </Grid>
            </Grid>
          </Box>
        </Grid>

        <Grid item xs={12} xl={6}>
          <Box sx={{ ...panelSx, height: "100%", display: "flex", flexDirection: "column" }}>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 1.5 }}>
              <Box>
                <Typography component="h2" sx={sectionTitleSx}>
                  {tr("Attention Required", "Cần lưu ý")}
                </Typography>
                <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.25 }}>
                  {tr(
                    "Offline nodes, runtime errors, high latency, or missing RTC",
                    "Node Offline, lỗi runtime, độ trễ cao hoặc chưa đồng bộ RTC"
                  )}
                </Typography>
              </Box>
              <Typography
                component={NavLink}
                to="/alerts"
                sx={{ fontSize: "0.75rem", fontWeight: 500, color: TOKENS.accent, "&:hover": { textDecoration: "underline" } }}
              >
                {tr("All alerts", "Tất cả cảnh báo")}
              </Typography>
            </Box>

            {problemNodes.length === 0 ? (
              <Box sx={{ ...wellSx, flex: 1, display: "flex", alignItems: "center", justifyContent: "center", py: 4 }}>
                <Typography sx={{ fontSize: "0.875rem", color: TOKENS.textSecondary }}>
                  {tr("All monitored mesh nodes are healthy.", "Tất cả các Node Mesh đều hoạt động bình thường.")}
                </Typography>
              </Box>
            ) : (
              <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
                {problemNodes.map((node) => {
                  const issue = problemMeta(node, tr);
                  return (
                    <Box
                      key={node.id || node.ip}
                      component={NavLink}
                      to={`/nodes/${encodeURIComponent(node.id || node.ip || "")}`}
                      sx={{
                        ...wellSx,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 1.5,
                        textDecoration: "none",
                        transition: "border-color 150ms ease, background-color 150ms ease",
                        "&:hover": {
                          backgroundColor: TOKENS.bgElevated,
                          borderColor: TOKENS.borderStrong,
                        },
                      }}
                    >
                      <Box sx={{ minWidth: 0 }}>
                        <Typography sx={{ fontSize: "0.875rem", fontWeight: 600, color: TOKENS.textPrimary, ...monoSx }} noWrap>
                          {node.ip || node.id || "—"}
                        </Typography>
                        <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.25 }} noWrap>
                          {node.meshLevel === 255 ? "Wi-Fi" : node.meshLevel != null ? `L${node.meshLevel}` : "Mesh"} · FW {node.firmwareVersion || "—"} · Last seen{" "}
                          {node.lastSeenIso ? new Date(node.lastSeenIso).toLocaleTimeString([], { hour12: false }) : "—"}
                        </Typography>
                      </Box>

                      <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexShrink: 0 }}>
                        <Box component="span" sx={statusBadgeSx(issue.tone)}>
                          {issue.text}
                        </Box>
                        <IoChevronForwardOutline size={15} color={TOKENS.textMuted} />
                      </Box>
                    </Box>
                  );
                })}
              </Box>
            )}
          </Box>
        </Grid>
      </Grid>

      {/* Row 3: Live Sensor Feed & Host Network Info */}
      <Grid container spacing={2} alignItems="stretch">
        <Grid item xs={12} xl={8}>
          <Box sx={{ ...panelSx, height: "100%" }}>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 1.5 }}>
              <Typography component="h2" sx={sectionTitleSx}>
                {tr("Latest Sensor Readings", "Giá trị cảm biến mới nhất")}
              </Typography>
              <Typography
                component={NavLink}
                to="/sensors"
                sx={{ fontSize: "0.75rem", fontWeight: 500, color: TOKENS.accent, "&:hover": { textDecoration: "underline" } }}
              >
                {tr("Open Live Sensors", "Mở Cảm biến Live")}
              </Typography>
            </Box>

            {latestSensorRows.length === 0 ? (
              <Box sx={{ ...wellSx, py: 4, textAlign: "center" }}>
                <Typography sx={{ fontSize: "0.875rem", color: TOKENS.textSecondary }}>
                  {tr("No live sensor telemetry received yet.", "Chưa nhận được dữ liệu cảm biến nào.")}
                </Typography>
              </Box>
            ) : (
              <Box sx={{ overflowX: "auto" }}>
                <Box
                  component="table"
                  sx={{
                    width: "100%",
                    borderCollapse: "collapse",
                    "& th": {
                      textAlign: "left",
                      py: 1,
                      px: 1.5,
                      fontSize: "0.6875rem",
                      fontWeight: 600,
                      color: TOKENS.textMuted,
                      textTransform: "uppercase",
                      letterSpacing: "0.06em",
                      borderBottom: `1px solid ${TOKENS.borderDefault}`,
                    },
                    "& td": {
                      py: 1.15,
                      px: 1.5,
                      fontSize: "0.8125rem",
                      color: TOKENS.textPrimary,
                      borderBottom: `1px solid ${TOKENS.borderSubtle}`,
                    },
                    "& tbody tr:last-of-type td": { borderBottom: "none" },
                    "& tbody tr:hover": { backgroundColor: TOKENS.bgHover },
                  }}
                >
                  <thead>
                    <tr>
                      <th>Node</th>
                      <th>Port</th>
                      <th>{tr("Sensor", "Cảm biến")}</th>
                      <th>{tr("Parameter", "Thông số")}</th>
                      <th style={{ textAlign: "right" }}>{tr("Value", "Giá trị")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {latestSensorRows.map((row) => (
                      <tr key={row.key}>
                        <td style={{ fontFamily: TOKENS.fontMono }}>
                          <NavLink
                            to={`/nodes/${encodeURIComponent(row.nodeIp || "")}`}
                            style={{ color: TOKENS.accent, textDecoration: "none" }}
                          >
                            {row.nodeIp}
                          </NavLink>
                          <span style={{ color: TOKENS.textMuted, marginLeft: 8, fontSize: "0.75rem" }}>
                            {row.meshLevel === 255 ? "Wi-Fi" : `L${row.meshLevel ?? "?"}`}
                          </span>
                        </td>
                        <td style={{ color: TOKENS.textSecondary, fontFamily: TOKENS.fontMono }}>P{row.port}</td>
                        <td>{row.sensor}</td>
                        <td style={{ color: TOKENS.textSecondary }}>{row.label}</td>
                        <td style={{ textAlign: "right", fontWeight: 600, fontFamily: TOKENS.fontMono }}>
                          {formatMetric(row.value, row.unit)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Box>
              </Box>
            )}
          </Box>
        </Grid>

        <Grid item xs={12} xl={4}>
          <Box sx={{ ...panelSx, height: "100%" }}>
            <Typography component="h2" sx={{ ...sectionTitleSx, mb: 1.5 }}>
              {tr("Host & Network Interface", "Máy chủ & Giao diện mạng")}
            </Typography>
            <Box sx={{ display: "flex", flexDirection: "column" }}>
              {hostRows.map((item, idx) => (
                <Box key={item.label}>
                  <Box
                    sx={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 1.5,
                      py: 1.25,
                    }}
                  >
                    <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary }}>
                      {item.label}
                    </Typography>
                    <Typography
                      sx={{
                        fontSize: "0.8125rem",
                        fontWeight: 500,
                        color: TOKENS.textPrimary,
                        textAlign: "right",
                        ...(item.mono ? monoSx : {}),
                      }}
                    >
                      {item.value}
                    </Typography>
                  </Box>
                  {idx < hostRows.length - 1 && <Divider sx={{ my: 0, borderColor: TOKENS.borderSubtle }} />}
                </Box>
              ))}
            </Box>
          </Box>
        </Grid>
      </Grid>
    </DashboardLayout>
  );
}

export default Dashboard;
