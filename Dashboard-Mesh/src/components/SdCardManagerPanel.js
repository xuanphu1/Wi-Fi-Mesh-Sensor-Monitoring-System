import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import PropTypes from "prop-types";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogTitle from "@mui/material/DialogTitle";
import DialogContent from "@mui/material/DialogContent";
import DialogActions from "@mui/material/DialogActions";
import Grid from "@mui/material/Grid";
import LinearProgress from "@mui/material/LinearProgress";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import {
  IoCloudDownloadOutline,
  IoDocumentTextOutline,
  IoEyeOutline,
  IoFolderOpenOutline,
  IoHardwareChipOutline,
  IoPowerOutline,
  IoRefreshOutline,
  IoTrashOutline,
  IoWarningOutline,
} from "react-icons/io5";

import { useMeshRealtime } from "context/meshRealtime";
import { useLanguage } from "context/language";
import {
  decodeMsbBuffer,
  buildSensorCsvFromDecoded,
  buildStatusCsvFromDecoded,
  buildStandardExportFileName,
  parseSessionJsonlText,
  triggerCsvDownload,
  triggerExcelWorkbookDownload,
  triggerBinaryDownload,
} from "utils/msbinSdDecoder";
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
  dialogPaperSx,
  primaryBtnSx,
  secondaryBtnSx,
  dangerBtnSx,
} from "assets/theme/surfaceStyles";

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatKbToMbOrGb(kb) {
  const n = Number(kb);
  if (!Number.isFinite(n) || n <= 0) return "0 MB";
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} GB`;
  return `${(n / 1024).toFixed(1)} MB`;
}

function base64ToUint8Array(b64) {
  if (!b64) return new Uint8Array(0);
  const binStr = window.atob(b64);
  const len = binStr.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = binStr.charCodeAt(i);
  }
  return out;
}

function sanitizeDownloadName(relPath, prefix) {
  const clean = String(relPath || "file")
    .replace(/^\/+/, "")
    .replace(/[\\/]+/g, "_")
    .replace(/[^a-zA-Z0-9._-]/g, "_");
  return prefix ? `${prefix}_${clean}` : clean;
}

function stateBadgeMeta(stateStr, usedPct, tr) {
  const s = String(stateStr || "unknown").toLowerCase();
  if (s === "full") {
    return { tone: "error", label: tr("Full (<2% · Stopped)", "Đầy thẻ (<2% · Đã dừng ghi)") };
  }
  if (s === "low" || (Number(usedPct) >= 80 && s === "mounted")) {
    return { tone: "error", label: tr("Cap ≥80% (Ring Active)", "Đạt ngưỡng ≥80% (Xoay vòng)") };
  }
  switch (s) {
    case "mounted":
      return { tone: "success", label: tr("Mounted (Logging)", "Đang gắn (Đang ghi)") };
    case "ejected":
      return { tone: "info", label: tr("Safely Unmounted", "Đã tháo an toàn") };
    case "error":
      return { tone: "error", label: tr("No Card / SD Error", "Không có thẻ / Lỗi SD") };
    default:
      return { tone: "neutral", label: tr("Not Queried", "Chưa kiểm tra") };
  }
}

function SdCardManagerPanel({
  scope = "gateway",
  gwId = "",
  targetMac = "",
  deviceLabel = "",
  initialStatus = null,
  online = true,
  title = "",
}) {
  const { tr } = useLanguage();
  const { wsOpen, sendMessage, subscribeSdEvents } = useMeshRealtime() || {};

  const reqSeqRef = useRef(0);
  const pendingRef = useRef(new Map());
  const cancelDownloadRef = useRef(false);

  const [sdInfo, setSdInfo] = useState(null);
  const [files, setFiles] = useState([]);
  const [totalFiles, setTotalFiles] = useState(0);
  const [busyAction, setBusyAction] = useState("");
  const [feedback, setFeedback] = useState(null);
  const [downloadState, setDownloadState] = useState(null);
  const [confirmEjectOpen, setConfirmEjectOpen] = useState(false);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [resetConfirmText, setResetConfirmText] = useState("");
  const [jsonlPreview, setJsonlPreview] = useState(null);

  // Merge live passive telemetry (e.g. gateway_status) with active query results
  const effectiveInfo = useMemo(() => {
    if (sdInfo) return sdInfo;
    if (!initialStatus) return null;
    const totalKb =
      initialStatus.total_kb != null
        ? Number(initialStatus.total_kb)
        : initialStatus.sdTotalMb != null
          ? Math.round(Number(initialStatus.sdTotalMb) * 1024)
          : 0;
    const freeKb =
      initialStatus.free_kb != null
        ? Number(initialStatus.free_kb)
        : initialStatus.sdFreeMb != null
          ? Math.round(Number(initialStatus.sdFreeMb) * 1024)
          : 0;
    return {
      state: initialStatus.state || initialStatus.sdState || (initialStatus.sdReady ? "mounted" : "unknown"),
      mounted: Boolean(initialStatus.mounted ?? initialStatus.sdReady),
      total_kb: totalKb,
      free_kb: freeKb,
      used_pct: Number(initialStatus.used_pct ?? initialStatus.sdUsedPct ?? 0),
      boot_cnt: Number(initialStatus.boot_cnt ?? initialStatus.sdBootCnt ?? 0),
      outage_count: Number(initialStatus.outage_count ?? initialStatus.outageCount ?? 0),
      replayed_frames: Number(initialStatus.replayed_frames ?? initialStatus.sdReplayedFrames ?? 0),
      cur_dir: initialStatus.cur_dir || initialStatus.sdCurDir || "",
      cur_file: initialStatus.cur_file || initialStatus.sdCurFile || "",
    };
  }, [sdInfo, initialStatus]);

  // Reset component state when switching between different nodes or gateways
  useEffect(() => {
    cancelDownloadRef.current = true;
    setSdInfo(null);
    setFiles([]);
    setTotalFiles(0);
    setFeedback(null);
    setDownloadState(null);
  }, [scope, gwId, targetMac]);

  const sendSdRequest = useCallback(
    (payload, timeoutMs = 8000) =>
      new Promise((resolve, reject) => {
        if (!wsOpen || !sendMessage) {
          reject(new Error(tr("WebSocket is disconnected.", "Mất kết nối WebSocket.")));
          return;
        }
        reqSeqRef.current += 1;
        const reqId = `sd_${Date.now().toString(36)}_${reqSeqRef.current}`;
        const cmd = {
          type: "sd_cmd",
          scope,
          req_id: reqId,
          ...payload,
        };
        if (gwId && gwId !== "all") cmd.gw_id = gwId;
        if (scope === "node" && targetMac) cmd.target = targetMac;

        const timer = setTimeout(() => {
          pendingRef.current.delete(reqId);
          reject(
            new Error(
              tr(
                "Timed out waiting for device SD response.",
                "Quá thời gian chờ phản hồi thẻ SD từ thiết bị."
              )
            )
          );
        }, timeoutMs);

        pendingRef.current.set(reqId, { resolve, reject, timer });
        const ok = sendMessage(cmd);
        if (!ok) {
          clearTimeout(timer);
          pendingRef.current.delete(reqId);
          reject(new Error(tr("Failed to send WebSocket command.", "Không gửi được lệnh qua WebSocket.")));
        }
      }),
    [wsOpen, sendMessage, scope, gwId, targetMac, tr]
  );

  const applyRespToStatus = useCallback((resp) => {
    if (!resp || typeof resp !== "object") return;
    if (resp.state === undefined && resp.total_kb === undefined && resp.mounted === undefined) return;
    setSdInfo((prev) => ({
      ...(prev || {}),
      state: resp.state ?? prev?.state ?? "unknown",
      mounted: resp.mounted !== undefined ? Boolean(resp.mounted) : Boolean(prev?.mounted),
      total_kb: resp.total_kb != null ? Number(resp.total_kb) : (prev?.total_kb ?? 0),
      free_kb: resp.free_kb != null ? Number(resp.free_kb) : (prev?.free_kb ?? 0),
      used_pct: resp.used_pct != null ? Number(resp.used_pct) : (prev?.used_pct ?? 0),
      boot_cnt: resp.boot_cnt != null ? Number(resp.boot_cnt) : (prev?.boot_cnt ?? 0),
      outage_count: resp.outage_count != null ? Number(resp.outage_count) : (prev?.outage_count ?? 0),
      replayed_frames:
        resp.replayed_frames != null ? Number(resp.replayed_frames) : (prev?.replayed_frames ?? 0),
      cur_dir: resp.cur_dir !== undefined ? String(resp.cur_dir) : (prev?.cur_dir ?? ""),
      cur_file: resp.cur_file !== undefined ? String(resp.cur_file) : (prev?.cur_file ?? ""),
    }));
  }, []);

  const handleRefreshAndList = useCallback(async () => {
    setBusyAction("list");
    setFeedback(null);
    try {
      const statusResp = await sendSdRequest({ action: "status" }, 8000);
      if (statusResp.error === "NO_GATEWAY_CONNECTED") {
        throw new Error(tr("No Gateway connected to WebSocket server.", "Chưa có Gateway kết nối tới server."));
      }
      applyRespToStatus(statusResp);

      if (!statusResp.mounted) {
        setFiles([]);
        setTotalFiles(0);
        setFeedback({
          tone: statusResp.state === "ejected" ? "info" : "warning",
          text:
            statusResp.state === "ejected"
              ? tr("SD card is safely unmounted.", "Thẻ SD đang ở trạng thái tháo an toàn (Ejected).")
              : tr("SD card is not mounted.", "Thẻ SD chưa được gắn hoặc không đọc được."),
        });
        return;
      }

      const collected = [];
      let page = 0;
      let hasMore = true;
      let total = 0;
      while (hasMore && page < 20) {
        const listResp = await sendSdRequest({ action: "list", page }, 9000);
        applyRespToStatus(listResp);
        if (!listResp.ok) break;
        const pageFiles = Array.isArray(listResp.files) ? listResp.files : [];
        collected.push(...pageFiles);
        total = Number(listResp.total ?? collected.length);
        hasMore = Boolean(listResp.has_more) && pageFiles.length > 0;
        page += 1;
        if (hasMore && scope === "node") {
          await new Promise((r) => setTimeout(r, 50));
        }
      }

      // Sort newest directories first, then SESSION.JSONL / DATA.MSB / RETRY.MSB
      collected.sort((a, b) => String(b.p || "").localeCompare(String(a.p || "")));
      setFiles(collected);
      setTotalFiles(total || collected.length);
      setFeedback({
        tone: "success",
        text: tr(
          `Loaded ${collected.length} file(s) from SD card.`,
          `Đã tải danh sách ${collected.length} file từ thẻ SD.`
        ),
      });
    } catch (err) {
      setFeedback({ tone: "error", text: err.message });
    } finally {
      setBusyAction("");
    }
  }, [sendSdRequest, applyRespToStatus, tr]);

  const refreshRef = useRef(handleRefreshAndList);
  refreshRef.current = handleRefreshAndList;

  // Subscribe to sd_resp and sd_chunk messages (both request/reply and unsolicited hardware sync)
  useEffect(() => {
    if (!subscribeSdEvents) return undefined;
    const pendingMap = pendingRef.current;
    const unsub = subscribeSdEvents((msg) => {
      const reqId = String(msg?.req_id || "");
      if (reqId) {
        const entry = pendingMap.get(reqId);
        if (entry) {
          clearTimeout(entry.timer);
          pendingMap.delete(reqId);
          entry.resolve(msg);
          return;
        }
      }

      // Handle unsolicited live sync (e.g. BACK >= 3s Safe Eject / Remount on Node hardware)
      if (msg?.type === "sd_resp" && msg.scope === scope) {
        const matchesNode =
          scope === "node" &&
          targetMac &&
          String(msg.mac || "").trim().toUpperCase() === String(targetMac).trim().toUpperCase();
        const matchesGw =
          scope === "gateway" &&
          (!gwId ||
            gwId === "all" ||
            String(msg.gw_id || "").trim().toUpperCase() === String(gwId).trim().toUpperCase());

        if (matchesNode || matchesGw) {
          applyRespToStatus(msg);
          const nextState = String(msg.state || "").toLowerCase();
          if (nextState === "ejected") {
            setFiles([]);
            setTotalFiles(0);
            setFeedback({
              tone: "info",
              text: tr(
                "SD card was safely unmounted on the device (synced live).",
                "Thẻ SD vừa được tháo an toàn trên thiết bị (đã đồng bộ trực tiếp)."
              ),
            });
          } else if (nextState === "mounted" && msg.action === "sync") {
            setFeedback({
              tone: "success",
              text: tr(
                "SD card remounted on device — refreshing file list...",
                "Thẻ SD vừa được gắn lại trên thiết bị — đang đồng bộ danh sách file..."
              ),
            });
            refreshRef.current();
          }
        }
      }
    });
    return () => {
      unsub();
      pendingMap.forEach((entry) => {
        clearTimeout(entry.timer);
        entry.reject(new Error("Component unmounted"));
      });
      pendingMap.clear();
    };
  }, [subscribeSdEvents, scope, gwId, targetMac, applyRespToStatus, tr]);

  // Auto-query SD status and file list when panel mounts or target changes
  useEffect(() => {
    if (!wsOpen) return;
    if (scope === "node" && !targetMac) return;
    refreshRef.current();
  }, [wsOpen, scope, gwId, targetMac]);

  const handleSafeEject = async () => {
    setConfirmEjectOpen(false);
    setBusyAction("eject");
    setFeedback(null);
    try {
      const resp = await sendSdRequest({ action: "eject" }, 12000);
      applyRespToStatus(resp);
      if (resp.ok) {
        setFiles([]);
        setTotalFiles(0);
        setFeedback({
          tone: "info",
          text: tr(
            "SD card flushed, session closed cleanly, and unmounted. Safe to remove.",
            "Đã xả toàn bộ RAM, chốt SESSION.JSONL và tháo thẻ an toàn. Có thể rút thẻ nhớ."
          ),
        });
      } else {
        setFeedback({
          tone: "warning",
          text: tr("Safe eject returned an error.", "Lệnh tháo thẻ an toàn báo lỗi."),
        });
      }
    } catch (err) {
      setFeedback({ tone: "error", text: err.message });
    } finally {
      setBusyAction("");
    }
  };

  const handleRemount = async () => {
    setBusyAction("mount");
    setFeedback(null);
    try {
      const resp = await sendSdRequest({ action: "mount" }, 12000);
      applyRespToStatus(resp);
      if (resp.ok && resp.mounted) {
        setFeedback({
          tone: "success",
          text: tr("SD card mounted successfully. Refreshing file list...", "Gắn lại thẻ SD thành công!"),
        });
        // Immediately list files after successful mount
        setBusyAction("");
        await handleRefreshAndList();
        return;
      }
      setFeedback({
        tone: "error",
        text: tr(
          "Failed to mount SD card. Please check card insertion.",
          "Không thể gắn lại thẻ SD. Vui lòng kiểm tra xem thẻ đã cắm chặt chưa."
        ),
      });
    } catch (err) {
      setFeedback({ tone: "error", text: err.message });
    } finally {
      setBusyAction("");
    }
  };

  const handleResetCard = async () => {
    setConfirmResetOpen(false);
    setResetConfirmText("");
    setBusyAction("reset");
    setFeedback(null);
    try {
      const resp = await sendSdRequest({ action: "reset" }, 20000);
      applyRespToStatus(resp);
      if (resp.ok) {
        setFiles([]);
        setTotalFiles(0);
        setFeedback({
          tone: "success",
          text: tr(
            `SD card reset complete (${resp.deleted || 0} entries deleted). Ready for new session.`,
            `Đã reset thẻ nhớ thành công (xóa ${resp.deleted || 0} mục dữ liệu). Sẵn sàng ghi phiên mới.`
          ),
        });
      } else {
        setFeedback({
          tone: "error",
          text: tr("SD reset failed.", "Reset thẻ nhớ thất bại."),
        });
      }
    } catch (err) {
      setFeedback({ tone: "error", text: err.message });
    } finally {
      setBusyAction("");
    }
  };

  const downloadFileChunks = async (fileEntry) => {
    const relPath = fileEntry.p;
    const expectedSize = Number(fileEntry.s || 0);
    const chunkSize = scope === "gateway" ? 1800 : 420;
    const chunks = [];
    let totalReceived = 0;
    let fileSize = expectedSize;
    let offset = 0;
    let eof = false;
    const startMs = Date.now();

    cancelDownloadRef.current = false;
    setDownloadState({
      path: relPath,
      received: 0,
      total: expectedSize,
      pct: 0,
      kbps: 0,
    });

    while (!eof) {
      if (cancelDownloadRef.current) {
        throw new Error(tr("Download cancelled by user.", "Đã hủy tải file."));
      }

      let resp = null;
      let lastErr = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          resp = await sendSdRequest(
            {
              action: "download",
              path: relPath,
              offset,
              chunk_size: chunkSize,
            },
            10000
          );
          if (resp && resp.ok) break;
          lastErr = new Error(resp?.error || "Chunk read error");
        } catch (err) {
          lastErr = err;
        }
      }

      if (!resp || !resp.ok) {
        throw lastErr || new Error(tr("Failed to read chunk from SD.", "Lỗi đọc gói dữ liệu từ thẻ SD."));
      }

      const bytes = base64ToUint8Array(resp.b64 || "");
      if (bytes.length > 0) {
        chunks.push(bytes);
        totalReceived += bytes.length;
        offset += bytes.length;
      }
      if (resp.size != null && Number(resp.size) > 0) {
        fileSize = Number(resp.size);
      }
      eof = Boolean(resp.eof) || bytes.length === 0 || (fileSize > 0 && offset >= fileSize);

      const elapsedSec = Math.max(0.1, (Date.now() - startMs) / 1000);
      const pct = fileSize > 0 ? Math.min(100, Math.round((totalReceived / fileSize) * 100)) : eof ? 100 : 0;
      setDownloadState({
        path: relPath,
        received: totalReceived,
        total: fileSize || totalReceived,
        pct,
        kbps: Number((totalReceived / 1024 / elapsedSec).toFixed(1)),
      });
    }

    const merged = new Uint8Array(totalReceived);
    let pos = 0;
    for (const c of chunks) {
      merged.set(c, pos);
      pos += c.length;
    }
    return merged;
  };

  const handleDownloadAction = async (fileEntry, mode) => {
    setBusyAction(`dl:${fileEntry.p}`);
    setFeedback(null);
    const idPrefix = scope === "node" ? String(targetMac || "node").replace(/:/g, "") : gwId || "gateway";
    try {
      const bytes = await downloadFileChunks(fileEntry);
      const baseDownloadName = sanitizeDownloadName(fileEntry.p, idPrefix);

      if (mode === "raw") {
        const mime = /\.jsonl$/i.test(fileEntry.p) ? "application/x-ndjson;charset=utf-8" : "application/octet-stream";
        triggerBinaryDownload(bytes, baseDownloadName, mime);
        setFeedback({
          tone: "success",
          text: tr(
            `Downloaded ${fileEntry.p} (${formatBytes(bytes.length)}).`,
            `Đã tải xong ${fileEntry.p} (${formatBytes(bytes.length)}).`
          ),
        });
      } else if (mode === "xlsx") {
        const decoded = decodeMsbBuffer(bytes, fileEntry.p);
        if (decoded.sensorRows.length > 0 || decoded.statusRows.length > 0) {
          const outName = buildStandardExportFileName(decoded, {
            nodeName: deviceLabel,
            fallbackId: scope === "gateway" ? gwId : "",
            bootCnt: effectiveInfo?.boot_cnt || 0,
            ext: "xlsx",
          });
          const info = triggerExcelWorkbookDownload(decoded, outName, {
            includeSourceFile: false,
          });
          setFeedback({
            tone: "success",
            text: tr(
              `Exported ${outName} (${info.sheetCount} sheets: ${info.sheetNames.join(", ")}).`,
              `Đã xuất ${outName} (${info.sheetCount} sheet riêng theo từng Port: ${info.sheetNames.join(", ")}).`
            ),
          });
        } else {
          setFeedback({
            tone: "warning",
            text: tr(
              "Downloaded file contained 0 decodable MSBIN frames.",
              "File tải về không chứa bản tin MSBIN hợp lệ nào."
            ),
          });
        }
      } else if (mode === "csv") {
        const decoded = decodeMsbBuffer(bytes, fileEntry.p);
        if (decoded.sensorRows.length > 0) {
          const outName = buildStandardExportFileName(decoded, {
            nodeName: deviceLabel,
            fallbackId: scope === "gateway" ? gwId : "",
            bootCnt: effectiveInfo?.boot_cnt || 0,
            ext: "csv",
          });
          const csv = buildSensorCsvFromDecoded(decoded, false);
          triggerCsvDownload(csv, outName);
          setFeedback({
            tone: "success",
            text: tr(
              `Decoded ${decoded.sensorRows.length.toLocaleString()} sensor rows (${decoded.offlineFrames} offline-marked) → ${outName}.`,
              `Đã giải mã ${decoded.sensorRows.length.toLocaleString()} dòng cảm biến (${decoded.offlineFrames} bản tin mất kết nối) → ${outName}.`
            ),
          });
        } else if (decoded.statusRows.length > 0) {
          const outName = buildStandardExportFileName(decoded, {
            nodeName: deviceLabel,
            fallbackId: scope === "gateway" ? gwId : "",
            bootCnt: effectiveInfo?.boot_cnt || 0,
            ext: "csv",
          }).replace(/\.csv$/, "_status.csv");
          const csv = buildStatusCsvFromDecoded(decoded, false);
          triggerCsvDownload(csv, outName);
          setFeedback({
            tone: "success",
            text: tr(
              `Decoded ${decoded.statusRows.length.toLocaleString()} status frames → ${outName}.`,
              `Đã giải mã ${decoded.statusRows.length.toLocaleString()} bản tin trạng thái → ${outName}.`
            ),
          });
        } else {
          setFeedback({
            tone: "warning",
            text: tr(
              "Downloaded file contained 0 decodable MSBIN frames.",
              "File tải về không chứa bản tin MSBIN hợp lệ nào."
            ),
          });
        }
      } else if (mode === "view_jsonl") {
        const text = new TextDecoder("utf-8").decode(bytes);
        const parsed = parseSessionJsonlText(text, fileEntry.p);
        setJsonlPreview({
          path: fileEntry.p,
          events: parsed.events,
          badLines: parsed.badLines,
          rawText: text,
        });
      }
    } catch (err) {
      setFeedback({ tone: "error", text: err.message });
    } finally {
      setDownloadState(null);
      setBusyAction("");
    }
  };

  const totalKb = effectiveInfo?.total_kb || 0;
  const freeKb = effectiveInfo?.free_kb || 0;
  const usedKb = Math.max(0, totalKb - freeKb);
  const usedPct =
    effectiveInfo?.used_pct != null && Number.isFinite(Number(effectiveInfo.used_pct))
      ? Math.max(0, Math.min(100, Number(effectiveInfo.used_pct)))
      : totalKb > 0
        ? Math.min(100, Math.round((usedKb * 100) / totalKb))
        : 0;
  const freePct = totalKb > 0 ? Math.max(0, 100 - usedPct) : 0;
  const isAtCap80 = usedPct >= 80 || effectiveInfo?.state === "low" || effectiveInfo?.state === "full";
  const badge = stateBadgeMeta(effectiveInfo?.state, usedPct, tr);
  const isBusy = Boolean(busyAction);
  const isMounted = Boolean(effectiveInfo?.mounted);
  const canOperate = Boolean(wsOpen) && !isBusy;

  return (
    <Box sx={panelSx}>
      {/* Header */}
      <Box
        sx={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: 1.5,
          mb: 2,
        }}
      >
        <Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
            <IoHardwareChipOutline size={18} color={TOKENS.accent} />
            <Typography component="h3" sx={sectionTitleSx}>
              {title ||
                (scope === "gateway"
                  ? tr("Gateway SD Card Storage", "Quản lý thẻ nhớ SD Gateway")
                  : tr("Node SD Card Storage", "Quản lý thẻ nhớ SD Node"))}
            </Typography>
            <Box component="span" sx={statusBadgeSx(badge.tone)}>
              {badge.label}
            </Box>
          </Box>
          <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.4 }}>
            {scope === "node"
              ? tr(
                  "80% ring-buffer policy, 10 MB split, 1 KB / 2 s fsync (/data/YYMMDD/*.msb + /log/ + /outbox/pending.idx). Hold BACK ≥ 3s on Node hardware for local safe eject.",
                  "Chính sách xoay vòng 80% dung lượng, tách file 10 MB, flush 1 KB / 2s (/data/YYMMDD/*.msb + /log/ + /outbox/pending.idx). Giữ nút BACK ≥ 3s trên Node để tháo thẻ trực tiếp."
                )
              : tr(
                  "80% ring-buffer policy, 10 MB split, 1 KB / 2 s fsync (/data/YYMMDD/*.msb + /log/ + /outbox/pending.idx). Download data before resetting the card.",
                  "Chính sách xoay vòng 80% dung lượng, tách file 10 MB, flush 1 KB / 2s (/data/YYMMDD/*.msb + /log/ + /outbox/pending.idx). Tải dữ liệu về trước khi reset thẻ."
                )}
          </Typography>
        </Box>

        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
          <Button
            size="small"
            disabled={!canOperate}
            onClick={handleRefreshAndList}
            startIcon={<IoRefreshOutline size={14} />}
            sx={primaryBtnSx}
          >
            {busyAction === "list"
              ? tr("Loading...", "Đang tải...")
              : tr("Refresh & List Files", "Kiểm tra & Tải danh sách")}
          </Button>
          {isMounted ? (
            <Button
              size="small"
              disabled={!canOperate}
              onClick={() => setConfirmEjectOpen(true)}
              startIcon={<IoPowerOutline size={14} />}
              sx={secondaryBtnSx}
            >
              {busyAction === "eject" ? tr("Ejecting...", "Đang tháo...") : tr("Safe Eject", "Tháo thẻ an toàn")}
            </Button>
          ) : (
            <Button
              size="small"
              disabled={!canOperate}
              onClick={handleRemount}
              startIcon={<IoPowerOutline size={14} />}
              sx={secondaryBtnSx}
            >
              {busyAction === "mount" ? tr("Mounting...", "Đang gắn...") : tr("Remount SD", "Gắn lại thẻ")}
            </Button>
          )}
          <Button
            size="small"
            disabled={!canOperate || !isMounted}
            onClick={() => {
              setResetConfirmText("");
              setConfirmResetOpen(true);
            }}
            startIcon={<IoTrashOutline size={14} />}
            sx={dangerBtnSx}
          >
            {busyAction === "reset" ? tr("Resetting...", "Đang xóa...") : tr("Reset SD", "Reset thẻ nhớ")}
          </Button>
        </Box>
      </Box>

      {/* Ring-Buffer >=80% / Full Warning Banner */}
      {isAtCap80 && (
        <Box
          sx={{
            mb: 2,
            p: 1.25,
            borderRadius: "8px",
            display: "flex",
            alignItems: "center",
            gap: 1,
            backgroundColor: TOKENS.errorTint,
            border: `1px solid ${TOKENS.errorBorder}`,
          }}
        >
          <IoWarningOutline size={18} color={TOKENS.error} />
          <Typography
            sx={{
              fontSize: "0.8125rem",
              color: TOKENS.error,
              fontWeight: 600,
            }}
          >
            {effectiveInfo?.state === "full"
              ? tr(
                  "SD card free space is below 2% with no older files to prune. Logging paused — download files and reset the SD card.",
                  "Dung lượng trống thẻ SD dưới 2% và không còn file cũ để xoay vòng. Đã TẠM DỪNG GHI — hãy tải dữ liệu về rồi nhấn Reset thẻ nhớ."
                )
              : tr(
                  `SD card usage has reached ${usedPct}% (≥80% ring-buffer ceiling). Oldest .MSB files are being overwritten automatically; alerts repeat every 6 hours until freed.`,
                  `Bộ nhớ thẻ SD đã đạt ${usedPct}% (mức trần xoay vòng 80%). Hệ thống đang tự động ghi đè xóa file .MSB cũ nhất và nhắc cảnh báo mỗi 6 tiếng cho đến khi tải/reset thẻ.`
                )}
          </Typography>
        </Box>
      )}

      {/* Status & Capacity Cards */}
      <Grid container spacing={1.5} mb={2}>
        <Grid item xs={12} md={5}>
          <Box
            sx={{
              ...wellSx,
              height: "100%",
              ...(isAtCap80
                ? { borderColor: TOKENS.errorBorder, backgroundColor: TOKENS.errorTint }
                : {}),
            }}
          >
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
              <Typography sx={{ ...labelCapsSx, color: isAtCap80 ? TOKENS.error : labelCapsSx.color }}>
                {tr("Capacity", "Dung lượng thẻ")}
              </Typography>
              <Typography
                sx={{
                  fontSize: "0.75rem",
                  fontWeight: isAtCap80 ? 700 : 500,
                  color: isAtCap80 ? TOKENS.error : TOKENS.textSecondary,
                  ...monoSx,
                }}
              >
                {totalKb > 0
                  ? `${formatKbToMbOrGb(usedKb)} / ${formatKbToMbOrGb(totalKb)}`
                  : "0 MB"}
              </Typography>
            </Box>
            <LinearProgress
              variant="determinate"
              value={usedPct}
              sx={{
                mt: 1,
                mb: 0.75,
                height: 7,
                borderRadius: 4,
                backgroundColor: TOKENS.borderSubtle,
                "& .MuiLinearProgress-bar": {
                  backgroundColor: isAtCap80
                    ? TOKENS.error
                    : usedPct >= 65
                      ? TOKENS.warning
                      : TOKENS.accent,
                },
              }}
            />
            <Box sx={{ display: "flex", justifyContent: "space-between", fontSize: "0.75rem", ...monoSx }}>
              <span
                style={{
                  color: isAtCap80 ? TOKENS.error : TOKENS.textSecondary,
                  fontWeight: isAtCap80 ? 700 : 400,
                }}
              >
                {tr("Used", "Đã dùng")}: {usedPct}%
              </span>
              <span
                style={{
                  color: isAtCap80 ? TOKENS.error : TOKENS.success,
                  fontWeight: isAtCap80 ? 600 : 400,
                }}
              >
                {tr("Free", "Trống")}: {formatKbToMbOrGb(freeKb)} ({freePct}%)
              </span>
            </Box>
          </Box>
        </Grid>

        <Grid item xs={6} sm={4} md={2}>
          <Box sx={{ ...wellSx, height: "100%" }}>
            <Typography sx={labelCapsSx}>{tr("Boot #", "Lần khởi động")}</Typography>
            <Typography sx={{ fontSize: "1.1rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.5, ...monoSx }}>
              {effectiveInfo?.boot_cnt ? `#${effectiveInfo.boot_cnt}` : "—"}
            </Typography>
            <Typography sx={{ fontSize: "0.72rem", color: TOKENS.textMuted, mt: 0.25 }}>
              {tr("Outages", "Mất mạng")}: {effectiveInfo?.outage_count ?? 0}
            </Typography>
          </Box>
        </Grid>

        <Grid item xs={6} sm={8} md={5}>
          <Box sx={{ ...wellSx, height: "100%" }}>
            <Typography sx={labelCapsSx}>{tr("Active Folder / File", "Thư mục / File đang ghi")}</Typography>
            <Typography
              sx={{
                fontSize: "0.8125rem",
                fontWeight: 600,
                color: TOKENS.textPrimary,
                mt: 0.5,
                wordBreak: "break-all",
                ...monoSx,
              }}
            >
              {effectiveInfo?.cur_dir
                ? `${effectiveInfo.cur_dir}/${effectiveInfo.cur_file || "DATA.MSB"}`
                : "—"}
            </Typography>
            <Typography sx={{ fontSize: "0.72rem", color: TOKENS.textMuted, mt: 0.25, ...monoSx }}>
              {tr("Replayed frames", "Đã gửi bù")}: {effectiveInfo?.replayed_frames ?? 0}
              {!online ? ` · ${tr("Device offline", "Thiết bị đang Offline")}` : ""}
            </Typography>
          </Box>
        </Grid>
      </Grid>

      {/* Active Download Progress Bar */}
      {downloadState && (
        <Box
          sx={{
            ...wellSx,
            mb: 2,
            borderColor: TOKENS.accentBorder,
            backgroundColor: TOKENS.accentTint,
          }}
        >
          <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 1, mb: 0.75 }}>
            <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textPrimary, ...monoSx }}>
              {tr("Downloading", "Đang tải")}: {downloadState.path}
            </Typography>
            <Button
              size="small"
              onClick={() => {
                cancelDownloadRef.current = true;
              }}
              sx={{ ...dangerBtnSx, py: 0.2, px: 1, fontSize: "0.72rem" }}
            >
              {tr("Cancel", "Hủy")}
            </Button>
          </Box>
          <LinearProgress
            variant="determinate"
            value={downloadState.pct}
            sx={{
              height: 6,
              borderRadius: 3,
              backgroundColor: TOKENS.borderSubtle,
              "& .MuiLinearProgress-bar": { backgroundColor: TOKENS.accent },
            }}
          />
          <Box sx={{ display: "flex", justifyContent: "space-between", mt: 0.6, fontSize: "0.72rem", color: TOKENS.textSecondary, ...monoSx }}>
            <span>
              {formatBytes(downloadState.received)} / {formatBytes(downloadState.total)} ({downloadState.pct}%)
            </span>
            <span>{downloadState.kbps} KB/s</span>
          </Box>
        </Box>
      )}

      {/* Feedback Banner */}
      {feedback && (
        <Box
          sx={{
            mb: 2,
            px: 1.5,
            py: 1,
            borderRadius: "8px",
            fontSize: "0.8125rem",
            backgroundColor:
              feedback.tone === "error"
                ? TOKENS.errorTint
                : feedback.tone === "warning"
                  ? TOKENS.warningTint
                  : feedback.tone === "info"
                    ? TOKENS.accentTint
                    : TOKENS.successTint,
            border: `1px solid ${
              feedback.tone === "error"
                ? TOKENS.errorBorder
                : feedback.tone === "warning"
                  ? TOKENS.warningBorder
                  : feedback.tone === "info"
                    ? TOKENS.accentBorder
                    : TOKENS.successBorder
            }`,
            color:
              feedback.tone === "error"
                ? TOKENS.error
                : feedback.tone === "warning"
                  ? TOKENS.warning
                  : feedback.tone === "info"
                    ? TOKENS.accent
                    : TOKENS.success,
          }}
        >
          {feedback.text}
        </Box>
      )}

      {/* File List Table */}
      <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 1 }}>
        <Typography sx={labelCapsSx}>
          {tr("Files on SD Card", "Danh sách file trên thẻ nhớ")} ({files.length}
          {totalFiles > files.length ? ` / ${totalFiles}` : ""})
        </Typography>
        <Typography sx={{ fontSize: "0.72rem", color: TOKENS.textMuted }}>
          {scope === "node"
            ? tr("Chunked over Mesh (~420B/pkt)", "Tải qua mạng Mesh (~420B/gói)")
            : tr("Chunked over WebSocket (~1.8KB/pkt)", "Tải trực tiếp qua WebSocket (~1.8KB/gói)")}
        </Typography>
      </Box>

      {files.length === 0 ? (
        <Box sx={{ ...wellSx, py: 3, textAlign: "center" }}>
          <IoFolderOpenOutline size={22} color={TOKENS.textMuted} />
          <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, mt: 0.75 }}>
            {tr(
              'Click "Refresh & List Files" to query the SD card directory from this device.',
              'Nhấn "Kiểm tra & Tải danh sách" để đọc danh sách file hiện có trên thẻ SD của thiết bị.'
            )}
          </Typography>
        </Box>
      ) : (
        <Box
          sx={{
            maxHeight: 320,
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
              fontSize: "0.78rem",
              "& th": {
                position: "sticky",
                top: 0,
                backgroundColor: TOKENS.bgElevated,
                color: TOKENS.textMuted,
                fontSize: "0.6875rem",
                fontWeight: 600,
                textTransform: "uppercase",
                letterSpacing: "0.05em",
                textAlign: "left",
                px: 1.5,
                py: 1,
                borderBottom: `1px solid ${TOKENS.borderDefault}`,
              },
              "& td": {
                px: 1.5,
                py: 0.85,
                borderBottom: `1px solid ${TOKENS.borderSubtle}`,
                color: TOKENS.textPrimary,
              },
              "& tbody tr:last-of-type td": { borderBottom: "none" },
              "& tbody tr:hover": { backgroundColor: TOKENS.bgHover },
            }}
          >
            <thead>
              <tr>
                <th>{tr("Path", "Đường dẫn")}</th>
                <th style={{ width: 110 }}>{tr("Size", "Dung lượng")}</th>
                <th style={{ width: 310, textAlign: "right" }}>{tr("Actions", "Thao tác")}</th>
              </tr>
            </thead>
            <tbody>
              {files.map((f) => {
                const isMsb = /\.msb$/i.test(f.p || "");
                const isJsonl = /\.jsonl$/i.test(f.p || "");
                const isRetry = /retry/i.test(f.p || "");
                return (
                  <tr key={f.p}>
                    <td style={{ fontFamily: TOKENS.fontMono }}>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 0.85 }}>
                        <IoDocumentTextOutline
                          size={14}
                          color={isJsonl ? TOKENS.accent : isRetry ? TOKENS.warning : TOKENS.success}
                        />
                        <span>{f.p}</span>
                      </Box>
                    </td>
                    <td style={{ fontFamily: TOKENS.fontMono, color: TOKENS.textSecondary, ...tabularSx }}>
                      {formatBytes(f.s)}
                    </td>
                    <td>
                      <Box sx={{ display: "flex", justifyContent: "flex-end", gap: 0.75, flexWrap: "wrap" }}>
                        {isMsb && (
                          <>
                            <Button
                              size="small"
                              disabled={!canOperate || Number(f.s) === 0}
                              onClick={() => handleDownloadAction(f, "xlsx")}
                              startIcon={<IoCloudDownloadOutline size={13} />}
                              sx={{ ...primaryBtnSx, py: 0.25, px: 1.1, fontSize: "0.72rem" }}
                            >
                              Excel
                            </Button>
                            <Button
                              size="small"
                              disabled={!canOperate || Number(f.s) === 0}
                              onClick={() => handleDownloadAction(f, "csv")}
                              startIcon={<IoCloudDownloadOutline size={13} />}
                              sx={{ ...secondaryBtnSx, py: 0.25, px: 1.1, fontSize: "0.72rem" }}
                            >
                              CSV
                            </Button>
                          </>
                        )}
                        {isJsonl && (
                          <Button
                            size="small"
                            disabled={!canOperate || Number(f.s) === 0}
                            onClick={() => handleDownloadAction(f, "view_jsonl")}
                            startIcon={<IoEyeOutline size={13} />}
                            sx={{ ...primaryBtnSx, py: 0.25, px: 1.1, fontSize: "0.72rem" }}
                          >
                            {tr("View", "Xem")}
                          </Button>
                        )}
                        <Button
                          size="small"
                          disabled={!canOperate || Number(f.s) === 0}
                          onClick={() => handleDownloadAction(f, "raw")}
                          startIcon={<IoCloudDownloadOutline size={13} />}
                          sx={{ ...secondaryBtnSx, py: 0.25, px: 1.1, fontSize: "0.72rem" }}
                        >
                          {isMsb ? ".MSB" : isJsonl ? ".JSONL" : tr("Raw", "Tải")}
                        </Button>
                      </Box>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Box>
        </Box>
      )}

      {/* Safe Eject Confirmation Dialog */}
      <Dialog
        open={confirmEjectOpen}
        onClose={() => setConfirmEjectOpen(false)}
        PaperProps={{ sx: { ...dialogPaperSx, width: "100%", maxWidth: 440 } }}
      >
        <DialogTitle sx={{ fontSize: "1rem", fontWeight: 600, color: TOKENS.textPrimary }}>
          {tr("Confirm Safe SD Card Eject", "Xác nhận tháo thẻ SD an toàn")}
        </DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: "0.875rem", color: TOKENS.textPrimary }}>
            {tr(
              "The device will drain all buffered RAM frames to the SD card, append session_end (closed_cleanly: true) to SESSION.JSONL, fsync FAT32, and cleanly unmount the filesystem.",
              "Thiết bị sẽ ghi nốt toàn bộ hàng đợi RAM xuống thẻ SD, chốt dòng session_end (closed_cleanly: true) vào SESSION.JSONL, đồng bộ FAT32 (fsync) và ngắt gắn thẻ (unmount) an toàn."
            )}
          </Typography>
          <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, mt: 1 }}>
            {tr(
              "Live telemetry over Mesh / WebSocket continues normally while the card is unmounted.",
              "Dữ liệu trực tiếp qua Mesh / WebSocket vẫn tiếp tục chạy bình thường trong lúc tháo thẻ."
            )}
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setConfirmEjectOpen(false)} sx={secondaryBtnSx}>
            {tr("Cancel", "Hủy")}
          </Button>
          <Button onClick={handleSafeEject} sx={primaryBtnSx}>
            {tr("Unmount SD Safely", "Tháo thẻ an toàn")}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Reset SD 2-Step Danger Confirmation Dialog */}
      <Dialog
        open={confirmResetOpen}
        onClose={() => setConfirmResetOpen(false)}
        PaperProps={{ sx: { ...dialogPaperSx, width: "100%", maxWidth: 460 } }}
      >
        <DialogTitle sx={{ fontSize: "1rem", fontWeight: 600, color: TOKENS.error }}>
          {tr("Reset SD Card — Delete All Recorded Data", "Reset thẻ nhớ — Xóa toàn bộ dữ liệu")}
        </DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: "0.875rem", color: TOKENS.textPrimary }}>
            {tr(
              "This permanently deletes /data, /log, /outbox/pending.idx (and any legacy folders) on the SD card while preserving the FAT32 filesystem.",
              "Thao tác này sẽ xóa vĩnh viễn toàn bộ thư mục /data, /log, /outbox/pending.idx (và dữ liệu cũ nếu có) trên thẻ nhớ, giữ nguyên định dạng FAT32."
            )}
          </Typography>
          <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.warning, mt: 1 }}>
            {tr(
              "Make sure you have downloaded any required .MSB / .CSV files first!",
              "Hãy chắc chắn bạn đã tải hết các file .MSB / .CSV cần thiết trước khi tiếp tục!"
            )}
          </Typography>
          <TextField
            fullWidth
            size="small"
            label={tr('Type "RESET" to confirm', 'Nhập "RESET" để xác nhận')}
            value={resetConfirmText}
            onChange={(e) => setResetConfirmText(e.target.value)}
            sx={{ ...filterInputSx, mt: 2 }}
          />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setConfirmResetOpen(false)} sx={secondaryBtnSx}>
            {tr("Cancel", "Hủy")}
          </Button>
          <Button
            disabled={resetConfirmText.trim().toUpperCase() !== "RESET"}
            onClick={handleResetCard}
            sx={dangerBtnSx}
          >
            {tr("Confirm Reset SD", "Xác nhận Reset thẻ")}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Inline SESSION.JSONL Viewer Dialog */}
      <Dialog
        open={Boolean(jsonlPreview)}
        onClose={() => setJsonlPreview(null)}
        maxWidth="md"
        fullWidth
        PaperProps={{ sx: dialogPaperSx }}
      >
        <DialogTitle sx={{ fontSize: "0.95rem", fontWeight: 600, color: TOKENS.textPrimary, ...monoSx }}>
          {jsonlPreview?.path} ({jsonlPreview?.events?.length || 0} {tr("events", "sự kiện")})
        </DialogTitle>
        <DialogContent>
          {jsonlPreview && (
            <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
              {jsonlPreview.events.map((ev, idx) => {
                const evName = String(ev.ev || "event");
                const tone =
                  evName === "prev_unclean_shutdown" ||
                  evName === "sd_full" ||
                  evName === "sd_cap_80pct" ||
                  evName === "ram_overflow"
                    ? "error"
                    : evName === "outage" ||
                        evName === "sd_low" ||
                        evName === "ring_prune" ||
                        evName === "tail_truncated"
                      ? "warning"
                      : evName === "session_end"
                        ? "success"
                        : "info";
                return (
                  <Box key={`${evName}-${idx}`} sx={{ ...wellSx, py: 1, px: 1.5 }}>
                    <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap", mb: 0.4 }}>
                      <Box component="span" sx={statusBadgeSx(tone)}>
                        {evName}
                      </Box>
                      {ev.ts && (
                        <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, ...monoSx }}>
                          {ev.ts}
                        </Typography>
                      )}
                      {(ev.boot != null || ev.boot_cnt != null) && (
                        <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, ...monoSx }}>
                          boot #{ev.boot ?? ev.boot_cnt}
                        </Typography>
                      )}
                      {(ev.dur_s != null || ev.duration_s != null) && (
                        <Typography sx={{ fontSize: "0.75rem", color: TOKENS.warning, ...monoSx }}>
                          {ev.dur_s ?? ev.duration_s}s · {ev.frames ?? ev.buffered_frames ?? 0} frames
                        </Typography>
                      )}
                    </Box>
                    <Typography
                      sx={{
                        fontSize: "0.72rem",
                        color: TOKENS.textSecondary,
                        wordBreak: "break-all",
                        ...monoSx,
                      }}
                    >
                      {JSON.stringify(
                        Object.fromEntries(
                          Object.entries(ev).filter(([k]) => !k.startsWith("_"))
                        )
                      )}
                    </Typography>
                  </Box>
                );
              })}
            </Box>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setJsonlPreview(null)} sx={secondaryBtnSx}>
            {tr("Close", "Đóng")}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

SdCardManagerPanel.propTypes = {
  scope: PropTypes.oneOf(["gateway", "node"]),
  gwId: PropTypes.string,
  targetMac: PropTypes.string,
  deviceLabel: PropTypes.string,
  initialStatus: PropTypes.object,
  online: PropTypes.bool,
  title: PropTypes.string,
};

export default SdCardManagerPanel;
