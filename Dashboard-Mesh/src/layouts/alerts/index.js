import { useEffect, useMemo, useState } from "react";
import { NavLink } from "react-router-dom";
import Box from "@mui/material/Box";
import Grid from "@mui/material/Grid";
import Typography from "@mui/material/Typography";
import MenuItem from "@mui/material/MenuItem";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import Select from "@mui/material/Select";
import IconButton from "@mui/material/IconButton";
import { IoChevronBackOutline, IoChevronForwardOutline } from "react-icons/io5";

import DashboardLayout from "examples/LayoutContainers/DashboardLayout";
import DashboardNavbar from "examples/Navbars/DashboardNavbar";
import { useMeshNodesFromWebSocket } from "hooks/useMeshNodesFromWebSocket";
import { useMeshRealtime } from "context/meshRealtime";
import { useLanguage } from "context/language";
import { resolveMrrErrorCode } from "utils/mrsErrorCodes";
import {
  TOKENS,
  panelSx,
  monoSx,
  tabularSx,
  statusBadgeSx,
  sectionTitleSx,
  filterInputSx,
  selectMenuProps,
} from "assets/theme/surfaceStyles";

function Alerts() {
  const { tr } = useLanguage();
  const [active, setActive] = useState("all");
  const [level, setLevel] = useState("all");
  const [page, setPage] = useState(1);
  const rowsPerPage = 12;

  const { nodes } = useMeshNodesFromWebSocket();
  const {
    markAllAlertsRead,
    alerts: realtimeSummaryAlerts = [],
    gatewayStatusByGw = {},
    nodeSdStates = {},
  } = useMeshRealtime() || {};

  useEffect(() => {
    if (typeof markAllAlertsRead === "function" && realtimeSummaryAlerts.length > 0) {
      markAllAlertsRead();
    }
  }, [realtimeSummaryAlerts.length]);

  const filtered = useMemo(() => {
    const realtimeAlerts = [];
    nodes.forEach((node) => {
      const nodeId = node.ip || node.id || "—";
      const tsIso = node.lastSeenIso || new Date().toISOString();

      if (!node.online) {
        realtimeAlerts.push({
          id: `offline:${nodeId}`,
          tsIso,
          level: "error",
          type: "Node Offline",
          nodeId,
          code: "TIMEOUT",
          detail: "No telemetry received within threshold",
          active: true,
        });
      }

      const runtimeErrors = Array.isArray(node.runtimeErrors) ? node.runtimeErrors : [];
      runtimeErrors.forEach((code) => {
        const resolved = resolveMrrErrorCode(String(code));
        const match = resolved.matches?.[0];
        realtimeAlerts.push({
          id: `runtime_error:${nodeId}:${code}`,
          tsIso,
          level: "error",
          type: "Runtime Error",
          nodeId,
          code: resolved.normalized || String(code),
          detail: match ? `${match.symbol} — ${match.description}` : resolved.summary || "Unmapped firmware error code",
          active: true,
        });
      });

      if (typeof node.packetLoss === "number" && node.packetLoss > 5) {
        realtimeAlerts.push({
          id: `packet_loss:${nodeId}`,
          tsIso,
          level: node.packetLoss > 20 ? "error" : "warning",
          type: "Packet Loss",
          nodeId,
          code: `${node.packetLoss.toFixed(1)}%`,
          detail: "Elevated mesh frame drop rate",
          active: true,
        });
      }

      const macKey = String(node.mac || nodeId || "").trim().toUpperCase();
      const sdInfo = nodeSdStates[macKey];
      if (sdInfo && (Number(sdInfo.used_pct) >= 80 || sdInfo.state === "low" || sdInfo.state === "full")) {
        realtimeAlerts.push({
          id: `sd_cap:${macKey}`,
          tsIso: sdInfo.updatedAtIso || tsIso,
          level: "error",
          type: "SD Memory >= 80%",
          nodeId,
          code: `${sdInfo.used_pct ?? 80}%`,
          detail: "Node SD memory at >=80% ring-buffer ceiling (reminder every 6h)",
          active: true,
        });
      }
    });

    Object.entries(gatewayStatusByGw || {}).forEach(([gwKey, gwSt]) => {
      if (!gwSt) return;
      if (Number(gwSt.sdUsedPct) >= 80 || gwSt.sdState === "low" || gwSt.sdState === "full") {
        realtimeAlerts.push({
          id: `sd_cap_gw:${gwKey}`,
          tsIso: gwSt.receivedAtIso || new Date().toISOString(),
          level: "error",
          type: "Gateway SD >= 80%",
          nodeId: gwKey,
          code: `${Math.round(Number(gwSt.sdUsedPct ?? 80))}%`,
          detail: "Gateway SD memory at >=80% ring-buffer ceiling (reminder every 6h)",
          active: true,
        });
      }
    });

    let list = realtimeAlerts;
    if (active !== "all") list = list.filter((a) => (active === "active" ? a.active : !a.active));
    if (level !== "all") list = list.filter((a) => a.level === level);
    return list.slice().sort((a, b) => new Date(b.tsIso).getTime() - new Date(a.tsIso).getTime());
  }, [active, level, nodes, nodeSdStates, gatewayStatusByGw]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / rowsPerPage));
  const safePage = Math.min(page, totalPages);
  const paginated = filtered.slice((safePage - 1) * rowsPerPage, safePage * rowsPerPage);

  return (
    <DashboardLayout>
      <DashboardNavbar />

      {/* Filters */}
      <Box sx={{ ...panelSx, mb: 2.5 }}>
        <Grid container spacing={2} alignItems="center">
          <Grid item xs={12} sm={6} md={4} xl={3}>
            <FormControl fullWidth size="small" sx={filterInputSx}>
              <InputLabel id="alerts-status-label">{tr("Alert Status", "Trạng thái cảnh báo")}</InputLabel>
              <Select
                labelId="alerts-status-label"
                label={tr("Alert Status", "Trạng thái cảnh báo")}
                value={active}
                onChange={(e) => {
                  setActive(e.target.value);
                  setPage(1);
                }}
                MenuProps={selectMenuProps}
              >
                <MenuItem value="all">{tr("All Statuses", "Tất cả trạng thái")}</MenuItem>
                <MenuItem value="active">{tr("Active", "Đang kích hoạt")}</MenuItem>
                <MenuItem value="resolved">{tr("Resolved", "Đã xử lý")}</MenuItem>
              </Select>
            </FormControl>
          </Grid>
          <Grid item xs={12} sm={6} md={4} xl={3}>
            <FormControl fullWidth size="small" sx={filterInputSx}>
              <InputLabel id="alerts-severity-label">{tr("Severity", "Mức độ")}</InputLabel>
              <Select
                labelId="alerts-severity-label"
                label={tr("Severity", "Mức độ")}
                value={level}
                onChange={(e) => {
                  setLevel(e.target.value);
                  setPage(1);
                }}
                MenuProps={selectMenuProps}
              >
                <MenuItem value="all">{tr("All Severities", "Tất cả mức độ")}</MenuItem>
                <MenuItem value="error">{tr("Error", "Lỗi (Error)")}</MenuItem>
                <MenuItem value="warning">{tr("Warning", "Cảnh báo (Warning)")}</MenuItem>
                <MenuItem value="info">{tr("Info", "Thông tin (Info)")}</MenuItem>
              </Select>
            </FormControl>
          </Grid>
        </Grid>
      </Box>

      {/* Alerts Table */}
      <Box sx={panelSx}>
        <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 2 }}>
          <Typography component="h2" sx={sectionTitleSx}>
            {tr("System Alerts & Faults", "Cảnh báo & Sự cố hệ thống")}
          </Typography>
          <Box component="span" sx={statusBadgeSx(filtered.length > 0 ? "error" : "success")}>
            {filtered.length} {tr("alert(s)", "cảnh báo")}
          </Box>
        </Box>

        {paginated.length === 0 ? (
          <Box sx={{ py: 5, textAlign: "center", border: `1px dashed ${TOKENS.borderDefault}`, borderRadius: "8px" }}>
            <Typography sx={{ fontSize: "0.875rem", color: TOKENS.textSecondary }}>
              {tr("No active alerts matching the selected filters.", "Không có cảnh báo nào khớp bộ lọc đã chọn.")}
            </Typography>
          </Box>
        ) : (
          <Box sx={{ overflowX: "auto", border: `1px solid ${TOKENS.borderSubtle}`, borderRadius: "8px" }}>
            <Box
              component="table"
              sx={{
                width: "100%",
                borderCollapse: "collapse",
                "& th": {
                  textAlign: "left",
                  py: 1.25,
                  px: 2,
                  fontSize: "0.6875rem",
                  fontWeight: 600,
                  color: TOKENS.textMuted,
                  textTransform: "uppercase",
                  letterSpacing: "0.06em",
                  backgroundColor: TOKENS.bgShell,
                  borderBottom: `1px solid ${TOKENS.borderDefault}`,
                  whiteSpace: "nowrap",
                },
                "& td": {
                  py: 1.25,
                  px: 2,
                  fontSize: "0.8125rem",
                  color: TOKENS.textPrimary,
                  borderBottom: `1px solid ${TOKENS.borderSubtle}`,
                  verticalAlign: "middle",
                },
                "& tbody tr:last-of-type td": { borderBottom: "none" },
                "& tbody tr:hover": { backgroundColor: TOKENS.bgHover },
              }}
            >
              <thead>
                <tr>
                  <th>{tr("Time", "Thời gian")}</th>
                  <th>{tr("Severity", "Mức độ")}</th>
                  <th>{tr("Type", "Loại")}</th>
                  <th>Node</th>
                  <th>{tr("Code / Diagnostic", "Mã lỗi / Chẩn đoán")}</th>
                  <th>{tr("Status", "Trạng thái")}</th>
                </tr>
              </thead>
              <tbody>
                {paginated.map((item) => (
                  <tr key={item.id}>
                    <td style={{ whiteSpace: "nowrap", fontFamily: TOKENS.fontMono, color: TOKENS.textSecondary }}>
                      {new Date(item.tsIso).toLocaleString()}
                    </td>
                    <td>
                      <Box component="span" sx={statusBadgeSx(item.level === "error" ? "error" : item.level === "warning" ? "warning" : "info")}>
                        {item.level.toUpperCase()}
                      </Box>
                    </td>
                    <td style={{ whiteSpace: "nowrap", fontWeight: 500 }}>{item.type}</td>
                    <td style={{ whiteSpace: "nowrap", fontFamily: TOKENS.fontMono }}>
                      <NavLink
                        to={`/nodes/${encodeURIComponent(item.nodeId)}`}
                        style={{ color: TOKENS.accent, textDecoration: "none" }}
                      >
                        {item.nodeId}
                      </NavLink>
                    </td>
                    <td>
                      <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textPrimary, ...monoSx }}>
                        {item.code}
                      </Typography>
                      <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>
                        {item.detail}
                      </Typography>
                    </td>
                    <td>
                      <Box component="span" sx={statusBadgeSx(item.active ? "warning" : "success")}>
                        {item.active ? tr("Active", "Đang xảy ra") : tr("Resolved", "Đã xử lý")}
                      </Box>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Box>
          </Box>
        )}

        {/* Pagination */}
        {filtered.length > 0 && (
          <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mt: 2, flexWrap: "wrap", gap: 1 }}>
            <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, ...tabularSx }}>
              {tr(
                `Showing ${(safePage - 1) * rowsPerPage + 1}–${Math.min(safePage * rowsPerPage, filtered.length)} of ${filtered.length} alerts`,
                `Hiển thị ${(safePage - 1) * rowsPerPage + 1}–${Math.min(safePage * rowsPerPage, filtered.length)} / ${filtered.length} cảnh báo`
              )}
            </Typography>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              <IconButton
                size="small"
                aria-label="Previous page"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                sx={{
                  width: 36,
                  height: 36,
                  borderRadius: "8px",
                  border: `1px solid ${TOKENS.borderDefault}`,
                  color: TOKENS.textPrimary,
                  "&:disabled": { opacity: 0.35 },
                }}
              >
                <IoChevronBackOutline size={16} />
              </IconButton>
              <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textPrimary, px: 1, ...monoSx }}>
                {safePage} / {totalPages}
              </Typography>
              <IconButton
                size="small"
                aria-label="Next page"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                sx={{
                  width: 36,
                  height: 36,
                  borderRadius: "8px",
                  border: `1px solid ${TOKENS.borderDefault}`,
                  color: TOKENS.textPrimary,
                  "&:disabled": { opacity: 0.35 },
                }}
              >
                <IoChevronForwardOutline size={16} />
              </IconButton>
            </Box>
          </Box>
        )}
      </Box>
    </DashboardLayout>
  );
}

export default Alerts;
