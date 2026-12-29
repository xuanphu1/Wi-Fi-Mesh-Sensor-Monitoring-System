import { useEffect, useMemo, useState } from "react";
import { NavLink } from "react-router-dom";
import Box from "@mui/material/Box";
import Grid from "@mui/material/Grid";
import Typography from "@mui/material/Typography";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
import TextField from "@mui/material/TextField";
import InputAdornment from "@mui/material/InputAdornment";
import Checkbox from "@mui/material/Checkbox";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogTitle from "@mui/material/DialogTitle";
import DialogContent from "@mui/material/DialogContent";
import DialogActions from "@mui/material/DialogActions";
import IconButton from "@mui/material/IconButton";
import {
  IoSearchOutline,
  IoChevronForwardOutline,
  IoTrashOutline,
  IoCloseOutline,
  IoLockClosedOutline,
  IoLockOpenOutline,
  IoRefreshOutline,
  IoRadioOutline,
  IoLinkOutline,
} from "react-icons/io5";

import DashboardLayout from "examples/LayoutContainers/DashboardLayout";
import DashboardNavbar from "examples/Navbars/DashboardNavbar";
import Table from "examples/Tables/Table";
import { useMeshNodesFromWebSocket } from "hooks/useMeshNodesFromWebSocket";
import { useLanguage } from "context/language";
import {
  TOKENS,
  panelSx,
  monoSx,
  tabularSx,
  statusBadgeSx,
  sectionTitleSx,
  filterInputSx,
  selectMenuProps,
  dialogPaperSx,
  primaryBtnSx,
  secondaryBtnSx,
  dangerBtnSx,
  wellSx,
} from "assets/theme/surfaceStyles";

function Nodes() {
  const { tr } = useLanguage();
  const [status, setStatus] = useState("all");
  const [q, setQ] = useState("");
  const [selectedMacs, setSelectedMacs] = useState([]);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [pairGwId, setPairGwId] = useState("");
  const [pairFeedback, setPairFeedback] = useState("");
  const [pairNowMs, setPairNowMs] = useState(Date.now());

  const {
    connected = false,
    nodes = [],
    gateways = [],
    allGateways = [],
    selectedGatewayId = "all",
    setSelectedGatewayId,
    deleteNodes,
    meshPairStates = {},
    sendMessage,
  } = useMeshNodesFromWebSocket();

  const availableGateways = allGateways.length > 0 ? allGateways : gateways;

  const activePairGwId = useMemo(() => {
    if (selectedGatewayId && selectedGatewayId !== "all") return selectedGatewayId;
    if (pairGwId && availableGateways.some((g) => g.gw_id === pairGwId)) return pairGwId;
    const onlineGw = availableGateways.find((g) => g.status === "online");
    return onlineGw?.gw_id || availableGateways[0]?.gw_id || Object.keys(meshPairStates)[0] || "gw-default";
  }, [selectedGatewayId, pairGwId, availableGateways, meshPairStates]);

  const activePairState = meshPairStates[activePairGwId] || null;

  const pairRemainingSec = useMemo(() => {
    if (!activePairState || !activePairState.pairing_open) return 0;
    const baseRem = Number(activePairState.remaining_s || 0);
    const rxMs = Number(activePairState._receivedAtMs || pairNowMs);
    const elapsed = Math.max(0, Math.floor((pairNowMs - rxMs) / 1000));
    return Math.max(0, baseRem - elapsed);
  }, [activePairState, pairNowMs]);

  const isPairWindowOpen = Boolean(activePairState?.pairing_open) && pairRemainingSec > 0;

  useEffect(() => {
    if (!activePairState?.pairing_open) return undefined;
    const timer = setInterval(() => setPairNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [activePairState?.pairing_open]);

  useEffect(() => {
    if (!connected || !sendMessage || !activePairGwId) return;
    sendMessage({
      type: "node_power_cmd",
      command: "mesh_pair_status",
      gw_id: activePairGwId,
    });
  }, [connected, activePairGwId, sendMessage]);

  const handlePairOpenClose = (open) => {
    if (!sendMessage || !activePairGwId) return;
    sendMessage({
      type: "node_power_cmd",
      command: open ? "mesh_pair_open" : "mesh_pair_close",
      gw_id: activePairGwId,
      data: open ? { duration_s: 60 } : {},
    });
    setPairFeedback(
      open
        ? tr("Opened 60s pairing window (auto-accepts OLED Join requests).", "Đã mở cửa ghép đôi 60s (tự nhận Node gửi Join từ OLED).")
        : tr("Pairing window locked.", "Đã khóa cửa ghép đôi.")
    );
  };

  const handlePairRefresh = () => {
    if (!sendMessage || !activePairGwId) return;
    sendMessage({
      type: "node_power_cmd",
      command: "mesh_pair_status",
      gw_id: activePairGwId,
    });
    setPairFeedback(tr("Requested latest nearby unbound nodes...", "Đã yêu cầu Root cập nhật danh sách Node lân cận..."));
  };

  const handlePairBindNode = (nodeMac, nodeName) => {
    if (!sendMessage || !activePairGwId || !nodeMac) return;
    sendMessage({
      type: "node_power_cmd",
      command: "mesh_pair_bind",
      gw_id: activePairGwId,
      data: { node_mac: nodeMac },
    });
    setPairFeedback(
      tr(
        `Sent AES-128+HMAC bind credentials to ${nodeName || nodeMac}. Node will lock & reboot in ~2s.`,
        `Đã gửi khóa AES-128+HMAC tới ${nodeName || nodeMac}. Node sẽ tự khóa vào Gateway này và khởi động lại sau ~2s.`
      )
    );
  };

  const sortedNodes = useMemo(() => {
    let source = [...(nodes || [])];
    if (selectedGatewayId && selectedGatewayId !== "all") {
      source = source.filter((n) => (n.gw_id || "gw-default") === selectedGatewayId);
    }
    source.sort((a, b) => {
      const la = a.meshLevel != null && Number.isFinite(a.meshLevel) ? a.meshLevel : 999;
      const lb = b.meshLevel != null && Number.isFinite(b.meshLevel) ? b.meshLevel : 999;
      if (la !== lb) return la - lb;
      return String(a.id).localeCompare(String(b.id));
    });
    return source;
  }, [nodes, selectedGatewayId]);

  const filtered = useMemo(() => {
    const byStatus =
      status === "all"
        ? sortedNodes
        : sortedNodes.filter((n) => (status === "online" ? n.online : !n.online));
    const query = q.trim().toLowerCase();
    if (!query) return byStatus;
    return byStatus.filter((n) => {
      const fields = [n.id, n.name, n.location, n.type, n.mac, n.ip, n.gw_id];
      return fields.some((f) => String(f || "").toLowerCase().includes(query));
    });
  }, [status, q, sortedNodes]);

  const selectedGatewayObj = useMemo(() => {
    if (!selectedGatewayId || selectedGatewayId === "all") return null;
    return gateways.find((g) => g.gw_id === selectedGatewayId) || null;
  }, [gateways, selectedGatewayId]);

  const allFilteredSelected = filtered.length > 0 && filtered.every((n) => selectedMacs.includes(n.id));
  const someFilteredSelected = filtered.some((n) => selectedMacs.includes(n.id)) && !allFilteredSelected;

  const handleToggleSelectAll = (checked) => {
    if (checked) {
      setSelectedMacs((prev) => Array.from(new Set([...prev, ...filtered.map((n) => n.id)])));
    } else {
      const visibleIds = new Set(filtered.map((n) => n.id));
      setSelectedMacs((prev) => prev.filter((id) => !visibleIds.has(id)));
    }
  };

  const handleToggleSelectOne = (id) => {
    setSelectedMacs((prev) => (prev.includes(id) ? prev.filter((m) => m !== id) : [...prev, id]));
  };

  const handleDeleteConfirmed = async () => {
    if (!confirmDelete || !deleteNodes) return;
    setIsDeleting(true);
    try {
      await deleteNodes(confirmDelete.macs);
      setSelectedMacs((prev) => prev.filter((m) => !confirmDelete.macs.includes(m)));
    } finally {
      setIsDeleting(false);
      setConfirmDelete(null);
    }
  };

  const onlineCount = sortedNodes.filter((n) => n.online).length;

  const columns = useMemo(
    () => [
      { name: "select", label: "", align: "center", width: "40px" },
      { name: "name", label: "Node", align: "left" },
      { name: "mac", label: "IP / MAC", align: "left" },
      { name: "gateway", label: "Gateway", align: "left" },
      { name: "location", label: tr("Location", "Vị trí"), align: "left" },
      { name: "status", label: tr("Status", "Trạng thái"), align: "left" },
      { name: "lastSeen", label: tr("Last Seen", "Gần nhất"), align: "left" },
      { name: "firmware", label: "FW", align: "left" },
      { name: "type", label: "Level", align: "center" },
      { name: "actions", label: tr("Actions", "Thao tác"), align: "right" },
    ],
    [tr]
  );

  const rows = useMemo(
    () =>
      filtered.map((n) => ({
        id: n.id,
        select: (
          <Checkbox
            size="small"
            checked={selectedMacs.includes(n.id)}
            onChange={() => handleToggleSelectOne(n.id)}
            inputProps={{ "aria-label": `Select node ${n.name || n.id}` }}
            sx={{
              color: TOKENS.textMuted,
              "&.Mui-checked": { color: TOKENS.accent },
              p: 0.5,
            }}
          />
        ),
        name: (
          <Typography
            component={NavLink}
            to={`/nodes/${encodeURIComponent(n.id)}`}
            sx={{
              fontSize: "0.8125rem",
              fontWeight: 600,
              color: TOKENS.textPrimary,
              textDecoration: "none",
              "&:hover": { color: TOKENS.accent },
            }}
          >
            {n.name || "Mesh Node"}
          </Typography>
        ),
        mac: (
          <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, ...monoSx }}>
            {n.id}
          </Typography>
        ),
        gateway: (
          <Button
            size="small"
            onClick={() => setSelectedGatewayId && setSelectedGatewayId(n.gw_id || "gw-default")}
            sx={{
              minWidth: 0,
              px: 1,
              py: 0.25,
              fontSize: "0.75rem",
              fontWeight: 500,
              textTransform: "none",
              color: TOKENS.accent,
              backgroundColor: TOKENS.accentTint,
              border: `1px solid ${TOKENS.accentBorder}`,
              borderRadius: "6px",
              ...monoSx,
              "&:hover": { backgroundColor: "rgba(56, 189, 248, 0.20)" },
            }}
          >
            {n.gw_id || "gw-default"}
          </Button>
        ),
        location: (
          <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, maxWidth: 160 }} noWrap title={n.location || ""}>
            {n.location || "—"}
          </Typography>
        ),
        status: (
          <Box component="span" sx={statusBadgeSx(n.online ? "success" : "error")}>
            {n.online ? "Online" : "Offline"}
          </Box>
        ),
        rssi: (
          <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textPrimary, ...monoSx }}>
            {typeof n.rssi === "number" ? `${n.rssi} dBm` : "—"}
          </Typography>
        ),
        lastSeen: (
          <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, whiteSpace: "nowrap", ...monoSx }}>
            {n.lastSeenIso ? new Date(n.lastSeenIso).toLocaleTimeString([], { hour12: false }) : "—"}
          </Typography>
        ),
        firmware: (
          <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, ...monoSx }}>
            {n.firmwareVersion || "—"}
          </Typography>
        ),
        type: (
          <Box
            component="span"
            sx={statusBadgeSx(n.meshLevel === 255 ? "success" : n.meshLevel === 0 || n.meshLevel === 1 ? "info" : "neutral")}
          >
            {n.type || "MESH"}
          </Box>
        ),
        actions: (
          <Box sx={{ display: "inline-flex", alignItems: "center", justifyContent: "flex-end", gap: 0.75 }}>
            <Button
              component={NavLink}
              to={`/nodes/${encodeURIComponent(n.id)}`}
              size="small"
              endIcon={<IoChevronForwardOutline size={13} />}
              sx={{
                minHeight: "34px",
                px: 1.25,
                fontSize: "0.75rem",
                fontWeight: 600,
                textTransform: "none",
                color: TOKENS.accent,
                borderRadius: "6px",
                "&:hover": { backgroundColor: TOKENS.accentTint },
              }}
            >
              {tr("Inspect", "Chi tiết")}
            </Button>
            <IconButton
              size="small"
              aria-label={`Delete node ${n.name || n.id}`}
              onClick={() => setConfirmDelete({ type: "single", macs: [n.id], name: n.name || n.id })}
              sx={{
                width: 36,
                height: 36,
                color: TOKENS.error,
                borderRadius: "6px",
                border: `1px solid ${TOKENS.errorBorder}`,
                "&:hover": { backgroundColor: TOKENS.errorTint },
              }}
            >
              <IoTrashOutline size={15} />
            </IconButton>
          </Box>
        ),
      })),
    [filtered, selectedMacs, setSelectedGatewayId, tr]
  );

  return (
    <DashboardLayout>
      <DashboardNavbar />

      {/* Filter & Scope Bar */}
      <Box sx={{ ...panelSx, mb: 2.5 }}>
        <Grid container spacing={2} alignItems="center">
          <Grid item xs={12} md={6}>
            <TextField
              fullWidth
              size="small"
              label={tr("Search Mesh Nodes", "Tìm kiếm Mesh Node")}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={tr(
                "Filter by name, IP, MAC, location, gateway, or level...",
                "Lọc theo tên, IP, MAC, vị trí, Gateway hoặc Level..."
              )}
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
          <Grid item xs={12} sm={6} md={3}>
            <FormControl fullWidth size="small" sx={filterInputSx}>
              <InputLabel id="nodes-status-label">{tr("Connection Status", "Trạng thái kết nối")}</InputLabel>
              <Select
                labelId="nodes-status-label"
                label={tr("Connection Status", "Trạng thái kết nối")}
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                MenuProps={selectMenuProps}
              >
                <MenuItem value="all">{tr("All Statuses", "Tất cả trạng thái")}</MenuItem>
                <MenuItem value="online">{tr("Online Only", "Chỉ Online")}</MenuItem>
                <MenuItem value="offline">{tr("Offline Only", "Chỉ Offline")}</MenuItem>
              </Select>
            </FormControl>
          </Grid>
          <Grid item xs={12} sm={6} md={3}>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: { xs: "flex-start", md: "flex-end" }, gap: 1 }}>
              <Box component="span" sx={statusBadgeSx("success")}>
                {onlineCount} online
              </Box>
              <Box component="span" sx={statusBadgeSx("neutral")}>
                {sortedNodes.length} {tr("total", "tổng")}
              </Box>
            </Box>
          </Grid>
        </Grid>

        {selectedGatewayObj && (
          <Box
            sx={{
              mt: 1.5,
              pt: 1.5,
              borderTop: `1px solid ${TOKENS.borderSubtle}`,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 1,
            }}
          >
            <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary }}>
              {tr("Filtered by Gateway:", "Đang lọc theo Gateway:")}{" "}
              <strong style={{ color: TOKENS.textPrimary }}>{selectedGatewayObj.name || selectedGatewayObj.gw_id}</strong>{" "}
              <span style={{ fontFamily: TOKENS.fontMono, color: TOKENS.textMuted }}>
                ({selectedGatewayObj.mac || selectedGatewayObj.root_mac || selectedGatewayObj.gw_id})
              </span>
            </Typography>
            <Button
              size="small"
              onClick={() => setSelectedGatewayId && setSelectedGatewayId("all")}
              startIcon={<IoCloseOutline size={14} />}
              sx={secondaryBtnSx}
            >
              {tr("Show All Gateways", "Hiện tất cả Gateway")}
            </Button>
          </Box>
        )}
      </Box>

      {/* 2-Way Mesh Pairing & Gateway Binding Panel */}
      <Box sx={{ ...panelSx, mb: 2.5 }}>
        <Box
          sx={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 1.5,
            mb: 1.5,
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.25, flexWrap: "wrap" }}>
            <IoRadioOutline size={18} color={TOKENS.accent} />
            <Typography component="h2" sx={sectionTitleSx}>
              {tr("Mesh Pairing & Gateway Binding (2-Way)", "Ghép đôi & Khóa Node vào Gateway (Quét 2 chiều)")}
            </Typography>
            <Box component="span" sx={statusBadgeSx(isPairWindowOpen ? "warning" : "neutral")}>
              {isPairWindowOpen
                ? tr(`Pairing Open (${pairRemainingSec}s)`, `Đang mở ghép đôi (${pairRemainingSec}s)`)
                : tr("Locked", "Đã khóa cửa")}
            </Box>
          </Box>

          <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
            {availableGateways.length > 1 && selectedGatewayId === "all" && (
              <FormControl size="small" sx={{ ...filterInputSx, minWidth: 165 }}>
                <InputLabel id="pair-gw-select-label">Gateway</InputLabel>
                <Select
                  labelId="pair-gw-select-label"
                  label="Gateway"
                  value={activePairGwId}
                  onChange={(e) => setPairGwId(e.target.value)}
                  MenuProps={selectMenuProps}
                >
                  {availableGateways.map((g) => (
                    <MenuItem key={g.gw_id} value={g.gw_id}>
                      {g.name || g.gw_id}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            )}

            <Button
              size="small"
              disabled={!connected}
              onClick={() => handlePairOpenClose(!isPairWindowOpen)}
              startIcon={isPairWindowOpen ? <IoLockClosedOutline size={14} /> : <IoLockOpenOutline size={14} />}
              sx={isPairWindowOpen ? dangerBtnSx : primaryBtnSx}
            >
              {isPairWindowOpen
                ? tr("Lock Now", "Khóa cửa ngay")
                : tr("Open Pairing 60s", "Mở ghép đôi 60s")}
            </Button>

            <Button
              size="small"
              disabled={!connected}
              onClick={handlePairRefresh}
              startIcon={<IoRefreshOutline size={14} />}
              sx={secondaryBtnSx}
            >
              {tr("Refresh", "Làm mới")}
            </Button>
          </Box>
        </Box>

        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 2, mb: 1.5, fontSize: "0.8125rem", color: TOKENS.textSecondary }}>
          <span>
            Gateway: <strong style={{ color: TOKENS.textPrimary, fontFamily: TOKENS.fontMono }}>{activePairGwId}</strong>
          </span>
          <span>
            Mesh SSID:{" "}
            <strong style={{ color: TOKENS.accent, fontFamily: TOKENS.fontMono }}>
              {activePairState?.ssid || "—"}
            </strong>
          </span>
          <span>
            Mesh ID:{" "}
            <strong style={{ color: TOKENS.textPrimary, fontFamily: TOKENS.fontMono }}>
              {activePairState?.mesh_id != null ? `0x${Number(activePairState.mesh_id).toString(16).toUpperCase().padStart(2, "0")}` : "—"}
            </strong>
          </span>
          <span>
            Channel:{" "}
            <strong style={{ color: TOKENS.textPrimary, fontFamily: TOKENS.fontMono }}>
              {activePairState?.channel || "—"}
            </strong>
          </span>
        </Box>

        {pairFeedback && (
          <Typography sx={{ fontSize: "0.75rem", color: TOKENS.accent, mb: 1.25 }}>
            {pairFeedback}
          </Typography>
        )}

        {Array.isArray(activePairState?.nearby) && activePairState.nearby.length > 0 ? (
          <Grid container spacing={1.5}>
            {activePairState.nearby.map((nb) => (
              <Grid item xs={12} sm={6} md={4} key={nb.mac}>
                <Box
                  sx={{
                    ...wellSx,
                    p: 1.5,
                    display: "flex",
                    flexDirection: "column",
                    gap: 1,
                    borderColor: nb.join_req ? TOKENS.warning : TOKENS.borderDefault,
                  }}
                >
                  <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 1 }}>
                    <Typography sx={{ fontSize: "0.8125rem", fontWeight: 700, color: TOKENS.textPrimary, ...monoSx }}>
                      {nb.name || "UNBOUND_NODE"}
                    </Typography>
                    {nb.join_req ? (
                      <Box component="span" sx={statusBadgeSx("warning")}>
                        {tr("OLED Join Req", "Yêu cầu từ OLED")}
                      </Box>
                    ) : (
                      <Box component="span" sx={statusBadgeSx("info")}>
                        Unbound
                      </Box>
                    )}
                  </Box>
                  <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, ...monoSx }}>
                    {nb.mac} · {nb.rssi} dBm · {nb.bat ?? 0}% · v{nb.fw || "0.0.0"}
                  </Typography>
                  <Button
                    size="small"
                    disabled={!connected}
                    onClick={() => handlePairBindNode(nb.mac, nb.name)}
                    startIcon={<IoLinkOutline size={14} />}
                    sx={{ ...primaryBtnSx, alignSelf: "flex-start" }}
                  >
                    {tr("Claim & Lock", "Nhận & Khóa")}
                  </Button>
                </Box>
              </Grid>
            ))}
          </Grid>
        ) : (
          <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textMuted }}>
            {tr(
              "No unbound nodes detected nearby. Unbound nodes broadcast ESP-NOW every 2.5s, or select NetworkCfg -> Scan Gateways on a Node OLED.",
              "Chưa phát hiện Node chưa gán nào trong phạm vi. Node mới (chưa khóa) tự quảng bá ESP-NOW mỗi 2.5s, hoặc vào NetworkCfg -> Scan Gateways trên OLED Node."
            )}
          </Typography>
        )}
      </Box>

      {/* Main Nodes Table Panel */}
      <Box sx={panelSx}>
        <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 1.5, mb: 2 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
            <Typography component="h2" sx={sectionTitleSx}>
              {tr("Registered Nodes", "Danh sách Node đã đăng ký")}
            </Typography>
            <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, ...tabularSx }}>
              {tr(`Showing ${filtered.length} of ${sortedNodes.length}`, `Hiển thị ${filtered.length} / ${sortedNodes.length}`)}
            </Typography>
          </Box>

          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
            {filtered.length > 0 && (
              <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.5 }}>
                <Checkbox
                  size="small"
                  checked={allFilteredSelected}
                  indeterminate={someFilteredSelected}
                  onChange={(e) => handleToggleSelectAll(e.target.checked)}
                  inputProps={{ "aria-label": tr("Select all visible nodes", "Chọn tất cả Node đang hiển thị") }}
                  sx={{ color: TOKENS.textMuted, "&.Mui-checked, &.MuiCheckbox-indeterminate": { color: TOKENS.accent }, p: 0.5 }}
                />
                <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>
                  {tr("Select all", "Chọn tất cả")} ({filtered.length})
                </Typography>
              </Box>
            )}

            {selectedMacs.length > 0 && (
              <Button
                size="small"
                onClick={() => setConfirmDelete({ type: "batch", macs: selectedMacs })}
                startIcon={<IoTrashOutline size={14} />}
                sx={dangerBtnSx}
              >
                {tr("Delete Selected", "Xóa đã chọn")} ({selectedMacs.length})
              </Button>
            )}
          </Box>
        </Box>

        {filtered.length === 0 ? (
          <Box sx={{ py: 5, textAlign: "center", border: `1px dashed ${TOKENS.borderDefault}`, borderRadius: "8px" }}>
            <Typography sx={{ fontSize: "0.9375rem", fontWeight: 600, color: TOKENS.textPrimary }}>
              {tr("No Matching Mesh Nodes", "Không tìm thấy Mesh Node phù hợp")}
            </Typography>
            <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, mt: 0.5 }}>
              {selectedGatewayObj
                ? tr(
                    `Gateway "${selectedGatewayObj.name || selectedGatewayObj.gw_id}" currently has no nodes matching this filter.`,
                    `Gateway "${selectedGatewayObj.name || selectedGatewayObj.gw_id}" hiện không có Node nào khớp bộ lọc.`
                  )
                : tr(
                    "Adjust your search query or status filter, or wait for mesh nodes to connect.",
                    "Thử thay đổi từ khóa tìm kiếm, bộ lọc trạng thái hoặc chờ Node kết nối."
                  )}
            </Typography>
            {selectedGatewayId !== "all" && (
              <Button
                size="small"
                onClick={() => setSelectedGatewayId && setSelectedGatewayId("all")}
                sx={{ ...secondaryBtnSx, mt: 2 }}
              >
                {tr("Show All Gateways", "Hiện tất cả Gateway")}
              </Button>
            )}
          </Box>
        ) : (
          <Table columns={columns} rows={rows} />
        )}
      </Box>

      {/* Delete Nodes Confirmation Dialog */}
      <Dialog
        open={Boolean(confirmDelete)}
        onClose={() => setConfirmDelete(null)}
        PaperProps={{ sx: { ...dialogPaperSx, width: "100%", maxWidth: 420 } }}
      >
        <DialogTitle sx={{ fontSize: "1rem", fontWeight: 600, color: TOKENS.error }}>
          {tr(`Delete Mesh Node${confirmDelete?.type === "batch" ? "s" : ""}`, "Xóa Mesh Node")}
        </DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: "0.875rem", color: TOKENS.textPrimary }}>
            {confirmDelete?.type === "batch"
              ? tr(
                  `Permanently delete ${confirmDelete?.macs?.length} selected node(s) from the registry?`,
                  `Xóa vĩnh viễn ${confirmDelete?.macs?.length} Node đã chọn khỏi hệ thống?`
                )
              : tr(
                  `Permanently delete node "${confirmDelete?.name || confirmDelete?.macs?.[0]}" (${confirmDelete?.macs?.[0]})?`,
                  `Xóa vĩnh viễn Node "${confirmDelete?.name || confirmDelete?.macs?.[0]}" (${confirmDelete?.macs?.[0]})?`
                )}
          </Typography>
          <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, mt: 1 }}>
            {tr(
              "Historical telemetry snapshots associated with these node(s) will also be removed from the database.",
              "Dữ liệu lịch sử của các Node này cũng sẽ bị xóa khỏi cơ sở dữ liệu."
            )}
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setConfirmDelete(null)} sx={secondaryBtnSx}>
            {tr("Cancel", "Hủy")}
          </Button>
          <Button disabled={isDeleting} onClick={handleDeleteConfirmed} sx={dangerBtnSx}>
            {isDeleting ? tr("Deleting...", "Đang xóa...") : tr("Confirm Delete", "Xác nhận xóa")}
          </Button>
        </DialogActions>
      </Dialog>
    </DashboardLayout>
  );
}

export default Nodes;
