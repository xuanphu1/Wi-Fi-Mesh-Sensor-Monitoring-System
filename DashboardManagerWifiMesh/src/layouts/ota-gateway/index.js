import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import Grid from "@mui/material/Grid";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import Button from "@mui/material/Button";
import LinearProgress from "@mui/material/LinearProgress";
import TextField from "@mui/material/TextField";
import MenuItem from "@mui/material/MenuItem";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import Select from "@mui/material/Select";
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
  if (st === "Success" || st === "Completed") return "success";
  if (st === "Failed") return "error";
  if (st === "Flashing") return "warning";
  return "info";
}

function OtaGateway() {
  const { connected, deviceInfo } = useDashboardRealtime();
  const { tr } = useLanguage();
  const httpUrl = getHttpUrl();
  const wsUrl = getWebSocketUrl();

  const [selectedFile, setSelectedFile] = useState(null);
  const [uploadVersion, setUploadVersion] = useState("");
  const [channel, setChannel] = useState("stable");
  const [notes, setNotes] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadMsg, setUploadMsg] = useState("");
  const [uploadError, setUploadError] = useState("");

  const [selectedFirmwareId, setSelectedFirmwareId] = useState("");
  const [isTriggering, setIsTriggering] = useState(false);
  const [confirmFlashOpen, setConfirmFlashOpen] = useState(false);
  const [confirmDeleteFw, setConfirmDeleteFw] = useState(null);

  const currentJobIdRef = useRef("");
  const otaTimeoutRef = useRef(null);
  const otaCompletedWaitingRebootRef = useRef(false);
  const autoDismissTimerRef = useRef(null);

  const [liveOta, setLiveOta] = useState({
    active: false,
    jobId: "",
    status: "",
    percent: 0,
    bytes_read: 0,
    total_bytes: 0,
    running_partition: "",
    target_partition: "",
    message: "",
  });

  const [firmwares, setFirmwares] = useState([]);
  const [historyJobs, setHistoryJobs] = useState([]);

  const loadFirmwares = useCallback(async () => {
    try {
      const res = await fetch(`${httpUrl}/api/ota/firmwares?targetType=gateway`);
      const data = await res.json();
      if (Array.isArray(data.firmwares)) {
        setFirmwares(data.firmwares);
        if (data.firmwares.length > 0 && !selectedFirmwareId) {
          setSelectedFirmwareId(data.firmwares[0].id);
        }
      }
    } catch (err) {
      console.error("[ota] Failed to load firmwares:", err.message);
    }
  }, [httpUrl, selectedFirmwareId]);

  const loadJobs = useCallback(async () => {
    try {
      const res = await fetch(`${httpUrl}/api/ota/jobs?targetType=gateway&limit=50`);
      const data = await res.json();
      if (Array.isArray(data.jobs)) {
        setHistoryJobs(data.jobs);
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
    if (connected && otaCompletedWaitingRebootRef.current) {
      const timer = setTimeout(() => {
        setLiveOta((prev) => ({ ...prev, active: false }));
        otaCompletedWaitingRebootRef.current = false;
        loadJobs();
      }, 2000);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [connected, loadJobs]);

  const activeGatewayVersion = useMemo(() => {
    if (deviceInfo?.ver || deviceInfo?.version) {
      return `v${deviceInfo.ver || deviceInfo.version}`;
    }
    const lastOk = historyJobs.find(
      (j) => j.targetType === "gateway" && (j.status === "Completed" || j.status === "Success")
    );
    if (lastOk && lastOk.version) return `v${lastOk.version}`;
    return "v0.0.1 (Initial)";
  }, [deviceInfo, historyJobs]);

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
            (msg.target === "gateway" || (activeJobId && msg.jobId === activeJobId) || !msg.target)
          ) {
            const pct = Number(msg.percent ?? msg.progress ?? 0);
            const status = msg.status || "In progress";
            const bytesRead = Number(msg.bytes_read || 0);
            const totalBytes = Number(msg.total_bytes || 0);

            if (status === "Downloading" || status === "Flashing" || status === "Success" || bytesRead > 0 || pct > 5) {
              if (otaTimeoutRef.current) {
                clearTimeout(otaTimeoutRef.current);
                otaTimeoutRef.current = null;
              }
            }

            setLiveOta({
              active: true,
              jobId: msg.jobId || activeJobId || "",
              status,
              percent: pct,
              bytes_read: bytesRead,
              total_bytes: totalBytes,
              running_partition: msg.running_partition || "",
              target_partition: msg.target_partition || "",
              message: msg.message || msg.msg || "",
            });

            if (status === "Success" || status === "Completed" || pct >= 100) {
              setIsTriggering(false);
              otaCompletedWaitingRebootRef.current = true;
              if (otaTimeoutRef.current) clearTimeout(otaTimeoutRef.current);
              loadJobs();
              if (autoDismissTimerRef.current) clearTimeout(autoDismissTimerRef.current);
              autoDismissTimerRef.current = setTimeout(() => {
                setLiveOta((prev) => ({ ...prev, active: false }));
                otaCompletedWaitingRebootRef.current = false;
              }, 6000);
            } else if (status === "Failed") {
              setIsTriggering(false);
              if (otaTimeoutRef.current) clearTimeout(otaTimeoutRef.current);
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

  const handleUploadFirmware = async () => {
    if (!selectedFile) {
      setUploadError("Please select a .bin firmware binary file.");
      return;
    }
    if (!uploadVersion.trim()) {
      setUploadError("Firmware version is required (e.g., 1.0.1).");
      return;
    }

    setUploading(true);
    setUploadMsg("Uploading binary to SQLite storage...");
    setUploadError("");

    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      formData.append("targetType", "gateway");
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
        setUploadError(data.error || "Failed to store firmware binary.");
        setUploadMsg("");
      }
    } catch (err) {
      setUploadError(`Upload failed: ${err.message}`);
      setUploadMsg("");
    } finally {
      setUploading(false);
    }
  };

  const executeStartOta = async () => {
    const selectedFw = firmwares.find((f) => f.id === Number(selectedFirmwareId));
    if (!selectedFw) return;
    setConfirmFlashOpen(false);

    if (otaTimeoutRef.current) {
      clearTimeout(otaTimeoutRef.current);
      otaTimeoutRef.current = null;
    }
    if (autoDismissTimerRef.current) clearTimeout(autoDismissTimerRef.current);
    otaCompletedWaitingRebootRef.current = false;

    setIsTriggering(true);
    setLiveOta({
      active: true,
      jobId: "",
      status: "Initiating",
      percent: 5,
      bytes_read: 0,
      total_bytes: selectedFw.fileSize || 0,
      running_partition: "Detecting",
      target_partition: "Detecting",
      message: `Dispatching Gateway OTA command (${selectedFw.filename})...`,
    });

    try {
      const res = await fetch(`${httpUrl}/api/ota/trigger`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetType: "gateway",
          targetDetail: "gateway",
          firmwareId: selectedFw.id,
          version: selectedFw.version,
          filename: selectedFw.filename,
        }),
      });
      const data = await res.json();
      if (data.success && data.job) {
        const jobId = data.job.jobId;
        currentJobIdRef.current = jobId;
        setLiveOta((prev) => ({
          ...prev,
          jobId,
          status: "Dispatched",
          message: `Job ${jobId} dispatched. Gateway is downloading and flashing image (~1–2 min).`,
        }));
        loadJobs();

        otaTimeoutRef.current = setTimeout(async () => {
          setIsTriggering(false);
          setLiveOta((prev) =>
            prev.status === "Dispatched" || prev.status === "Initiating" || prev.status === "In progress"
              ? {
                  ...prev,
                  status: "Failed",
                  percent: 0,
                  message: "Timeout: Gateway did not complete OTA or reconnect within 3 minutes.",
                }
              : prev
          );
          try {
            await fetch(`${httpUrl}/api/ota/jobs/${jobId}/status`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                status: "Failed",
                progress: 0,
                summary: "Failed: Gateway OTA timeout after 3 minutes",
                errorMsg: "Timeout: Gateway did not complete OTA or reconnect within 3 minutes",
              }),
            });
            loadJobs();
          } catch {}
        }, 180000);
      } else {
        setIsTriggering(false);
        setLiveOta((prev) => ({ ...prev, status: "Failed", message: `Trigger failed: ${data.error || "Unknown error"}` }));
      }
    } catch (err) {
      setIsTriggering(false);
      setLiveOta((prev) => ({ ...prev, status: "Failed", message: `Error: ${err.message}` }));
    }
  };

  const handleConfirmDeleteFirmware = async () => {
    if (!confirmDeleteFw) return;
    try {
      await fetch(`${httpUrl}/api/ota/firmwares/${confirmDeleteFw.id}`, { method: "DELETE" });
      if (Number(selectedFirmwareId) === confirmDeleteFw.id) setSelectedFirmwareId("");
      await loadFirmwares();
    } catch (e) {
      console.error(e);
    } finally {
      setConfirmDeleteFw(null);
    }
  };

  const selectedFirmwareObj = firmwares.find((f) => f.id === Number(selectedFirmwareId));

  return (
    <DashboardLayout>
      <DashboardNavbar />

      {/* Top KPI Strip */}
      <Grid container spacing={2} mb={2.5}>
        <Grid item xs={6} xl={3}>
          <Box sx={panelSx}>
            <Typography sx={labelCapsSx}>Gateway Link</Typography>
            <Box sx={{ mt: 0.75, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
              <Box component="span" sx={statusBadgeSx(connected ? "success" : "error")}>
                {connected ? "Online" : "Offline"}
              </Box>
              <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, ...monoSx }}>
                {deviceInfo?.staIp || "—"}
              </Typography>
            </Box>
          </Box>
        </Grid>
        <Grid item xs={6} xl={3}>
          <Box sx={panelSx}>
            <Typography sx={labelCapsSx}>Active Gateway Firmware</Typography>
            <Typography sx={{ fontSize: "1.25rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.75, ...monoSx }}>
              {activeGatewayVersion}
            </Typography>
          </Box>
        </Grid>
        <Grid item xs={6} xl={3}>
          <Box sx={panelSx}>
            <Typography sx={labelCapsSx}>Stored Images</Typography>
            <Typography sx={{ fontSize: "1.25rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.75, ...tabularSx }}>
              {firmwares.length} binary file(s)
            </Typography>
          </Box>
        </Grid>
        <Grid item xs={6} xl={3}>
          <Box sx={panelSx}>
            <Typography sx={labelCapsSx}>OTA Executions</Typography>
            <Typography sx={{ fontSize: "1.25rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.75, ...tabularSx }}>
              {historyJobs.length} job(s)
            </Typography>
          </Box>
        </Grid>
      </Grid>

      {/* Main Operations + Stored Repository */}
      <Grid container spacing={2.5} mb={2.5} alignItems="stretch">
        <Grid item xs={12} lg={7}>
          <Box sx={{ ...panelSx, height: "100%", display: "flex", flexDirection: "column", gap: 2.5 }}>
            <Box>
              <Typography component="h2" sx={sectionTitleSx}>
                Gateway Firmware Deployment
              </Typography>
              <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, mt: 0.25 }}>
                Upload an ESP-IDF binary image or select an existing build to flash the ESP32 Gateway over HTTP/WS.
              </Typography>
            </Box>

            {/* Step 1: Upload */}
            <Box sx={wellSx}>
              <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textPrimary, mb: 1.5 }}>
                {tr("1. Upload New Firmware Binary (.bin)", "1. Tải lên tệp Firmware (.bin)")}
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
                  {selectedFile ? selectedFile.name : tr("Choose ESP32 Gateway .bin file", "Chọn file .bin cho ESP32 Gateway")}
                </Typography>
                <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, ...monoSx }}>
                  {selectedFile
                    ? `${(selectedFile.size / (1024 * 1024)).toFixed(2)} MB`
                    : tr("Compiled ESP-IDF binary image", "File nhị phân biên dịch từ ESP-IDF")}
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
                    <InputLabel id="gw-ota-channel-label">{tr("Release Channel", "Kênh phát hành")}</InputLabel>
                    <Select
                      labelId="gw-ota-channel-label"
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
                    placeholder={tr("Summary of changes in this build...", "Tóm tắt thay đổi của bản build này...")}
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
                  disabled={uploading || !selectedFile}
                  onClick={handleUploadFirmware}
                  startIcon={<IoCloudUploadOutline size={16} />}
                  sx={secondaryBtnSx}
                >
                  {uploading ? tr("Uploading...", "Đang tải lên...") : tr("Upload & Store Binary", "Tải lên & Lưu trữ")}
                </Button>
              </Box>
            </Box>

            {/* Step 2: Dispatch */}
            <Box sx={{ ...wellSx, flex: 1, display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 2 }}>
              <Box>
                <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textPrimary, mb: 1.5 }}>
                  {tr("2. Select Firmware & Flash Gateway", "2. Chọn Firmware & Nạp OTA cho Gateway")}
                </Typography>

                <FormControl fullWidth size="small" sx={filterInputSx}>
                  <InputLabel id="gw-ota-fw-label">{tr("Target Gateway Firmware", "Firmware Gateway mục tiêu")}</InputLabel>
                  <Select
                    labelId="gw-ota-fw-label"
                    label={tr("Target Gateway Firmware", "Firmware Gateway mục tiêu")}
                    value={selectedFirmwareId}
                    onChange={(e) => setSelectedFirmwareId(e.target.value)}
                    MenuProps={selectMenuProps}
                  >
                    {firmwares.length === 0 ? (
                      <MenuItem value="" disabled>
                        No gateway firmware stored in SQLite
                      </MenuItem>
                    ) : (
                      firmwares.map((f) => (
                        <MenuItem key={f.id} value={f.id}>
                          {f.filename} (v{f.version}) · {(f.fileSize / (1024 * 1024)).toFixed(2)} MB
                        </MenuItem>
                      ))
                    )}
                  </Select>
                </FormControl>

                {selectedFirmwareObj && (
                  <Box sx={{ mt: 1.5, p: 1.5, borderRadius: "8px", backgroundColor: TOKENS.bgSurface, border: `1px solid ${TOKENS.borderSubtle}` }}>
                    <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 1 }}>
                      <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textPrimary }}>
                        {selectedFirmwareObj.filename}
                      </Typography>
                      <Box component="span" sx={statusBadgeSx("success")}>
                        v{selectedFirmwareObj.version}
                      </Box>
                    </Box>
                    <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.5, ...monoSx }}>
                      MD5: {selectedFirmwareObj.checksum}
                    </Typography>
                    <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.25 }}>
                      {(selectedFirmwareObj.fileSize / (1024 * 1024)).toFixed(2)} MB · Uploaded{" "}
                      {new Date(selectedFirmwareObj.uploadedAt).toLocaleString()}
                    </Typography>
                  </Box>
                )}

                {liveOta.active && (
                  <Box
                    sx={{
                      mt: 2,
                      p: 1.75,
                      borderRadius: "8px",
                      backgroundColor: TOKENS.bgSurface,
                      border: `1px solid ${TOKENS.borderStrong}`,
                    }}
                  >
                    <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 1, mb: 1 }}>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                        <Box component="span" sx={statusBadgeSx(statusTone(liveOta.status))}>
                          {liveOta.status}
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
                          aria-label="Dismiss OTA progress"
                          onClick={() => setLiveOta((prev) => ({ ...prev, active: false }))}
                          sx={{ color: TOKENS.textMuted, "&:hover": { color: TOKENS.textPrimary } }}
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

                    <Box sx={{ display: "flex", justifyContent: "space-between", gap: 1, flexWrap: "wrap" }}>
                      <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>
                        {liveOta.message || "Transferring firmware image..."}
                      </Typography>
                      {liveOta.total_bytes > 0 && (
                        <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, ...monoSx }}>
                          {(liveOta.bytes_read / 1024).toFixed(1)} / {(liveOta.total_bytes / 1024).toFixed(1)} KB
                        </Typography>
                      )}
                    </Box>
                  </Box>
                )}
              </Box>

              <Box sx={{ display: "flex", justifyContent: "flex-end" }}>
                <Button
                  variant="contained"
                  disabled={isTriggering || !selectedFirmwareObj}
                  onClick={() => setConfirmFlashOpen(true)}
                  startIcon={<IoSendOutline size={15} />}
                  sx={primaryBtnSx}
                >
                  {isTriggering ? "OTA In Progress..." : "Flash Gateway Firmware"}
                </Button>
              </Box>
            </Box>
          </Box>
        </Grid>

        {/* Stored Firmware Repository */}
        <Grid item xs={12} lg={5}>
          <Box sx={{ ...panelSx, height: "100%", display: "flex", flexDirection: "column" }}>
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 2 }}>
              <Box>
                <Typography component="h2" sx={sectionTitleSx}>
                  Stored Gateway Repository
                </Typography>
                <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>
                  SQLite BLOB firmware images
                </Typography>
              </Box>
              <IconButton
                size="small"
                aria-label="Refresh stored firmwares"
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
                    No gateway firmware images stored yet.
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
                      {fw.notes && (
                        <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.5 }}>
                          {fw.notes}
                        </Typography>
                      )}
                    </Box>
                  );
                })
              )}
            </Box>
          </Box>
        </Grid>
      </Grid>

      {/* Execution History Table */}
      <Box sx={panelSx}>
        <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 2 }}>
          <Typography component="h2" sx={sectionTitleSx}>
            Gateway OTA Execution History
          </Typography>
          <IconButton
            size="small"
            aria-label="Refresh OTA job history"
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
                <th>Details</th>
                <th>Executed At</th>
                <th style={{ textAlign: "right" }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {historyJobs.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: "center", color: TOKENS.textSecondary, padding: "24px" }}>
                    No gateway OTA execution records found.
                  </td>
                </tr>
              ) : (
                historyJobs.map((item) => (
                  <tr key={item.id || item.jobId}>
                    <td style={{ fontFamily: TOKENS.fontMono, color: TOKENS.textSecondary, whiteSpace: "nowrap" }}>
                      {item.jobId}
                    </td>
                    <td style={{ fontFamily: TOKENS.fontMono, fontWeight: 600, whiteSpace: "nowrap" }}>
                      v{item.version}
                    </td>
                    <td style={{ color: TOKENS.textSecondary }}>{item.summary || item.firmwareUrl}</td>
                    <td style={{ fontFamily: TOKENS.fontMono, color: TOKENS.textSecondary, whiteSpace: "nowrap" }}>
                      {new Date(item.startedAt).toLocaleString()}
                    </td>
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      <Box component="span" sx={statusBadgeSx(statusTone(item.status))}>
                        {item.status}
                      </Box>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </Box>
        </Box>
      </Box>

      {/* Confirm Flash Gateway OTA Dialog */}
      <Dialog
        open={confirmFlashOpen}
        onClose={() => setConfirmFlashOpen(false)}
        PaperProps={{ sx: { ...dialogPaperSx, width: "100%", maxWidth: 460 } }}
      >
        <DialogTitle sx={{ fontSize: "1rem", fontWeight: 600, color: TOKENS.warning }}>
          Confirm Gateway Firmware Flash
        </DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: "0.875rem", color: TOKENS.textPrimary, mb: 1.5 }}>
            Dispatching this OTA image will download firmware to the ESP32 Gateway, interrupt live telemetry briefly, and reboot the station.
          </Typography>
          {selectedFirmwareObj && (
            <Box sx={wellSx}>
              <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textPrimary }}>
                {selectedFirmwareObj.filename} (v{selectedFirmwareObj.version})
              </Typography>
              <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.5, ...monoSx }}>
                MD5: {selectedFirmwareObj.checksum}
              </Typography>
              <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.25 }}>
                Size: {(selectedFirmwareObj.fileSize / (1024 * 1024)).toFixed(2)} MB
              </Typography>
            </Box>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setConfirmFlashOpen(false)} sx={secondaryBtnSx}>
            Cancel
          </Button>
          <Button variant="contained" onClick={executeStartOta} sx={primaryBtnSx}>
            Confirm &amp; Flash Gateway
          </Button>
        </DialogActions>
      </Dialog>

      {/* Confirm Delete Firmware Dialog */}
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

export default OtaGateway;
