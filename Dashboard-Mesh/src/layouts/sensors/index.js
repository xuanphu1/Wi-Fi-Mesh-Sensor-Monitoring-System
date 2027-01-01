import { useEffect, useMemo, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import Box from "@mui/material/Box";
import Grid from "@mui/material/Grid";
import Typography from "@mui/material/Typography";
import TextField from "@mui/material/TextField";
import MenuItem from "@mui/material/MenuItem";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import Select from "@mui/material/Select";
import InputAdornment from "@mui/material/InputAdornment";
import Button from "@mui/material/Button";
import { IoSearchOutline, IoPulseOutline, IoSpeedometerOutline } from "react-icons/io5";

import DashboardLayout from "examples/LayoutContainers/DashboardLayout";
import DashboardNavbar from "examples/Navbars/DashboardNavbar";
import { useDashboardRealtime } from "hooks/useDashboardRealtime";
import { useLanguage } from "context/language";
import { sensorTypeToDbName } from "utils/meshUdpJsonSchema";
import {
  TOKENS,
  panelSx,
  tabularSx,
  sectionTitleSx,
  statusBadgeSx,
  filterInputSx,
  selectMenuProps,
} from "assets/theme/surfaceStyles";
import LiveSensorChartPanel from "./LiveSensorChartPanel";
import StressTestSection from "./StressTestSection";

function Sensors() {
  const location = useLocation();
  const { tr } = useLanguage();
  const [activeTab, setActiveTab] = useState(() => {
    const params = new URLSearchParams(location.search || "");
    return params.get("tab") === "stress" ? "stress" : "channels";
  });
  const [activeStressCount, setActiveStressCount] = useState(0);
  const [nodeId, setNodeId] = useState("all");
  const [q, setQ] = useState("");
  const [selectedChartTarget, setSelectedChartTarget] = useState(null);
  const [activeChartTarget, setActiveChartTarget] = useState(null);
  const {
    latestSensors,
    selectedGatewayId,
    nodes: meshNodes = [],
    wsOpen,
    sendMessage,
    subscribeBurst,
    nodeFreqStates,
    sensorCatalogVersion = 0,
  } = useDashboardRealtime();

  useEffect(() => {
    setNodeId("all");
  }, [selectedGatewayId]);

  const nodes = useMemo(() => {
    const byNode = new Map();
    latestSensors.forEach((s) => {
      const id = s.nodeIp || "unknown";
      if (!byNode.has(id)) {
        byNode.set(id, {
          id,
          name: s.meshLevel === 255 ? "Wi-Fi Node" : s.meshLevel != null ? `Mesh L${s.meshLevel}` : "Mesh Node",
        });
      }
    });
    return Array.from(byNode.values()).sort((a, b) => a.id.localeCompare(b.id));
  }, [latestSensors]);

  const sensorRows = useMemo(
    () =>
      latestSensors.map((s) => ({
        rowId: s.key,
        name: s.sensor || "Unknown",
        sensorType: s.sensorType,
        sensorDbName:
          Number.isFinite(Number(s.sensorType)) && Number(s.sensorType) >= 0
            ? sensorTypeToDbName(Number(s.sensorType))
            : "",
        fieldKey: s.fieldKey || "",
        parameter: s.label || "value",
        port: s.port,
        meshLevel: s.meshLevel,
        nodeId: s.nodeIp || "unknown",
        value: Number(s.value),
        unit: s.unit || "",
      })),
    [latestSensors]
  );

  const filtered = useMemo(() => {
    const list = nodeId === "all" ? sensorRows : sensorRows.filter((s) => s.nodeId === nodeId);
    const query = q.trim().toLowerCase();
    if (!query) return list;
    return list.filter(
      (s) =>
        s.name.toLowerCase().includes(query) ||
        s.parameter.toLowerCase().includes(query) ||
        s.nodeId.toLowerCase().includes(query)
    );
  }, [nodeId, q, sensorRows]);

  const stressNodes = useMemo(() => {
    const byMac = new Map();
    (Array.isArray(meshNodes) ? meshNodes : []).forEach((n) => {
      const mac = String(n.mac || n.id || n.ip || "").trim().toUpperCase();
      if (mac) byMac.set(mac, { ...n, _portMap: new Map() });
    });
    // Populate port metadata from node.ports if present
    byMac.forEach((nodeObj) => {
      if (Array.isArray(nodeObj.ports)) {
        nodeObj.ports.forEach((p) => {
          const wp = Number(p.wirePort ?? p.port);
          if (Number.isFinite(wp) && wp >= 1 && wp <= 3 && !nodeObj._portMap.has(wp)) {
            const firstReading = Array.isArray(p.readings) ? p.readings[0] : null;
            nodeObj._portMap.set(wp, {
              port: wp,
              sensorName: p.sensorName || `Port ${wp}`,
              fieldLabel: firstReading?.label || "",
              unit: firstReading?.unit || "",
            });
          }
        });
      }
    });
    // Also merge from latestSensors so attached sensors always appear even if node.ports is empty
    latestSensors.forEach((s) => {
      const mac = String(s.nodeIp || "").trim().toUpperCase();
      if (!mac) return;
      if (!byMac.has(mac)) {
        byMac.set(mac, {
          id: mac,
          mac,
          ip: mac,
          name: s.meshLevel === 255 ? "Wi-Fi Node" : s.meshLevel != null ? `Mesh L${s.meshLevel}` : mac,
          meshLevel: s.meshLevel,
          online: true,
          _portMap: new Map(),
        });
      }
      const wp = Number(s.port);
      const entry = byMac.get(mac);
      if (Number.isFinite(wp) && wp >= 1 && wp <= 3 && !entry._portMap.has(wp)) {
        entry._portMap.set(wp, {
          port: wp,
          sensorName: s.sensor || `Port ${wp}`,
          fieldLabel: s.label || "",
          unit: s.unit || "",
        });
      }
    });
    return Array.from(byMac.values()).map(({ _portMap, ...rest }) => ({
      ...rest,
      sensorPorts: Array.from(_portMap.values()).sort((a, b) => a.port - b.port),
    }));
  }, [meshNodes, latestSensors]);

  return (
    <DashboardLayout>
      <DashboardNavbar />

      {/* Section Mode Switcher: Live Sensor Channels | Stress Test */}
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 1.5,
          mb: 2.5,
          borderBottom: `1px solid ${TOKENS.borderDefault}`,
          pb: 1.5,
        }}
      >
        <Box sx={{ display: "inline-flex", gap: 1 }}>
          <Button
            size="small"
            onClick={() => setActiveTab("channels")}
            startIcon={<IoPulseOutline size={15} />}
            sx={{
              textTransform: "none",
              fontSize: "0.8125rem",
              fontWeight: 600,
              px: 1.75,
              py: 0.75,
              borderRadius: "8px",
              border: `1px solid ${activeTab === "channels" ? TOKENS.accent : TOKENS.borderDefault}`,
              backgroundColor: activeTab === "channels" ? TOKENS.accentTint : TOKENS.bgSurface,
              color: activeTab === "channels" ? TOKENS.accent : TOKENS.textSecondary,
              "&:hover": {
                borderColor: TOKENS.accent,
                color: TOKENS.textPrimary,
                backgroundColor: TOKENS.bgElevated,
              },
            }}
          >
            {tr("Live Sensor Channels", "Kênh cảm biến Live")} ({filtered.length})
          </Button>

          <Button
            size="small"
            onClick={() => setActiveTab("stress")}
            startIcon={<IoSpeedometerOutline size={15} />}
            sx={{
              textTransform: "none",
              fontSize: "0.8125rem",
              fontWeight: 600,
              px: 1.75,
              py: 0.75,
              borderRadius: "8px",
              border: `1px solid ${activeTab === "stress" ? TOKENS.accent : TOKENS.borderDefault}`,
              backgroundColor: activeTab === "stress" ? TOKENS.accentTint : TOKENS.bgSurface,
              color: activeTab === "stress" ? TOKENS.accent : TOKENS.textSecondary,
              "&:hover": {
                borderColor: TOKENS.accent,
                color: TOKENS.textPrimary,
                backgroundColor: TOKENS.bgElevated,
              },
            }}
          >
            Stress Test
            {activeStressCount > 0 && (
              <Box
                component="span"
                sx={{
                  ml: 1,
                  px: 0.75,
                  py: 0.1,
                  borderRadius: "10px",
                  fontSize: "0.6875rem",
                  fontWeight: 700,
                  backgroundColor: TOKENS.accent,
                  color: "#082032",
                  lineHeight: 1.3,
                }}
              >
                {activeStressCount} LIVE
              </Box>
            )}
          </Button>
        </Box>
      </Box>

      {/* Live Sensor Channels View */}
      <Box sx={{ display: activeTab === "channels" ? "block" : "none" }}>
        {/* Live Sensor Chart */}
        <LiveSensorChartPanel
          meshNodes={meshNodes}
          latestSensors={latestSensors}
          wsConnected={wsOpen}
          subscribeBurst={subscribeBurst}
          sensorCatalogVersion={sensorCatalogVersion}
          selectedTarget={selectedChartTarget}
          onTargetChange={setActiveChartTarget}
        />

        {/* Filter Bar */}
        <Box sx={{ ...panelSx, mb: 2.5 }}>
          <Grid container spacing={2} alignItems="center">
            <Grid item xs={12} md={8}>
              <TextField
                fullWidth
                size="small"
                label={tr("Search Live Sensors", "Tìm kiếm cảm biến Live")}
                placeholder={tr(
                  "Filter by sensor model, parameter, or node IP...",
                  "Lọc theo tên cảm biến, thông số hoặc địa chỉ MAC/IP Node..."
                )}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                sx={filterInputSx}
                InputProps={{
                  startAdornment: (
                    <InputAdornment position="start">
                      <IoSearchOutline size={16} color={TOKENS.textMuted} />
                    </InputAdornment>
                  ),
                }}
              />
            </Grid>
            <Grid item xs={12} md={4}>
              <FormControl fullWidth size="small" sx={filterInputSx}>
                <InputLabel id="sensor-node-filter-label">{tr("Source Node", "Node nguồn")}</InputLabel>
                <Select
                  labelId="sensor-node-filter-label"
                  label={tr("Source Node", "Node nguồn")}
                  value={nodeId}
                  onChange={(e) => setNodeId(e.target.value)}
                  MenuProps={selectMenuProps}
                >
                  <MenuItem value="all">{tr("All Nodes", "Tất cả Node")}</MenuItem>
                  {nodes.map((n) => (
                    <MenuItem key={n.id} value={n.id}>
                      {n.name} ({n.id})
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            </Grid>
          </Grid>
        </Box>

        {/* Sensor Table */}
        <Box sx={panelSx}>
          <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 1, mb: 2 }}>
            <Box>
              <Typography component="h2" sx={sectionTitleSx}>
                {tr("Live Sensor Channels", "Danh sách kênh cảm biến Live")}
              </Typography>
              <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.25 }}>
                {tr(
                  "Click any channel row to plot it on the live chart above.",
                  "Bấm vào bất kỳ dòng cảm biến nào để vẽ ngay lên đồ thị Live phía trên."
                )}
              </Typography>
            </Box>
            <Box component="span" sx={statusBadgeSx("neutral")}>
              {filtered.length} {tr("channel(s)", "kênh")}
            </Box>
          </Box>

          {filtered.length === 0 ? (
            <Box sx={{ py: 5, textAlign: "center", border: `1px dashed ${TOKENS.borderDefault}`, borderRadius: "8px" }}>
              <Typography sx={{ fontSize: "0.875rem", color: TOKENS.textSecondary }}>
                {tr(
                  "No live sensor channels match the current filter.",
                  "Không có kênh cảm biến nào khớp bộ lọc hiện tại."
                )}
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
                    whiteSpace: "nowrap",
                  },
                  "& tbody tr:last-of-type td": { borderBottom: "none" },
                  "& tbody tr:hover": { backgroundColor: TOKENS.bgHover },
                }}
              >
                <thead>
                  <tr>
                    <th>{tr("Sensor", "Cảm biến")}</th>
                    <th>{tr("Parameter", "Thông số")}</th>
                    <th>Node</th>
                    <th>Port</th>
                    <th style={{ textAlign: "right" }}>{tr("Live Value", "Giá trị Live")}</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((item) => {
                    const rowMacUpper = String(item.nodeId || "").trim().toUpperCase();
                    const isPlotted =
                      activeChartTarget &&
                      activeChartTarget.nodeMac === rowMacUpper &&
                      activeChartTarget.sensor === item.sensorDbName &&
                      activeChartTarget.field === item.fieldKey;
                    return (
                      <tr
                        key={item.rowId}
                        onClick={() => {
                          if (item.sensorDbName && item.fieldKey) {
                            setSelectedChartTarget({
                              nodeMac: rowMacUpper,
                              sensor: item.sensorDbName,
                              field: item.fieldKey,
                            });
                          }
                        }}
                        style={{
                          cursor: item.sensorDbName && item.fieldKey ? "pointer" : "default",
                          backgroundColor: isPlotted ? "rgba(56, 189, 248, 0.1)" : undefined,
                        }}
                      >
                        <td style={{ fontWeight: 600 }}>
                          {item.name}
                          {isPlotted && (
                            <Box
                              component="span"
                              sx={{
                                ...statusBadgeSx("info"),
                                ml: 1,
                                py: 0.1,
                                px: 0.7,
                                fontSize: "0.65rem",
                              }}
                            >
                              LIVE
                            </Box>
                          )}
                        </td>
                        <td style={{ color: TOKENS.textSecondary }}>{item.parameter}</td>
                        <td style={{ fontFamily: TOKENS.fontMono }}>
                          <NavLink
                            to={`/nodes/${encodeURIComponent(item.nodeId)}`}
                            onClick={(e) => e.stopPropagation()}
                            style={{ color: TOKENS.accent, textDecoration: "none" }}
                          >
                            {item.nodeId}
                          </NavLink>
                          {item.meshLevel != null && (
                            <span style={{ color: TOKENS.textMuted, marginLeft: 8, fontSize: "0.75rem" }}>
                              {item.meshLevel === 255 ? "Wi-Fi" : `L${item.meshLevel}`}
                            </span>
                          )}
                        </td>
                        <td style={{ fontFamily: TOKENS.fontMono, color: TOKENS.textSecondary }}>
                          {item.port != null ? `P${item.port}` : "—"}
                        </td>
                        <td style={{ textAlign: "right", fontWeight: 600, fontFamily: TOKENS.fontMono, ...tabularSx }}>
                          {Number.isFinite(item.value) ? item.value.toFixed(3) : String(item.value)}
                          {item.unit ? <span style={{ color: TOKENS.textSecondary, marginLeft: 4 }}>{item.unit}</span> : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </Box>
            </Box>
          )}
        </Box>
      </Box>

      {/* Stress Test View (kept mounted so active recordings continue seamlessly across tab switches) */}
      <Box sx={{ display: activeTab === "stress" ? "block" : "none" }}>
        <StressTestSection
          nodes={stressNodes}
          wsConnected={wsOpen}
          sendMessage={sendMessage}
          subscribeBurst={subscribeBurst}
          nodeFreqStates={nodeFreqStates}
          onActiveCountChange={setActiveStressCount}
        />
      </Box>
    </DashboardLayout>
  );
}

export default Sensors;
