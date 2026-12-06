import React, { useMemo, useState, useEffect, useCallback, useRef } from "react";
import Grid from "@mui/material/Grid";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import Button from "@mui/material/Button";
import TextField from "@mui/material/TextField";
import MenuItem from "@mui/material/MenuItem";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import Select from "@mui/material/Select";
import LinearProgress from "@mui/material/LinearProgress";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import IconButton from "@mui/material/IconButton";
import Dialog from "@mui/material/Dialog";
import DialogTitle from "@mui/material/DialogTitle";
import DialogContent from "@mui/material/DialogContent";
import DialogActions from "@mui/material/DialogActions";
import {
  IoCloudUploadOutline,
  IoRefreshOutline,
  IoTrashOutline,
  IoSendOutline,
  IoCloseOutline,
  IoArrowForwardOutline,
} from "react-icons/io5";

import DashboardLayout from "examples/LayoutContainers/DashboardLayout";
import DashboardNavbar from "examples/Navbars/DashboardNavbar";
import { useDashboardRealtime } from "hooks/useDashboardRealtime";
import { useLanguage } from "context/language";
import { getHttpUrl, getWebSocketUrl } from "utils/wsConfig";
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

function statusTone(st) {
  if (st === "Success" || st === "Completed" || st === "Up to Date") return "success";
  if (st === "Failed") return "error";
  if (st === "Flashing" || st === "Ready to Update") return "warning";
  return "info";
}

function OtaNodes() {
  const { nodes, rootNodes = [] } = useDashboardRealtime();
  const { tr } = useLanguage();
  const httpUrl = getHttpUrl();
  const wsUrl = getWebSocketUrl();

  const otaTimeoutRef = useRef(null);
  const autoDismissTimerRef = useRef(null);
  const currentJobIdRef = useRef("");

  const [selectedFile, setSelectedFile] = useState(null);
  const [uploadVersion, setUploadVersion] = useState("");
  const [channel, setChannel] = useState("stable");
  const [notes, setNotes] = useState("");
  const [uploadingFw, setUploadingFw] = useState(false);
  const [uploadMsg, setUploadMsg] = useState("");
  const [uploadError, setUploadError] = useState("");

  const [targetScope, setTargetScope] = useState("all");
  const [selectedFirmwareId, setSelectedFirmwareId] = useState("");
  const [isUpdating, setIsUpdating] = useState(false);
  const [jobSummary, setJobSummary] = useState("");
  const [autoRetry, setAutoRetry] = useState(true);
  const [confirmFotaOpen, setConfirmFotaOpen] = useState(false);
  const [confirmDeleteFw, setConfirmDeleteFw] = useState(null);

  const [liveOta, setLiveOta] = useState({
    active: false,
    jobId: "",
    targetDetail: "all",
    status: "Initiating",
    percent: 0,
    bytes_read: 0,
    total_bytes: 0,
    running_partition: "",
    target_partition: "",
    message: "",
  });

  const [firmwares, setFirmwares] = useState([]);
  const [historyJobs, setHistoryJobs] = useState([]);
  const [nodeProgressMap, setNodeProgressMap] = useState({});

  const loadFirmwares = useCallback(async () => {
    try {
      const res = await fetch(`${httpUrl}/api/ota/firmwares`);
      const data = await res.json();
      if (Array.isArray(data.firmwares)) {
        const nodeFws = data.firmwares.filter((f) => f.targetType === "node" || f.targetType === "root");
        setFirmwares(nodeFws);
        if (nodeFws.length > 0 && !selectedFirmwareId) {
          setSelectedFirmwareId(nodeFws[0].id);
        }
      }
    } catch (err) {
      console.error("[ota] Failed to load firmwares:", err.message);
    }
  }, [httpUrl, selectedFirmwareId]);

  const loadJobs = useCallback(async () => {
    try {
      const res = await fetch(`${httpUrl}/api/ota/jobs?limit=50`);
      const data = await res.json();
      if (Array.isArray(data.jobs)) {
        setHistoryJobs(data.jobs.filter((j) => j.targetType === "node" || j.targetType === "root" || j.targetType === "all"));
      }
    } catch (err) {
      console.error("[ota] Failed to load jobs:", err.message);
    }
  }, [httpUrl]);

  useEffect(() => {
    loadFirmwares();
    loadJobs();
    const interval = setInterval(loadJobs, 5000);
    return () => clearInterval(interval);
  }, [loadFirmwares, loadJobs]);

  useEffect(() => {
    return () => {
      if (otaTimeoutRef.current) clearTimeout(otaTimeoutRef.current);
      if (autoDismissTimerRef.current) clearTimeout(autoDismissTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!wsUrl) return undefined;
    let ws;
    try {
      ws = new WebSocket(wsUrl);
      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          const activeJobId = currentJobIdRef.current;
          if (
            msg.type === "ota_progress" &&
            (msg.target === "node" ||
              msg.target === "root" ||
              msg.targetType === "node" ||
              (activeJobId && msg.jobId === activeJobId))
          ) {
            const detail = msg.targetDetail || msg.targetMac || "all";
            const progress = Number(msg.progress ?? msg.percent ?? 0);
            const status = msg.status || "Downloading";
            const bytesRead = Number(msg.bytes_read ?? 0);
            const totalBytes = Number(msg.total_bytes ?? 0);
            const message =
              msg.message || (status === "Success" ? "Mesh FOTA completed." : "Distributing image across mesh...");

            if (status === "Downloading" || status === "Flashing" || status === "Success" || bytesRead > 0 || progress > 5) {
              if (otaTimeoutRef.current) {
                clearTimeout(otaTimeoutRef.current);
                otaTimeoutRef.current = null;
              }
            }

            setLiveOta({
              active: true,
              jobId: msg.jobId || activeJobId,
              targetDetail: detail,
              status,
              percent: progress,
              bytes_read: bytesRead,
              total_bytes: totalBytes,
              running_partition: msg.running_partition || "",
              target_partition: msg.target_partition || "",
              message,
            });

            setNodeProgressMap((prev) => ({
              ...prev,
              [detail]: { progress, status },
            }));

            if (progress === 100 || status === "Completed" || status === "Success") {
              setIsUpdating(false);
              setJobSummary("Mesh FOTA completed successfully.");
              loadJobs();
              if (autoDismissTimerRef.current) clearTimeout(autoDismissTimerRef.current);
              autoDismissTimerRef.current = setTimeout(() => {
                setLiveOta((prev) => ({ ...prev, active: false }));
              }, 7000);
            } else if (status === "Failed") {
              setIsUpdating(false);
              setJobSummary(`Mesh FOTA failed: ${msg.errorMsg || message}`);
              loadJobs();
            }
          }
        } catch {}
      };
    } catch {}
    return () => {
      if (ws) ws.close();
    };
  }, [wsUrl, loadJobs]);

  const activeNodes = useMemo(() => {
    const sensorList = Array.isArray(nodes) ? nodes : [];
    const rootList = Array.isArray(rootNodes) ? rootNodes : [];
    const seen = new Set();
    const raw = [];
    [...rootList, ...sensorList].forEach((n) => {
      const id = String(n.mac || n.id || "").toUpperCase();
      if (!id || seen.has(id)) return;
      seen.add(id);
      raw.push(n);
    });
    const selectedFw = firmwares.find((f) => f.id === Number(selectedFirmwareId));
    const rootNode = raw.find((n) => Number(n.meshLevel) === 0 || Number(n.meshLevel) === 1);
    const rootActiveVer =
      rootNode?.firmwareVersion && rootNode.firmwareVersion !== "0.0.0"
        ? String(rootNode.firmwareVersion).startsWith("v")
          ? String(rootNode.firmwareVersion)
          : `v${rootNode.firmwareVersion}`
        : selectedFw
        ? `v${selectedFw.version}`
        : firmwares.length > 0
        ? `v${firmwares[0].version}`
        : "v0.0.1";

    const targetVerStr =
      targetScope === "root"
        ? selectedFw
          ? `v${selectedFw.version}`
          : firmwares.length > 0
          ? `v${firmwares[0].version}`
          : "—"
        : rootActiveVer;

    const lookupProgress = (macStr, levelNum) => {
      const normMac = String(macStr || "").toUpperCase();
      for (const [k, v] of Object.entries(nodeProgressMap)) {
        if (String(k).toUpperCase() === normMac) return v;
      }
      if (nodeProgressMap[`level:${levelNum}`]) return nodeProgressMap[`level:${levelNum}`];
      if ((levelNum === 0 || levelNum === 1) && nodeProgressMap.root) return nodeProgressMap.root;
      if (levelNum >= 2 && nodeProgressMap.leaf) return nodeProgressMap.leaf;
      if (nodeProgressMap.all) return nodeProgressMap.all;
      if (nodeProgressMap.broadcast) return nodeProgressMap.broadcast;
      return null;
    };

    return raw.map((n, idx) => {
      const mac = n.mac || n.staMac || n.staIpv4 || n.id || `NODE-${idx + 1}`;
      const level = Number(n.meshLevel ?? (idx === 0 ? 1 : 2));
      const prg = lookupProgress(mac, level);
      const rawVer = n.firmwareVersion || n.rawPayload?.ver || n.version;
      const currentVersion =
        rawVer && rawVer !== "0.0.0"
          ? String(rawVer).startsWith("v")
            ? String(rawVer)
            : `v${rawVer}`
          : n.schemaVersion
          ? `v0.0.${n.schemaVersion}`
          : "v0.0.1";
      const isUpToDate = targetVerStr !== "—" && currentVersion === targetVerStr;

      let status = "Ready";
      if (prg) status = prg.status || "In progress";
      else if (isUpToDate) status = "Up to Date";
      else if (targetVerStr !== "—") status = "Ready to Update";

      const shortMac = mac && mac.length >= 5 ? mac.slice(-5) : mac;
      const displayName =
        level === 0 || level === 1 ? `Root Node (${shortMac})` : `Mesh Node L${level} (${shortMac})`;

      return {
        mac,
        name: displayName,
        level,
        currentVersion,
        targetVersion: targetVerStr,
        progress: prg?.progress ?? 0,
        status,
      };
    });
  }, [nodes, rootNodes, nodeProgressMap, firmwares, selectedFirmwareId, targetScope]);

  const handleUploadFirmware = async () => {
    if (!selectedFile) {
      setUploadError("Please select a .bin firmware binary file.");
      return;
    }
    if (!uploadVersion.trim()) {
      setUploadError("Firmware version is required (e.g., 1.0.1).");
      return;
    }
    setUploadingFw(true);
    setUploadMsg("Uploading binary to SQLite storage...");
    setUploadError("");
    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      formData.append("targetType", "node");
      formData.append("version", uploadVersion.trim());
      formData.append("channel", channel);
      formData.append("notes", notes.trim());

      const res = await fetch(`${httpUrl}/api/ota/upload`, { method: "POST", body: formData });
      const data = await res.json();
      if (data.success && data.firmware) {
        setUploadMsg(`Stored firmware image: ${data.firmware.filename}`);
        setSelectedFile(null);
        setUploadVersion("");
        setNotes("");
        await loadFirmwares();
        setSelectedFirmwareId(data.firmware.id);
      } else {
        setUploadError(data.error || "Failed to store binary.");
        setUploadMsg("");
      }
    } catch (err) {
      setUploadError(`Upload failed: ${err.message}`);
      setUploadMsg("");
    } finally {
      setUploadingFw(false);
    }
  };

  const executeStartMeshFota = async () => {
    const isRootTarget = targetScope === "root";
    const selectedFw = firmwares.find((f) => f.id === Number(selectedFirmwareId));
    if (isRootTarget && !selectedFw) return;
    setConfirmFotaOpen(false);

    if (otaTimeoutRef.current) {
      clearTimeout(otaTimeoutRef.current);
      otaTimeoutRef.current = null;
    }
    if (autoDismissTimerRef.current) clearTimeout(autoDismissTimerRef.current);

    setIsUpdating(true);
    setJobSummary(
      isRootTarget
        ? `Dispatching Root OTA (${selectedFw?.filename})...`
        : `Triggering Root Node to distribute firmware to scope "${targetScope}"...`
    );

    setLiveOta({
      active: true,
      jobId: "",
      targetDetail: targetScope,
      status: "Initiating",
      percent: 5,
      bytes_read: 0,
      total_bytes: isRootTarget ? selectedFw?.fileSize || 0 : 0,
      running_partition: "Detecting",
      target_partition: "Detecting",
      message: isRootTarget
        ? `Dispatching Root OTA command (${selectedFw?.filename})...`
        : `Dispatching Mesh distribution to Root (scope: ${targetScope})...`,
    });

    try {
      const payload = {
        targetType: "node",
        targetDetail: targetScope,
        targetMac: targetScope,
      };
      if (isRootTarget && selectedFw) {
        payload.firmwareId = selectedFw.id;
        payload.version = selectedFw.version;
        payload.filename = selectedFw.filename;
      }

      const res = await fetch(`${httpUrl}/api/ota/trigger`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (data.success && data.job) {
        const jobId = data.job.jobId;
        currentJobIdRef.current = jobId;
        setLiveOta((prev) => ({
          ...prev,
          jobId,
          status: "Dispatched",
          message: `Job ${jobId} dispatched. Waiting for device response (10s watchdog)...`,
        }));
        setJobSummary(`FOTA job initiated (${jobId}). Waiting for hardware confirmation...`);
        loadJobs();

        otaTimeoutRef.current = setTimeout(async () => {
          setIsUpdating(false);
          setLiveOta((prev) =>
            prev.status === "Dispatched" || prev.status === "Initiating"
              ? {
                  ...prev,
                  status: "Failed",
                  percent: 0,
                  message: "Timeout: No OTA response from Mesh Nodes / Root within 10 seconds.",
                }
              : prev
          );
          setJobSummary("Failed: Watchdog timeout after 10 seconds with no mesh response.");
          try {
            await fetch(`${httpUrl}/api/ota/jobs/${jobId}/status`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                status: "Failed",
                progress: 0,
                summary: "Failed: Mesh Nodes response timeout after 10s",
                errorMsg: "Timeout: No OTA progress received from Mesh Nodes within 10 seconds",
              }),
            });
            loadJobs();
          } catch {}
        }, 10000);
      } else {
        setIsUpdating(false);
        setLiveOta((prev) => ({ ...prev, status: "Failed", message: `Trigger failed: ${data.error || "Unknown error"}` }));
        setJobSummary(`Trigger error: ${data.error || "Unknown"}`);
      }
    } catch (err) {
      setIsUpdating(false);
      setLiveOta((prev) => ({ ...prev, status: "Failed", message: `Error: ${err.message}` }));
      setJobSummary(`Error: ${err.message}`);
    }
  };

  const handleConfirmDeleteFirmware = async () => {
    if (!confirmDeleteFw) return;
    try {
      await fetch(`${httpUrl}/api/ota/firmwares/${confirmDeleteFw.id}`, { method: "DELETE" });
      if (Number(selectedFirmwareId) === confirmDeleteFw.id) setSelectedFirmwareId("");
      await loadFirmwares();
    } catch {} finally {
      setConfirmDeleteFw(null);
    }
  };

  const selectedFirmwareObj = firmwares.find((f) => f.id === Number(selectedFirmwareId));

  return (
    <DashboardLayout>
      <DashboardNavbar />

      {/* Top Summary Strip */}
      <Grid container spacing={2} mb={2.5}>
        <Grid item xs={6} xl={3}>
          <Box sx={panelSx}>
            <Typography sx={labelCapsSx}>Active Mesh Nodes</Typography>
            <Typography sx={{ fontSize: "1.375rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.75, ...tabularSx }}>
              {activeNodes.length}
            </Typography>
          </Box>
        </Grid>
        <Grid item xs={6} xl={3}>
          <Box sx={panelSx}>
            <Typography sx={labelCapsSx}>Stored Node Binaries</Typography>
            <Typography sx={{ fontSize: "1.375rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.75, ...tabularSx }}>
              {firmwares.length}
            </Typography>
          </Box>
        </Grid>
        <Grid item xs={6} xl={3}>
          <Box sx={panelSx}>
            <Typography sx={labelCapsSx}>Selected Build</Typography>
            <Typography sx={{ fontSize: "1.375rem", fontWeight: 600, color: TOKENS.accent, mt: 0.75, ...monoSx }}>
              {selectedFirmwareObj ? `v${selectedFirmwareObj.version}` : firmwares.length > 0 ? `v${firmwares[0].version}` : "None"}
            </Typography>
          </Box>
        </Grid>
        <Grid item xs={6} xl={3}>
          <Box sx={panelSx}>
            <Typography sx={labelCapsSx}>Distribution Mode</Typography>
            <Typography sx={{ fontSize: "1.125rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.75 }}>
              Multi-Hop Mesh FOTA
            </Typography>
          </Box>
        </Grid>
      </Grid>

      {/* Operations + Repository */}
      <Grid container spacing={2.5} mb={2.5} alignItems="stretch">
        <Grid item xs={12} lg={7}>
          <Box sx={{ ...panelSx, height: "100%", display: "flex", flexDirection: "column", gap: 2.5 }}>
            <Box>
              <Typography component="h2" sx={sectionTitleSx}>
                Mesh Node / Root FOTA Operations
              </Typography>
              <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, mt: 0.25 }}>
                Upload Root/Node binaries to SQLite or trigger hop-by-hop mesh firmware distribution from Root.
              </Typography>
            </Box>

            {/* Step 1: Upload */}
            <Box sx={wellSx}>
              <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textPrimary, mb: 1.5 }}>
                1. Upload Node / Root Firmware Binary (.bin)
              </Typography>

              <Box
                component="label"
                sx={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 0.5,
                  width: "100%",
                  border: `1px dashed ${TOKENS.borderStrong}`,
                  borderRadius: "8px",
                  p: 2.5,
                  textAlign: "center",
                  backgroundColor: TOKENS.bgSurface,
                  cursor: "pointer",
                  transition: "border-color 150ms ease",
                  "&:hover": { borderColor: TOKENS.accent },
                }}
              >
                <input
                  type="file"
                  accept=".bin"
                  hidden
                  onChange={(e) => {
                    if (e.target.files && e.target.files[0]) {
                      setSelectedFile(e.target.files[0]);
                      setUploadMsg("");
                      setUploadError("");
                    }
                  }}
                />
                <IoCloudUploadOutline size={24} color={TOKENS.accent} />
                <Typography sx={{ fontSize: "0.875rem", fontWeight: 600, color: TOKENS.textPrimary }}>
                  {selectedFile ? selectedFile.name : tr("Choose Node / Root .bin file", "Chọn file .bin cho Node / Root")}
                </Typography>
                <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, ...monoSx }}>
                  {selectedFile
                    ? `${(selectedFile.size / (1024 * 1024)).toFixed(2)} MB`
                    : tr("Stored in SQLite BLOB repository", "Lưu trữ trong kho SQLite BLOB")}
                </Typography>
              </Box>

              <Grid container spacing={1.5} mt={1}>
                <Grid item xs={12} sm={6}>
                  <TextField
                    fullWidth
                    size="small"
                    required
                    label={tr("Firmware Version", "Phiên bản Firmware")}
                    placeholder={tr("e.g., 1.0.2", "VD: 1.0.2")}
                    value={uploadVersion}
                    onChange={(e) => setUploadVersion(e.target.value)}
                    sx={filterInputSx}
                  />
                </Grid>
                <Grid item xs={12} sm={6}>
                  <FormControl fullWidth size="small" sx={filterInputSx}>
                    <InputLabel id="node-ota-channel-label">{tr("Release Channel", "Kênh phát hành")}</InputLabel>
                    <Select
                      labelId="node-ota-channel-label"
                      label={tr("Release Channel", "Kênh phát hành")}
                      value={channel}
                      onChange={(e) => setChannel(e.target.value)}
                      MenuProps={selectMenuProps}
                    >
                      <MenuItem value="stable">Stable</MenuItem>
                      <MenuItem value="beta">Beta / Testing</MenuItem>
                      <MenuItem value="dev">Development</MenuItem>
                    </Select>
                  </FormControl>
                </Grid>
                <Grid item xs={12}>
                  <TextField
                    fullWidth
                    size="small"
                    label={tr("Release Notes (Optional)", "Ghi chú phiên bản (Tùy chọn)")}
                    placeholder={tr("Summary of changes in this mesh build...", "Tóm tắt thay đổi của bản build Mesh này...")}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    sx={filterInputSx}
                  />
                </Grid>
              </Grid>

              {uploadError && (
                <Typography sx={{ fontSize: "0.75rem", color: TOKENS.error, mt: 1.5, fontWeight: 500 }}>
                  {uploadError}
                </Typography>
              )}
              {uploadMsg && (
                <Typography sx={{ fontSize: "0.75rem", color: TOKENS.success, mt: 1.5, fontWeight: 500 }}>
                  {uploadMsg}
                </Typography>
              )}

              <Box sx={{ display: "flex", justifyContent: "flex-end", mt: 2 }}>
                <Button
                  variant="contained"
                  disabled={uploadingFw || !selectedFile}
                  onClick={handleUploadFirmware}
                  startIcon={<IoCloudUploadOutline size={16} />}
                  sx={secondaryBtnSx}
                >
                  {uploadingFw ? tr("Uploading...", "Đang tải lên...") : tr("Upload & Store Binary", "Tải lên & Lưu trữ")}
                </Button>
              </Box>
            </Box>

            {/* Step 2: Target Scope & Trigger */}
            <Box sx={{ ...wellSx, flex: 1, display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 2 }}>
              <Box>
                <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textPrimary, mb: 1.5 }}>
                  {tr("2. Target Scope & Dispatch FOTA", "2. Phạm vi mục tiêu & Gửi lệnh FOTA")}
                </Typography>

                <Grid container spacing={1.5}>
                  <Grid item xs={12} sm={targetScope === "root" ? 6 : 12}>
                    <FormControl fullWidth size="small" sx={filterInputSx}>
                      <InputLabel id="fota-scope-label">{tr("Target Scope", "Phạm vi mục tiêu")}</InputLabel>
                      <Select
                        labelId="fota-scope-label"
                        label={tr("Target Scope", "Phạm vi mục tiêu")}
                        value={targetScope}
                        onChange={(e) => setTargetScope(e.target.value)}
                        MenuProps={selectMenuProps}
                      >
                        <MenuItem value="all">{tr("All Mesh Nodes (Broadcast)", "Tất cả Mesh Node (Broadcast)")}</MenuItem>
                        <MenuItem value="root">{tr("Root Node Only (Level 0 · HTTP Download)", "Chỉ Root Node (Level 0 · Tải qua HTTP)")}</MenuItem>
                        <MenuItem value="leaf">{tr("All Leaf Nodes (Level >= 1)", "Tất cả Node con (Level >= 1)")}</MenuItem>
                        <MenuItem value="level:1">{tr("Level 1 Nodes Only", "Chỉ Node Level 1")}</MenuItem>
                        <MenuItem value="level:2">{tr("Level 2 Nodes Only", "Chỉ Node Level 2")}</MenuItem>
                        <MenuItem value="level:3">{tr("Level 3 Nodes Only", "Chỉ Node Level 3")}</MenuItem>
                        {activeNodes.map((n) => (
                          <MenuItem key={n.mac} value={n.mac}>
                            {tr("Single Node", "Node đơn lẻ")}: {n.name} ({n.mac})
                          </MenuItem>
                        ))}
                      </Select>
                    </FormControl>
                  </Grid>

                  {targetScope === "root" && (
                    <Grid item xs={12} sm={6}>
                      <FormControl fullWidth size="small" sx={filterInputSx}>
                        <InputLabel id="fota-fw-label">Root Firmware (.bin)</InputLabel>
                        <Select
                          labelId="fota-fw-label"
                          label="Root Firmware (.bin)"
                          value={selectedFirmwareId}
                          onChange={(e) => setSelectedFirmwareId(e.target.value)}
                          MenuProps={selectMenuProps}
                        >
                          {firmwares.length === 0 ? (
                            <MenuItem value="" disabled>
                              No node firmware stored
                            </MenuItem>
                          ) : (
                            firmwares.map((f) => (
                              <MenuItem key={f.id} value={f.id}>
                                {f.filename} (v{f.version})
                              </MenuItem>
                            ))
                          )}
                        </Select>
                      </FormControl>
                    </Grid>
                  )}
                </Grid>

                {targetScope === "root" && selectedFirmwareObj ? (
                  <Box sx={{ mt: 1.5, p: 1.5, borderRadius: "8px", backgroundColor: TOKENS.bgSurface, border: `1px solid ${TOKENS.borderSubtle}` }}>
                    <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textPrimary }}>
                      {selectedFirmwareObj.filename} (v{selectedFirmwareObj.version})
                    </Typography>
                    <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.25, ...monoSx }}>
                      MD5: {selectedFirmwareObj.checksum}
                    </Typography>
                  </Box>
                ) : targetScope !== "root" ? (
                  <Box sx={{ mt: 1.5, p: 1.5, borderRadius: "8px", backgroundColor: TOKENS.bgSurface, border: `1px solid ${TOKENS.borderSubtle}` }}>
                    <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textPrimary }}>
                      Internal Root Mesh Distribution
                    </Typography>
                    <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.5, lineHeight: 1.5 }}>
                      Child nodes receive firmware hop-by-hop directly from the Root node&apos;s active flash partition rather than downloading over HTTP. Target scope:{" "}
                      <strong style={{ color: TOKENS.accent, fontFamily: TOKENS.fontMono }}>{targetScope}</strong>.
                    </Typography>
                  </Box>
                ) : null}

                {liveOta.active && (
                  <Box sx={{ mt: 2, p: 1.75, borderRadius: "8px", backgroundColor: TOKENS.bgSurface, border: `1px solid ${TOKENS.borderStrong}` }}>
                    <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 1, mb: 1 }}>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                        <Box component="span" sx={statusBadgeSx(statusTone(liveOta.status))}>
                          {liveOta.status}
                        </Box>
                        <Box component="span" sx={statusBadgeSx("neutral")}>
                          Scope: {liveOta.targetDetail}
                        </Box>
                        {liveOta.running_partition && liveOta.target_partition && (
                          <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, display: "inline-flex", alignItems: "center", gap: 0.5, ...monoSx }}>
                            {liveOta.running_partition} <IoArrowForwardOutline size={12} /> {liveOta.target_partition}
                          </Typography>
                        )}
                      </Box>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                        <Typography sx={{ fontSize: "0.875rem", fontWeight: 600, color: TOKENS.textPrimary, ...monoSx }}>
                          {liveOta.percent}%
                        </Typography>
                        <IconButton
                          size="small"
                          aria-label="Dismiss FOTA progress"
                          onClick={() => setLiveOta((prev) => ({ ...prev, active: false }))}
                          sx={{ color: TOKENS.textMuted }}
                        >
                          <IoCloseOutline size={16} />
                        </IconButton>
                      </Box>
                    </Box>

                    <LinearProgress
                      variant="determinate"
                      value={Math.max(0, Math.min(100, liveOta.percent))}
                      sx={{
                        height: 6,
                        borderRadius: 3,
                        backgroundColor: TOKENS.borderSubtle,
                        mb: 1,
                        "& .MuiLinearProgress-bar": {
                          backgroundColor:
                            liveOta.status === "Failed"
                              ? TOKENS.error
                              : liveOta.status === "Success" || liveOta.status === "Completed"
                              ? TOKENS.success
                              : TOKENS.accent,
                        },
                      }}
                    />

                    <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>
                      {liveOta.message}
                    </Typography>
                  </Box>
                )}

                <Box sx={{ mt: 1 }}>
                  <FormControlLabel
                    control={
                      <Checkbox
                        size="small"
                        checked={autoRetry}
                        onChange={(e) => setAutoRetry(e.target.checked)}
                        sx={{ color: TOKENS.textMuted, "&.Mui-checked": { color: TOKENS.accent } }}
                      />
                    }
                    label={
                      <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>
                        Enable multi-hop mesh packet loss auto-retry (3 attempts)
                      </Typography>
                    }
                  />
                </Box>

                {jobSummary && (
                  <Typography sx={{ fontSize: "0.75rem", color: TOKENS.accent, mt: 0.5 }}>
                    {jobSummary}
                  </Typography>
                )}
              </Box>

              <Box sx={{ display: "flex", justifyContent: "flex-end" }}>
                <Button
                  variant="contained"
                  disabled={isUpdating || (targetScope === "root" && !selectedFirmwareObj)}
                  onClick={() => setConfirmFotaOpen(true)}
                  startIcon={<IoSendOutline size={15} />}
                  sx={primaryBtnSx}
                >
                  {targetScope === "root" ? "Flash Root Node (HTTP)" : `Dispatch Mesh FOTA (${targetScope})`}
                </Button>
              </Box>
            </Box>
          </Box>
        </Grid>

        {/* Repository */}
        <Grid item xs={12} lg={5}>
          <Box sx={{ ...panelSx, height: "100%", display: "flex", flexDirection: "column" }}>
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 2 }}>
              <Box>
                <Typography component="h2" sx={sectionTitleSx}>
                  Stored Node Repository
                </Typography>
                <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>
                  SQLite BLOB node/root images
                </Typography>
              </Box>
              <IconButton
                size="small"
                aria-label="Refresh stored node firmwares"
                onClick={loadFirmwares}
                sx={{ color: TOKENS.textSecondary, border: `1px solid ${TOKENS.borderDefault}`, borderRadius: "8px", width: 34, height: 34 }}
              >
                <IoRefreshOutline size={16} />
              </IconButton>
            </Box>

            <Box sx={{ flex: 1, overflowY: "auto", maxHeight: 560, display: "flex", flexDirection: "column", gap: 1.25 }}>
              {firmwares.length === 0 ? (
                <Box sx={{ ...wellSx, py: 4, textAlign: "center", borderStyle: "dashed" }}>
                  <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary }}>
                    No node firmware images stored yet.
                  </Typography>
                </Box>
              ) : (
                firmwares.map((fw) => {
                  const isSelected = Number(selectedFirmwareId) === fw.id;
                  return (
                    <Box
                      key={fw.id}
                      onClick={() => setSelectedFirmwareId(fw.id)}
                      sx={{
                        ...wellSx,
                        cursor: "pointer",
                        borderColor: isSelected ? TOKENS.accent : TOKENS.borderSubtle,
                        "&:hover": { borderColor: isSelected ? TOKENS.accent : TOKENS.borderStrong },
                      }}
                    >
                      <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 1 }}>
                        <Box sx={{ minWidth: 0 }}>
                          <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textPrimary }} noWrap>
                            {fw.filename}
                          </Typography>
                          <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.25, ...tabularSx }}>
                            {(fw.fileSize / (1024 * 1024)).toFixed(2)} MB · {new Date(fw.uploadedAt).toLocaleDateString()}
                          </Typography>
                        </Box>
                        <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, flexShrink: 0 }}>
                          <Box component="span" sx={statusBadgeSx("success")}>
                            v{fw.version}
                          </Box>
                          <IconButton
                            size="small"
                            aria-label={`Delete firmware ${fw.filename}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmDeleteFw(fw);
                            }}
                            sx={{ width: 32, height: 32, color: TOKENS.error, "&:hover": { backgroundColor: TOKENS.errorTint } }}
                          >
                            <IoTrashOutline size={15} />
                          </IconButton>
                        </Box>
                      </Box>
                      <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.75, ...monoSx }} noWrap>
                        MD5: {fw.checksum}
                      </Typography>
                    </Box>
                  );
                })
              )}
            </Box>
          </Box>
        </Grid>
      </Grid>

      {/* Live Node-by-Node Progress Table */}
      <Box sx={{ ...panelSx, mb: 2.5 }}>
        <Typography component="h2" sx={{ ...sectionTitleSx, mb: 2 }}>
          Node-by-Node Firmware Status
        </Typography>

        <Box sx={{ overflowX: "auto", border: `1px solid ${TOKENS.borderSubtle}`, borderRadius: "8px" }}>
          <Box
            component="table"
            sx={{
              width: "100%",
              borderCollapse: "collapse",
              "& th": {
                textAlign: "left",
                py: 1.15,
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
                py: 1.2,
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
                <th>Device</th>
                <th>Level</th>
                <th>Current</th>
                <th>Target</th>
                <th style={{ minWidth: 180 }}>Progress</th>
                <th style={{ textAlign: "right" }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {activeNodes.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: "center", color: TOKENS.textSecondary, padding: "24px" }}>
                    No active mesh nodes detected on the network.
                  </td>
                </tr>
              ) : (
                activeNodes.map((node) => (
                  <tr key={node.mac}>
                    <td>
                      <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textPrimary }}>
                        {node.name}
                      </Typography>
                      <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, ...monoSx }}>
                        {node.mac}
                      </Typography>
                    </td>
                    <td>
                      <Box component="span" sx={statusBadgeSx(node.level === 0 ? "info" : "neutral")}>
                        {node.level === 0 ? "Root (L0)" : `L${node.level}`}
                      </Box>
                    </td>
                    <td style={{ fontFamily: TOKENS.fontMono, color: TOKENS.textSecondary }}>{node.currentVersion}</td>
                    <td style={{ fontFamily: TOKENS.fontMono, color: TOKENS.success }}>{node.targetVersion}</td>
                    <td>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
                        <Box sx={{ flex: 1 }}>
                          <LinearProgress
                            variant="determinate"
                            value={node.progress}
                            sx={{
                              height: 6,
                              borderRadius: 3,
                              backgroundColor: TOKENS.borderSubtle,
                              "& .MuiLinearProgress-bar": {
                                backgroundColor: node.progress === 100 ? TOKENS.success : TOKENS.accent,
                              },
                            }}
                          />
                        </Box>
                        <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textPrimary, minWidth: 32, textAlign: "right", ...monoSx }}>
                          {node.progress}%
                        </Typography>
                      </Box>
                    </td>
                    <td style={{ textAlign: "right" }}>
                      <Box component="span" sx={statusBadgeSx(statusTone(node.status))}>
                        {node.status}
                      </Box>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </Box>
        </Box>
      </Box>

      {/* Execution History */}
      <Box sx={panelSx}>
        <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 2 }}>
          <Typography component="h2" sx={sectionTitleSx}>
            Mesh FOTA Execution History
          </Typography>
          <IconButton
            size="small"
            aria-label="Refresh FOTA history"
            onClick={loadJobs}
            sx={{ color: TOKENS.textSecondary, border: `1px solid ${TOKENS.borderDefault}`, borderRadius: "8px", width: 34, height: 34 }}
          >
            <IoRefreshOutline size={16} />
          </IconButton>
        </Box>

        <Box sx={{ overflowX: "auto", border: `1px solid ${TOKENS.borderSubtle}`, borderRadius: "8px" }}>
          <Box
            component="table"
            sx={{
              width: "100%",
              borderCollapse: "collapse",
              "& th": {
                textAlign: "left",
                py: 1.15,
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
                py: 1.2,
                px: 2,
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
                <th>Job ID</th>
                <th>Version</th>
                <th>Endpoint / Target</th>
                <th>Executed At</th>
                <th style={{ textAlign: "right" }}>Result</th>
              </tr>
            </thead>
            <tbody>
              {historyJobs.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: "center", color: TOKENS.textSecondary, padding: "24px" }}>
                    No mesh FOTA execution records found.
                  </td>
                </tr>
              ) : (
                historyJobs.map((job) => (
                  <tr key={job.id || job.jobId}>
                    <td style={{ fontFamily: TOKENS.fontMono, color: TOKENS.textSecondary, whiteSpace: "nowrap" }}>{job.jobId}</td>
                    <td style={{ fontFamily: TOKENS.fontMono, fontWeight: 600, whiteSpace: "nowrap" }}>v{job.version}</td>
                    <td style={{ color: TOKENS.textSecondary, wordBreak: "break-all" }}>{job.firmwareUrl || job.summary}</td>
                    <td style={{ fontFamily: TOKENS.fontMono, color: TOKENS.textSecondary, whiteSpace: "nowrap" }}>
                      {new Date(job.startedAt).toLocaleString()}
                    </td>
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      <Box component="span" sx={statusBadgeSx(statusTone(job.status))}>
                        {job.status}
                      </Box>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </Box>
        </Box>
      </Box>

      {/* Confirm FOTA Dispatch Dialog */}
      <Dialog
        open={confirmFotaOpen}
        onClose={() => setConfirmFotaOpen(false)}
        PaperProps={{ sx: { ...dialogPaperSx, width: "100%", maxWidth: 460 } }}
      >
        <DialogTitle sx={{ fontSize: "1rem", fontWeight: 600, color: TOKENS.warning }}>
          Confirm Mesh FOTA Dispatch
        </DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: "0.875rem", color: TOKENS.textPrimary, mb: 1.5 }}>
            {targetScope === "root"
              ? "The Root Node will download the selected binary over HTTP and reboot upon completion."
              : `The Root Node will broadcast its running firmware across the mesh to scope "${targetScope}" (${activeNodes.length} active node(s) in fleet). Target nodes will reboot when flashing finishes.`}
          </Typography>
          <Box sx={wellSx}>
            <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textPrimary, ...monoSx }}>
              Scope: {targetScope}
            </Typography>
            {targetScope === "root" && selectedFirmwareObj && (
              <>
                <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.5 }}>
                  Image: {selectedFirmwareObj.filename} (v{selectedFirmwareObj.version})
                </Typography>
                <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.25, ...monoSx }}>
                  MD5: {selectedFirmwareObj.checksum}
                </Typography>
              </>
            )}
          </Box>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setConfirmFotaOpen(false)} sx={secondaryBtnSx}>
            Cancel
          </Button>
          <Button variant="contained" onClick={executeStartMeshFota} sx={primaryBtnSx}>
            Confirm &amp; Start FOTA
          </Button>
        </DialogActions>
      </Dialog>

      {/* Confirm Delete Binary Dialog */}
      <Dialog
        open={Boolean(confirmDeleteFw)}
        onClose={() => setConfirmDeleteFw(null)}
        PaperProps={{ sx: { ...dialogPaperSx, width: "100%", maxWidth: 420 } }}
      >
        <DialogTitle sx={{ fontSize: "1rem", fontWeight: 600, color: TOKENS.error }}>
          Delete Firmware Binary
        </DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: "0.875rem", color: TOKENS.textPrimary }}>
            Permanently delete <strong>{confirmDeleteFw?.filename}</strong> (v{confirmDeleteFw?.version}) from SQLite storage?
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setConfirmDeleteFw(null)} sx={secondaryBtnSx}>
            Cancel
          </Button>
          <Button onClick={handleConfirmDeleteFirmware} sx={dangerBtnSx}>
            Delete Binary
          </Button>
        </DialogActions>
      </Dialog>
    </DashboardLayout>
  );
}

export default OtaNodes;
