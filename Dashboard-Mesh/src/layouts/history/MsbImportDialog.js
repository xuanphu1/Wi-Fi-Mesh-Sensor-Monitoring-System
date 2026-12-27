import { useRef, useState } from "react";
import PropTypes from "prop-types";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogTitle from "@mui/material/DialogTitle";
import DialogContent from "@mui/material/DialogContent";
import DialogActions from "@mui/material/DialogActions";
import Grid from "@mui/material/Grid";
import IconButton from "@mui/material/IconButton";
import Typography from "@mui/material/Typography";
import {
  IoCloseOutline,
  IoCloudUploadOutline,
  IoDownloadOutline,
  IoDocumentTextOutline,
  IoTrashOutline,
} from "react-icons/io5";

import { useLanguage } from "context/language";
import {
  decodeMsbFiles,
  buildSensorCsvFromDecoded,
  buildStatusCsvFromDecoded,
  buildSessionEventsCsv,
  buildStandardExportFileName,
  groupSensorRowsByPort,
  triggerCsvDownload,
  triggerExcelWorkbookDownload,
} from "utils/msbinSdDecoder";
import {
  TOKENS,
  wellSx,
  monoSx,
  tabularSx,
  statusBadgeSx,
  labelCapsSx,
  secondaryBtnSx,
} from "assets/theme/surfaceStyles";

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function MsbImportDialog({ open, onClose }) {
  const { tr } = useLanguage();
  const fileInputRef = useRef(null);
  const [dragging, setDragging] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState("");
  const [decoded, setDecoded] = useState(null);

  const handleReset = () => {
    setDecoded(null);
    setParseError("");
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const processFiles = async (fileList) => {
    const files = Array.from(fileList || []).filter(Boolean);
    if (files.length === 0) return;
    setParsing(true);
    setParseError("");
    try {
      const result = await decodeMsbFiles(files);
      setDecoded(result);
      if (
        result.sensorRows.length === 0 &&
        result.statusRows.length === 0 &&
        (result.sessionEvents || []).length === 0
      ) {
        if (result.totalBytes === 0) {
          setParseError(
            tr(
              "Selected file is 0 bytes (empty).",
              "File đã chọn có dung lượng 0 bytes (rỗng)."
            )
          );
        } else {
          setParseError(
            tr(
              "No valid MSBIN frames (v1–v5) or SESSION.JSONL events found. Please select DATA.MSB, RETRY.MSB, or SESSION.JSONL from SD card.",
              "Không tìm thấy bản tin MSBIN (v1–v5) hoặc sự kiện SESSION.JSONL hợp lệ. Hãy chọn file DATA.MSB, RETRY.MSB hoặc SESSION.JSONL từ thẻ SD."
            )
          );
        }
      }
    } catch (err) {
      setParseError(String(err?.message || err));
      setDecoded(null);
    } finally {
      setParsing(false);
    }
  };

  const handleFileInputChange = (e) => {
    processFiles(e.target.files);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    processFiles(e.dataTransfer?.files);
  };

  const handleExportExcel = () => {
    if (!decoded) return;
    if (
      decoded.sensorRows.length === 0 &&
      decoded.statusRows.length === 0 &&
      (decoded.sessionEvents || []).length === 0
    ) {
      return;
    }
    const outName = buildStandardExportFileName(decoded, { ext: "xlsx" });
    triggerExcelWorkbookDownload(decoded, outName, {
      includeSourceFile: decoded.files.length > 1,
    });
  };

  const handleExportSensorCsv = () => {
    if (!decoded || decoded.sensorRows.length === 0) return;
    const includeSource = decoded.files.length > 1;
    const csv = buildSensorCsvFromDecoded(decoded, includeSource);
    const outName = buildStandardExportFileName(decoded, { ext: "csv" });
    triggerCsvDownload(csv, outName);
  };

  const handleExportStatusCsv = () => {
    if (!decoded || decoded.statusRows.length === 0) return;
    const includeSource = decoded.files.length > 1;
    const csv = buildStatusCsvFromDecoded(decoded, includeSource);
    const outName = buildStandardExportFileName(decoded, { ext: "csv" }).replace(
      /\.csv$/,
      "_status.csv"
    );
    triggerCsvDownload(csv, outName);
  };

  const handleExportSessionCsv = () => {
    if (!decoded || !decoded.sessionEvents || decoded.sessionEvents.length === 0) return;
    const csv = buildSessionEventsCsv(decoded.sessionEvents);
    const outName = buildStandardExportFileName(decoded, { ext: "csv" }).replace(
      /\.csv$/,
      "_events.csv"
    );
    triggerCsvDownload(csv, outName);
  };

  const previewRows = decoded ? decoded.sensorRows.slice(0, 12) : [];
  const previewFields = decoded ? decoded.fieldColumns.slice(0, 6) : [];
  const sessionEvents = decoded?.sessionEvents || [];
  const hasUncleanWarning = sessionEvents.some((e) => e.ev === "prev_unclean_shutdown");
  const portGroups = decoded ? groupSensorRowsByPort(decoded) : [];
  const standardXlsxName = decoded ? buildStandardExportFileName(decoded, { ext: "xlsx" }) : "";

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="md"
      fullWidth
      PaperProps={{
        sx: {
          backgroundColor: TOKENS.bgSurface,
          backgroundImage: "none",
          border: `1px solid ${TOKENS.borderStrong}`,
          borderRadius: "12px",
          color: TOKENS.textPrimary,
        },
      }}
    >
      <DialogTitle
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          borderBottom: `1px solid ${TOKENS.borderSubtle}`,
          py: 1.5,
          px: 2.5,
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <IoDocumentTextOutline size={18} color={TOKENS.accent} />
          <Typography sx={{ fontSize: "0.95rem", fontWeight: 600, color: TOKENS.textPrimary }}>
            {tr("Import SD Card Logs (.msb / SESSION.JSONL) → CSV", "Nhập file thẻ SD (.msb / SESSION.JSONL) → CSV")}
          </Typography>
        </Box>
        <IconButton
          size="small"
          onClick={onClose}
          sx={{ color: TOKENS.textSecondary, "&:hover": { color: TOKENS.textPrimary } }}
        >
          <IoCloseOutline size={20} />
        </IconButton>
      </DialogTitle>

      <DialogContent sx={{ p: 2.5 }}>
        <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, mb: 2 }}>
          {tr(
            "Import DATA.MSB, RETRY.MSB, or SESSION.JSONL files from Node or Gateway SD card (supports multiple files). Decoding runs 100% locally in your browser.",
            "Chọn file DATA.MSB, RETRY.MSB hoặc SESSION.JSONL từ thẻ SD của Node hoặc Gateway (hỗ trợ chọn nhiều file cùng lúc). Quá trình giải mã chạy trực tiếp trên trình duyệt."
          )}
        </Typography>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".msb,.MSB,.jsonl,.JSONL,.json,.bin,.BIN,*/*"
          style={{ display: "none" }}
          onChange={handleFileInputChange}
        />

        {/* Dropzone */}
        <Box
          onClick={() => fileInputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!dragging) setDragging(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDragging(false);
          }}
          onDrop={handleDrop}
          sx={{
            p: 3,
            borderRadius: "10px",
            border: `1.5px dashed ${dragging ? TOKENS.accent : TOKENS.borderStrong}`,
            backgroundColor: dragging ? TOKENS.accentTint : TOKENS.bgWell,
            textAlign: "center",
            cursor: "pointer",
            transition: "all 150ms ease",
            "&:hover": {
              borderColor: TOKENS.accent,
              backgroundColor: "rgba(56, 189, 248, 0.06)",
            },
          }}
        >
          <IoCloudUploadOutline size={28} color={TOKENS.accent} />
          <Typography sx={{ fontSize: "0.875rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 1 }}>
            {parsing
              ? tr("Decoding binary frames...", "Đang giải mã dữ liệu nhị phân...")
              : tr(
                  "Click to select or drag & drop .MSB file(s) here",
                  "Nhấn để chọn hoặc kéo thả file .MSB vào đây"
                )}
          </Typography>
          <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.5, ...monoSx }}>
            DATA.MSB · RETRY.MSB · SESSION.JSONL · MSBIN v4 / v5
          </Typography>
        </Box>

        {parseError && (
          <Box
            sx={{
              mt: 2,
              p: 1.5,
              borderRadius: "8px",
              backgroundColor: TOKENS.errorTint,
              border: `1px solid ${TOKENS.errorBorder}`,
            }}
          >
            <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.error }}>
              {parseError}
            </Typography>
          </Box>
        )}

        {decoded && (
          <Box mt={2.25}>
            {/* File tags */}
            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75, mb: 1.5, alignItems: "center" }}>
              {decoded.files.map((f, idx) => (
                <Box
                  key={`${f.name}-${idx}`}
                  sx={{
                    px: 1.1,
                    py: 0.35,
                    borderRadius: "6px",
                    backgroundColor: TOKENS.bgElevated,
                    border: `1px solid ${TOKENS.borderDefault}`,
                    fontSize: "0.75rem",
                    color: TOKENS.textPrimary,
                    ...monoSx,
                  }}
                >
                  {f.name} ({formatFileSize(f.size)})
                </Box>
              ))}
              <Button
                size="small"
                onClick={handleReset}
                startIcon={<IoTrashOutline size={13} />}
                sx={{
                  ml: "auto",
                  fontSize: "0.75rem",
                  textTransform: "none",
                  color: TOKENS.textSecondary,
                  "&:hover": { color: TOKENS.error },
                }}
              >
                {tr("Clear", "Xóa")}
              </Button>
            </Box>

            {/* Summary Strip */}
            <Grid container spacing={1.25}>
              {[
                {
                  label: tr("Sensor Rows", "Dòng cảm biến"),
                  value: decoded.sensorRows.length.toLocaleString(),
                  color: TOKENS.accent,
                },
                {
                  label: tr("Status Frames (v5)", "Bản tin trạng thái (v5)"),
                  value: decoded.statusRows.length.toLocaleString(),
                  color: TOKENS.textPrimary,
                },
                {
                  label: tr("Offline Marked", "Đánh dấu mất kết nối"),
                  value: decoded.offlineFrames.toLocaleString(),
                  color: decoded.offlineFrames > 0 ? TOKENS.warning : TOKENS.success,
                },
                {
                  label: tr("CRC / Skipped", "Lỗi CRC / Bỏ qua"),
                  value: `${decoded.crcErrors} / ${decoded.skippedBytes}B`,
                  color: decoded.crcErrors > 0 ? TOKENS.error : TOKENS.textSecondary,
                },
              ].map((stat) => (
                <Grid item xs={6} sm={3} key={stat.label}>
                  <Box sx={wellSx}>
                    <Typography sx={labelCapsSx}>{stat.label}</Typography>
                    <Typography
                      sx={{
                        fontSize: "0.95rem",
                        fontWeight: 600,
                        color: stat.color,
                        mt: 0.4,
                        ...monoSx,
                        ...tabularSx,
                      }}
                    >
                      {stat.value}
                    </Typography>
                  </Box>
                </Grid>
              ))}
            </Grid>

            {/* Metadata strip */}
            <Box
              sx={{
                ...wellSx,
                mt: 1.25,
                display: "flex",
                flexWrap: "wrap",
                gap: 2,
                fontSize: "0.75rem",
                color: TOKENS.textSecondary,
                ...monoSx,
              }}
            >
              <span>
                <strong>Nodes:</strong> {decoded.macs.length > 0 ? decoded.macs.join(", ") : "—"}
              </span>
              <span>
                <strong>{tr("Sensors", "Cảm biến")}:</strong>{" "}
                {decoded.sensors.length > 0 ? decoded.sensors.join(", ") : "—"}
              </span>
              <span>
                <strong>{tr("Time", "Thời gian")}:</strong>{" "}
                {decoded.minTime ? `${decoded.minTime} → ${decoded.maxTime}` : "—"}
              </span>
              {standardXlsxName && (
                <span>
                  <strong>{tr("Export Name (R4.1)", "Tên file chuẩn (R4.1)")}:</strong>{" "}
                  <span style={{ color: TOKENS.accent }}>{standardXlsxName}</span>
                </span>
              )}
            </Box>

            {/* Per-Port Sheet Breakdown */}
            {portGroups.length > 0 && (
              <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75, mt: 1.25 }}>
                {portGroups.map((g) => (
                  <Box key={g.key} component="span" sx={statusBadgeSx("info")}>
                    Port {g.port} · {g.sensor} ({g.rows.length.toLocaleString()} {tr("rows", "dòng")})
                  </Box>
                ))}
              </Box>
            )}

            {/* Session & Outage Events from SESSION.JSONL */}
            {sessionEvents.length > 0 && (
              <Box mt={2}>
                <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1, mb: 0.75 }}>
                  <Typography sx={labelCapsSx}>
                    {tr(
                      `Session & Outage Log (${sessionEvents.length} events)`,
                      `Nhật ký phiên & mất kết nối (${sessionEvents.length} sự kiện)`
                    )}
                  </Typography>
                  {hasUncleanWarning && (
                    <Box component="span" sx={statusBadgeSx("error")}>
                      {tr("Unclean Shutdown Detected", "Phát hiện tắt nguồn đột ngột ở phiên trước")}
                    </Box>
                  )}
                </Box>
                <Box
                  sx={{
                    maxHeight: 200,
                    overflow: "auto",
                    borderRadius: "8px",
                    border: `1px solid ${TOKENS.borderSubtle}`,
                    backgroundColor: TOKENS.bgWell,
                    p: 1,
                    display: "flex",
                    flexDirection: "column",
                    gap: 0.75,
                  }}
                >
                  {sessionEvents.map((ev, idx) => {
                    const evName = String(ev.ev || "event");
                    const tone =
                      evName === "prev_unclean_shutdown" || evName === "sd_full"
                        ? "error"
                        : evName === "outage" || evName === "sd_low"
                          ? "warning"
                          : evName === "session_end"
                            ? "success"
                            : "info";
                    return (
                      <Box
                        key={`${evName}-${idx}`}
                        sx={{
                          display: "flex",
                          alignItems: "center",
                          gap: 1,
                          flexWrap: "wrap",
                          fontSize: "0.72rem",
                          px: 1,
                          py: 0.5,
                          borderRadius: "6px",
                          backgroundColor: TOKENS.bgSurface,
                          border: `1px solid ${TOKENS.borderSubtle}`,
                          ...monoSx,
                        }}
                      >
                        <Box component="span" sx={statusBadgeSx(tone)}>
                          {evName}
                        </Box>
                        <span style={{ color: TOKENS.textSecondary }}>{ev.ts || ev.start || ev.start_ts || "—"}</span>
                        {(ev.boot != null || ev.boot_cnt != null) && (
                          <span style={{ color: TOKENS.textMuted }}>boot #{ev.boot ?? ev.boot_cnt}</span>
                        )}
                        {(ev.rst || ev.reset_reason) && (
                          <span style={{ color: TOKENS.accent }}>reset={ev.rst || ev.reset_reason}</span>
                        )}
                        {(ev.dur_s != null || ev.duration_s != null) && (
                          <span style={{ color: TOKENS.warning }}>
                            {ev.dur_s ?? ev.duration_s}s ({ev.frames ?? ev.buffered_frames ?? 0} frames)
                          </span>
                        )}
                        {ev.reason && (
                          <span style={{ color: TOKENS.textPrimary }}>{ev.reason}</span>
                        )}
                      </Box>
                    );
                  })}
                </Box>
              </Box>
            )}

            {/* Preview table */}
            {previewRows.length > 0 && (
              <Box mt={2}>
                <Typography sx={{ ...labelCapsSx, mb: 0.75 }}>
                  {tr(
                    `Preview (first ${previewRows.length} of ${decoded.sensorRows.length.toLocaleString()} rows)`,
                    `Xem trước (${previewRows.length} / ${decoded.sensorRows.length.toLocaleString()} dòng đầu tiên)`
                  )}
                </Typography>
                <Box
                  sx={{
                    maxHeight: 240,
                    overflow: "auto",
                    borderRadius: "8px",
                    border: `1px solid ${TOKENS.borderSubtle}`,
                    backgroundColor: TOKENS.bgWell,
                  }}
                >
                  <Box
                    component="table"
                    sx={{
                      width: "100%",
                      borderCollapse: "collapse",
                      fontSize: "0.72rem",
                      ...monoSx,
                      ...tabularSx,
                      "& th": {
                        position: "sticky",
                        top: 0,
                        backgroundColor: TOKENS.bgElevated,
                        color: TOKENS.textSecondary,
                        textAlign: "left",
                        px: 1.1,
                        py: 0.75,
                        borderBottom: `1px solid ${TOKENS.borderDefault}`,
                        whiteSpace: "nowrap",
                        fontWeight: 600,
                      },
                      "& td": {
                        px: 1.1,
                        py: 0.6,
                        borderBottom: `1px solid ${TOKENS.borderSubtle}`,
                        color: TOKENS.textPrimary,
                        whiteSpace: "nowrap",
                      },
                    }}
                  >
                    <thead>
                      <tr>
                        <th>timestamp</th>
                        <th>sd_status</th>
                        <th>mac</th>
                        <th>port</th>
                        <th>sensor</th>
                        {previewFields.map((col) => (
                          <th key={col}>{col}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {previewRows.map((r, i) => (
                        <tr key={`${r.seq}-${r.port}-${r.sampleIdx}-${i}`}>
                          <td>{r.timestamp || "—"}</td>
                          <td
                            style={{
                              color:
                                r.sdStatus === "LIVE_OK"
                                  ? TOKENS.success
                                  : r.sdStatus === "RAW"
                                  ? TOKENS.textSecondary
                                  : TOKENS.warning,
                            }}
                          >
                            {r.sdStatus}
                          </td>
                          <td>{r.mac}</td>
                          <td>P{r.port}</td>
                          <td>{r.sensor}</td>
                          {previewFields.map((col) => (
                            <td key={col}>
                              {r.values[col] !== undefined ? r.values[col] : "—"}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </Box>
                </Box>
              </Box>
            )}
          </Box>
        )}
      </DialogContent>

      <DialogActions
        sx={{
          borderTop: `1px solid ${TOKENS.borderSubtle}`,
          px: 2.5,
          py: 1.5,
          gap: 1,
          flexWrap: "wrap",
        }}
      >
        <Button size="small" onClick={onClose} sx={secondaryBtnSx}>
          {tr("Close", "Đóng")}
        </Button>
        {sessionEvents.length > 0 && (
          <Button
            size="small"
            onClick={handleExportSessionCsv}
            startIcon={<IoDownloadOutline size={14} />}
            sx={secondaryBtnSx}
          >
            {tr("Download Events CSV", "Xuất CSV sự kiện")} ({sessionEvents.length})
          </Button>
        )}
        {decoded && decoded.statusRows.length > 0 && (
          <Button
            size="small"
            onClick={handleExportStatusCsv}
            startIcon={<IoDownloadOutline size={14} />}
            sx={secondaryBtnSx}
          >
            {tr("Download Node Status CSV", "Xuất CSV trạng thái Node")} ({decoded.statusRows.length})
          </Button>
        )}
        <Button
          size="small"
          disabled={!decoded || decoded.sensorRows.length === 0}
          onClick={handleExportSensorCsv}
          startIcon={<IoDownloadOutline size={14} />}
          sx={secondaryBtnSx}
        >
          {tr("CSV (Flat)", "CSV gộp")}
        </Button>
        <Button
          size="small"
          disabled={
            !decoded ||
            (decoded.sensorRows.length === 0 &&
              decoded.statusRows.length === 0 &&
              sessionEvents.length === 0)
          }
          onClick={handleExportExcel}
          startIcon={<IoDownloadOutline size={14} />}
          sx={{
            px: 1.8,
            py: 0.65,
            borderRadius: "8px",
            fontSize: "0.8125rem",
            fontWeight: 600,
            textTransform: "none",
            backgroundColor: TOKENS.accent,
            color: "#08101A",
            "&:hover": {
              backgroundColor: TOKENS.accentHover,
            },
            "&.Mui-disabled": {
              backgroundColor: TOKENS.bgElevated,
              color: TOKENS.textMuted,
            },
          }}
        >
          {tr("Download Excel (Per-Port Sheets)", "Tải Excel tách Sheet theo Port (.xlsx)")}
          {portGroups.length > 0 ? ` · ${portGroups.length} Port` : ""}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

MsbImportDialog.propTypes = {
  open: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
};

export default MsbImportDialog;
