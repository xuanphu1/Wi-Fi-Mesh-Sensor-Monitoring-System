import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import Button from "@mui/material/Button";
import TextField from "@mui/material/TextField";
import MenuItem from "@mui/material/MenuItem";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import Select from "@mui/material/Select";
import {
  IoPlayOutline,
  IoStopOutline,
  IoDownloadOutline,
  IoTrashOutline,
  IoAlertCircleOutline,
  IoCheckmarkCircleOutline,
  IoSyncOutline,
  IoRadioOutline,
} from "react-icons/io5";

import {
  TOKENS,
  panelSx,
  monoSx,
  tabularSx,
  sectionTitleSx,
  labelCapsSx,
  statusBadgeSx,
  filterInputSx,
  selectMenuProps,
  primaryBtnSx,
  secondaryBtnSx,
  dangerBtnSx,
} from "assets/theme/surfaceStyles";
import { useLanguage } from "context/language";
import StressWaveformChart from "./StressWaveformChart";
import {
  StressRecordingBuffer,
  exportStressSessionToExcel,
  formatTimestampWithMs,
} from "./stressExcelExport";

const FREQ_PRESETS = [1, 10, 100, 500, 1000, 2000, 5000, 10000];

const DEFAULT_NODE_CFG = {
  freqHz: 1000,
  wave: "sine",
  encoding: "binary",
  sensorPort: 1,
};

function normalizeWaveName(rawWave, stressTest = true) {
  const s = String(rawWave || "").trim().toLowerCase();
  if (s === "sine" || s === "sin") return "sine";
  if (s === "triangle" || s === "tri") return "triangle";
  if (s === "off" || s === "none" || s === "sensor") return "off";
  return stressTest ? "triangle" : "off";
}

function normalizeMac(mac) {
  return String(mac || "").trim().toUpperCase();
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "0.0s";
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  const rem = (s % 60).toFixed(1);
  return `${m}m ${rem}s`;
}

function formatFreqCompact(hz) {
  const n = Number(hz);
  if (!Number.isFinite(n)) return "—";
  if (n >= 1000 && n % 1000 === 0) return `${n / 1000}k Hz`;
  return `${n.toLocaleString()} Hz`;
}

export default function StressTestSection({
  nodes = [],
  wsConnected = false,
  sendMessage,
  subscribeBurst,
  nodeFreqStates = {},
  onActiveCountChange,
}) {
  const { tr } = useLanguage();
  // Per-node config map: { [mac]: { freqHz, wave, encoding } }
  const [nodeConfigs, setNodeConfigs] = useState({});
  const [selectedMac, setSelectedMac] = useState("");
  const [manualMac, setManualMac] = useState("");
  const [activeSessionId, setActiveSessionId] = useState(null);
  const [feedback, setFeedback] = useState(null); // { tone: "info"|"success"|"error", text }
  const [renderTick, setRenderTick] = useState(0);

  // Sessions live in a ref so 10,000 Hz bursts mutate typed arrays with zero React lag
  const sessionsRef = useRef([]); // newest first
  const activeSessionByMacRef = useRef(new Map()); // MAC -> session object
  const dirtyRef = useRef(false);
  const nextSessionSeqRef = useRef(1);

  // Auto-dismiss non-error feedback after 4s so the workspace stays calm
  useEffect(() => {
    if (!feedback || feedback.tone === "error") return undefined;
    const t = setTimeout(() => setFeedback(null), 4000);
    return () => clearTimeout(t);
  }, [feedback]);

  // Merge discovered nodes + any MAC seen in stress sessions
  const knownNodes = useMemo(() => {
    const map = new Map();
    (Array.isArray(nodes) ? nodes : []).forEach((n) => {
      const mac = normalizeMac(n.mac || n.id || n.ip);
      if (!mac) return;
      map.set(mac, {
        mac,
        name: n.nodeName || n.name || mac,
        gwId: n.gw_id || "gw-default",
        meshLevel: n.meshLevel,
        online: Boolean(n.online),
        highRate: n.highRate || null,
        sensorPorts: Array.isArray(n.sensorPorts) ? n.sensorPorts : [],
      });
    });

    // Also include nodes seen via burst sessions (even if not yet in HTTP snapshot)
    sessionsRef.current.forEach((s) => {
      const mac = normalizeMac(s.mac);
      if (mac && !map.has(mac)) {
        map.set(mac, {
          mac,
          name: s.nodeName || mac,
          gwId: s.gwId || "gw-default",
          meshLevel: s.meshLevel ?? null,
          online: s.status === "running",
          highRate: null,
          sensorPorts: [],
        });
      }
    });

    return Array.from(map.values()).sort((a, b) => a.mac.localeCompare(b.mac));
  }, [nodes, renderTick]);

  // Default select first node automatically when available
  useEffect(() => {
    if (!selectedMac && knownNodes.length > 0) {
      setSelectedMac(knownNodes[0].mac);
    }
  }, [knownNodes, selectedMac]);

  const getConfigForMac = useCallback(
    (mac) => {
      const key = normalizeMac(mac) || "__DEFAULT__";
      const saved = nodeConfigs[key] || nodeConfigs.__DEFAULT__;
      if (saved) return saved;
      const running = activeSessionByMacRef.current.get(key);
      if (running) {
        return {
          ...DEFAULT_NODE_CFG,
          freqHz: running.targetHz || DEFAULT_NODE_CFG.freqHz,
          wave: running.wave || DEFAULT_NODE_CFG.wave,
          encoding: running.encoding || DEFAULT_NODE_CFG.encoding,
        };
      }
      const remote = nodeFreqStates[mac] || nodeFreqStates[key];
      if (
        remote &&
        remote.stress_test === true &&
        Number.isFinite(Number(remote.freq_hz)) &&
        Number(remote.freq_hz) > 0
      ) {
        return {
          ...DEFAULT_NODE_CFG,
          freqHz: Number(remote.freq_hz),
          wave: remote.wave
            ? normalizeWaveName(remote.wave, true)
            : DEFAULT_NODE_CFG.wave,
        };
      }
      return DEFAULT_NODE_CFG;
    },
    [nodeConfigs, nodeFreqStates]
  );

  const updateConfigForMac = (mac, patch) => {
    const key = normalizeMac(mac) || "__DEFAULT__";
    setNodeConfigs((prev) => ({
      ...prev,
      [key]: {
        ...(prev[key] || prev.__DEFAULT__ || DEFAULT_NODE_CFG),
        ...patch,
      },
    }));
  };

  // Notify parent tab badge about active running stress tests
  const notifyActiveCount = useCallback(() => {
    if (typeof onActiveCountChange === "function") {
      onActiveCountChange(activeSessionByMacRef.current.size);
    }
  }, [onActiveCountChange]);

  // Keep Web synchronized with node_freq_status updates reported from hardware (OLED / set_mode ACK)
  useEffect(() => {
    if (!nodeFreqStates || typeof nodeFreqStates !== "object") return;
    const nowMs = Date.now();
    let changed = false;

    Object.entries(nodeFreqStates).forEach(([rawKey, st]) => {
      if (!st || typeof st !== "object") return;
      const mac = normalizeMac(st.mac || rawKey);
      if (!mac) return;

      const running = activeSessionByMacRef.current.get(mac);
      if (st.stress_test === false) {
        const justStartedByWeb =
          running &&
          running.initiatedByWebAtMs &&
          nowMs - running.initiatedByWebAtMs < 2000;
        if (running && running.status === "running" && !justStartedByWeb) {
          running.status = "completed";
          running.stoppedAtMs = nowMs;
          activeSessionByMacRef.current.delete(mac);
          changed = true;
        }
      } else if (st.stress_test === true && Number(st.freq_hz) > 0) {
        const hwFreq = Math.max(1, Math.min(10000, Math.round(Number(st.freq_hz))));
        const hwWave = st.wave ? normalizeWaveName(st.wave, true) : null;
        if (running && running.status === "running") {
          const justStartedByWeb =
            running.initiatedByWebAtMs &&
            !running.confirmed &&
            nowMs - running.initiatedByWebAtMs < 2000;
          if (!justStartedByWeb) {
            running.targetHz = hwFreq;
            if (hwWave) running.wave = hwWave;
          }
        }
      }
    });

    if (changed) {
      notifyActiveCount();
      setRenderTick((t) => t + 1);
    }
  }, [nodeFreqStates, notifyActiveCount]);

  // Subscribe to raw WebSocket burst stream (1..10,000 Hz)
  useEffect(() => {
    if (typeof subscribeBurst !== "function") return undefined;

    const unsub = subscribeBurst((burst) => {
      const mac = normalizeMac(burst.mac || burst.M);
      if (!mac) return;
      const samples = Array.isArray(burst.samples) ? burst.samples : [];
      if (samples.length === 0) return;

      const nowMs = Number.isFinite(burst.receivedAtMs) ? burst.receivedAtMs : Date.now();
      const seq = Number(burst.seq || 0);
      const rateHz = Number(burst.rateHz || burst.fs || 0);
      const burstWave = normalizeWaveName(burst.waveType, Boolean(burst.stressTest));

      let session = activeSessionByMacRef.current.get(mac);

      // Auto-attach a passive recording session if a node streams stress bursts externally (e.g. OLED menu)
      if (!session && burst.stressTest) {
        const nodeMeta = knownNodes.find((n) => n.mac === mac);
        session = {
          id: `st-${Date.now()}-${nextSessionSeqRef.current++}`,
          mac,
          nodeName: nodeMeta?.name || mac,
          gwId: burst.gw_id || nodeMeta?.gwId || "gw-default",
          meshLevel: burst.level ?? burst.n ?? nodeMeta?.meshLevel ?? null,
          targetHz: rateHz || 1000,
          wave: burstWave,
          encoding: burst.encoding === "msbin_v1" ? "binary" : burst.encoding || "binary",
          expectedHz: rateHz || 1000,
          expectedWave: burstWave,
          initiatedByWebAtMs: null,
          confirmed: true,
          status: "running",
          startedAtMs: nowMs,
          stoppedAtMs: null,
          lastFrameMs: nowMs,
          batchesRx: 0,
          lostBatches: 0,
          lastSeq: null,
          rateWindowStartMs: nowMs,
          rateWindowSamples: 0,
          actualHz: rateHz || 0,
          wireFormat: burst.encoding || "msbin_v1",
          buffer: new StressRecordingBuffer(),
        };
        activeSessionByMacRef.current.set(mac, session);
        sessionsRef.current = [session, ...sessionsRef.current].slice(0, 25);
        setActiveSessionId((prev) => prev || session.id);
        setSelectedMac((prev) => prev || mac);
        setNodeConfigs((prev) => ({
          ...prev,
          [mac]: {
            ...(prev[mac] || DEFAULT_NODE_CFG),
            freqHz: session.targetHz,
            wave: session.wave,
          },
        }));
        notifyActiveCount();
      }

      if (!session || session.status !== "running") return;

      // Filter stale in-flight packets right after Web issues a new set_mode
      if (
        !session.confirmed &&
        session.initiatedByWebAtMs &&
        nowMs - session.initiatedByWebAtMs < 2500
      ) {
        const rateMatches = rateHz <= 0 || rateHz === session.expectedHz;
        const waveMatches =
          !burst.waveType || burstWave === session.expectedWave;
        const portMatches =
          session.expectedWave !== "off" ||
          !session.expectedPort ||
          !Number(burst.port) ||
          Number(burst.port) === session.expectedPort;
        if (!rateMatches || !waveMatches || !portMatches) {
          return;
        }
        session.confirmed = true;
      } else if (!session.confirmed) {
        session.confirmed = true;
      }

      // If hardware changed mode externally (e.g. via OLED menu) mid-run, rotate cleanly
      const hwModeChanged =
        session.batchesRx > 0 &&
        ((rateHz > 0 && rateHz !== session.targetHz) ||
          (burst.waveType && burstWave !== session.wave));
      if (hwModeChanged) {
        const prevId = session.id;
        session.status = "completed";
        session.stoppedAtMs = nowMs;

        const nextSession = {
          id: `st-${Date.now()}-${nextSessionSeqRef.current++}`,
          mac,
          nodeName: session.nodeName,
          gwId: burst.gw_id || session.gwId,
          meshLevel: burst.level ?? burst.n ?? session.meshLevel,
          targetHz: rateHz > 0 ? rateHz : session.targetHz,
          wave: burst.waveType ? burstWave : session.wave,
          encoding: burst.encoding === "msbin_v1" ? "binary" : burst.encoding || session.encoding,
          expectedHz: rateHz > 0 ? rateHz : session.targetHz,
          expectedWave: burst.waveType ? burstWave : session.wave,
          initiatedByWebAtMs: null,
          confirmed: true,
          status: "running",
          startedAtMs: nowMs,
          stoppedAtMs: null,
          lastFrameMs: nowMs,
          batchesRx: 0,
          lostBatches: 0,
          lastSeq: null,
          rateWindowStartMs: nowMs,
          rateWindowSamples: 0,
          actualHz: rateHz || 0,
          wireFormat: burst.encoding || session.wireFormat,
          buffer: new StressRecordingBuffer(),
        };
        session = nextSession;
        activeSessionByMacRef.current.set(mac, session);
        sessionsRef.current = [session, ...sessionsRef.current].slice(0, 25);
        setActiveSessionId((cur) => (cur === prevId ? session.id : cur));
        setNodeConfigs((prev) => ({
          ...prev,
          [mac]: {
            ...(prev[mac] || DEFAULT_NODE_CFG),
            freqHz: session.targetHz,
            wave: session.wave,
          },
        }));
      }

      // Detect sequence gaps (packet loss)
      if (session.lastSeq !== null && seq > 0) {
        if (seq > session.lastSeq + 1) {
          const missing = seq - session.lastSeq - 1;
          session.lostBatches += missing;
          session.buffer.recordLossMark(session.lastSeq + 1, seq, missing, nowMs);
        }
      }
      if (seq > 0) session.lastSeq = seq;

      session.batchesRx += 1;
      session.lastFrameMs = nowMs;
      if (rateHz > 0) session.targetHz = rateHz;
      if (burst.waveType) session.wave = burstWave;
      if (Number(burst.port) > 0) session.sensorPort = Number(burst.port);
      if (burst.encoding) session.wireFormat = burst.encoding;
      if (burst.gw_id) session.gwId = burst.gw_id;

      session.buffer.appendBatch({
        samples,
        seq,
        rateHz: rateHz || session.targetHz || 1,
        batchArrivalMs: nowMs,
        serverRxMs: burst.serverRxMs,
        t0Ms: burst.t0Ms,
      });

      // Rolling 1-second actual Hz measurement
      session.rateWindowSamples += samples.length;
      const winElapsed = nowMs - session.rateWindowStartMs;
      if (winElapsed >= 900) {
        session.actualHz = (session.rateWindowSamples * 1000) / winElapsed;
        session.rateWindowStartMs = nowMs;
        session.rateWindowSamples = 0;
      }

      dirtyRef.current = true;
    });

    return unsub;
  }, [subscribeBurst, knownNodes, notifyActiveCount]);

  // Smooth ~8 FPS UI & waveform refresh loop when active/dirty
  useEffect(() => {
    const timer = setInterval(() => {
      if (dirtyRef.current || activeSessionByMacRef.current.size > 0) {
        dirtyRef.current = false;
        setRenderTick((t) => (t + 1) % 1_000_000);
      }
    }, 125);
    return () => clearInterval(timer);
  }, []);

  const handleStartStressTest = (targetMacInput, overrideCfg = null) => {
    const mac = normalizeMac(targetMacInput);
    if (!mac) {
      setFeedback({
        tone: "error",
        text: tr(
          "Select a target node or enter a MAC address first.",
          "Hãy chọn Node mục tiêu hoặc nhập địa chỉ MAC trước."
        ),
      });
      return;
    }

    const cfg = overrideCfg || getConfigForMac(mac);
    const freqHz = Math.max(1, Math.min(10000, Math.round(Number(cfg.freqHz) || 1000)));
    const wave = ["triangle", "sine", "off"].includes(cfg.wave) ? cfg.wave : "sine";
    const encoding = ["binary", "base64", "json"].includes(cfg.encoding) ? cfg.encoding : "binary";
    const sensorPort = Math.max(0, Math.min(3, Math.round(Number(cfg.sensorPort ?? 1))));

    setNodeConfigs((prev) => ({
      ...prev,
      [mac]: { freqHz, wave, encoding, sensorPort },
    }));

    const prevRunning = activeSessionByMacRef.current.get(mac);
    const isReconfigure = Boolean(prevRunning && prevRunning.status === "running");
    if (isReconfigure) {
      prevRunning.status = "completed";
      prevRunning.stoppedAtMs = Date.now();
    }

    const nodeMeta = knownNodes.find((n) => n.mac === mac);
    const nowMs = Date.now();
    const newSession = {
      id: `st-${nowMs}-${nextSessionSeqRef.current++}`,
      mac,
      nodeName: nodeMeta?.name || mac,
      gwId: nodeMeta?.gwId || "gw-default",
      meshLevel: nodeMeta?.meshLevel ?? null,
      targetHz: freqHz,
      wave,
      encoding,
      sensorPort,
      expectedHz: freqHz,
      expectedWave: wave,
      expectedPort: wave === "off" ? sensorPort : 0,
      initiatedByWebAtMs: nowMs,
      confirmed: false,
      status: "running",
      startedAtMs: nowMs,
      stoppedAtMs: null,
      lastFrameMs: null,
      batchesRx: 0,
      lostBatches: 0,
      lastSeq: null,
      rateWindowStartMs: nowMs,
      rateWindowSamples: 0,
      actualHz: 0,
      wireFormat: encoding === "binary" ? "msbin_v1" : encoding,
      buffer: new StressRecordingBuffer(),
    };

    activeSessionByMacRef.current.set(mac, newSession);
    sessionsRef.current = [newSession, ...sessionsRef.current].slice(0, 25);
    setSelectedMac(mac);
    setActiveSessionId(newSession.id);
    notifyActiveCount();

    const cmd = {
      type: "set_mode",
      target: mac,
      freq_hz: freqHz,
      stress_test: wave !== "off",
      wave,
      encoding,
      port: wave === "off" ? sensorPort : 0,
      timestamp: Math.floor(nowMs / 1000),
    };

    const sent = typeof sendMessage === "function" ? sendMessage(cmd) : false;
    const modeLabel = wave === "off" ? `Real Sensor · Port ${sensorPort || "Auto"}` : wave;
    setFeedback({
      tone: sent ? "success" : "error",
      text: sent
        ? tr(
            `${isReconfigure ? "Switched" : "Started"} ${freqHz.toLocaleString()} Hz · ${modeLabel} on ${mac}.`,
            `${isReconfigure ? "Đã chuyển" : "Đã bắt đầu"} ${freqHz.toLocaleString()} Hz · ${modeLabel} trên ${mac}.`
          )
        : tr(
            `WebSocket disconnected — could not dispatch command to ${mac}.`,
            `Mất kết nối WebSocket — không thể gửi lệnh xuống ${mac}.`
          ),
    });
    setRenderTick((t) => t + 1);
  };

  // Update config and immediately re-dispatch set_mode if this node is already running
  const applyConfigChange = (mac, patch, autoSendIfRunning = true) => {
    const key = normalizeMac(mac);
    const merged = {
      ...getConfigForMac(mac),
      ...patch,
    };
    updateConfigForMac(mac, patch);
    if (autoSendIfRunning && key && activeSessionByMacRef.current.has(key)) {
      handleStartStressTest(key, merged);
    }
  };

  const handleStopStressTest = (targetMacInput) => {
    const mac = normalizeMac(targetMacInput);
    if (!mac) return;

    const running = activeSessionByMacRef.current.get(mac);
    if (running) {
      running.status = "completed";
      running.stoppedAtMs = Date.now();
      activeSessionByMacRef.current.delete(mac);
      notifyActiveCount();
    }

    const cmd = {
      type: "set_mode",
      target: mac,
      freq_hz: 1,
      stress_test: false,
      wave: "off",
      encoding: "binary",
      timestamp: Math.floor(Date.now() / 1000),
    };
    const sent = typeof sendMessage === "function" ? sendMessage(cmd) : false;

    setFeedback({
      tone: sent ? "info" : "error",
      text: sent
        ? tr(
            `Stopped ${mac} (restored 1 Hz telemetry). Recording saved below.`,
            `Đã dừng ${mac} (khôi phục 1 Hz cảm biến thường). Bản ghi đã lưu bên dưới.`
          )
        : tr(
            `Stopped local recording for ${mac}, but WebSocket is disconnected.`,
            `Đã dừng ghi cục bộ cho ${mac}, nhưng WebSocket đang ngắt kết nối.`
          ),
    });
    setRenderTick((t) => t + 1);
  };

  const handleDownloadExcel = (session) => {
    if (!session || session.buffer.length === 0) return;
    try {
      const filename = exportStressSessionToExcel(session);
      setFeedback({
        tone: "success",
        text: tr(
          `Exported ${filename} (${session.buffer.length.toLocaleString()} samples).`,
          `Đã xuất file ${filename} (${session.buffer.length.toLocaleString()} mẫu).`
        ),
      });
    } catch (err) {
      setFeedback({
        tone: "error",
        text: tr(`Export failed: ${err.message}`, `Xuất file thất bại: ${err.message}`),
      });
    }
  };

  const handleDeleteSession = (sessionId) => {
    const target = sessionsRef.current.find((s) => s.id === sessionId);
    if (target && target.status === "running") {
      activeSessionByMacRef.current.delete(normalizeMac(target.mac));
      notifyActiveCount();
    }
    sessionsRef.current = sessionsRef.current.filter((s) => s.id !== sessionId);
    if (activeSessionId === sessionId) {
      setActiveSessionId(sessionsRef.current[0]?.id || null);
    }
    setRenderTick((t) => t + 1);
  };

  // Resolve currently viewed session in the Oscilloscope
  const viewedSession = useMemo(() => {
    const list = sessionsRef.current;
    if (activeSessionId) {
      const found = list.find((s) => s.id === activeSessionId);
      if (found) return found;
    }
    if (selectedMac) {
      const forNode = list.find((s) => normalizeMac(s.mac) === normalizeMac(selectedMac));
      if (forNode) return forNode;
    }
    return list[0] || null;
  }, [activeSessionId, selectedMac, renderTick]);

  const effectiveTargetMac = normalizeMac(selectedMac || manualMac);
  const currentCfg = getConfigForMac(effectiveTargetMac);
  const selectedNodeMeta = useMemo(
    () => knownNodes.find((n) => n.mac === effectiveTargetMac) || null,
    [knownNodes, effectiveTargetMac]
  );
  const availableSensorPorts = useMemo(() => {
    const detected = selectedNodeMeta?.sensorPorts || [];
    if (detected.length > 0) return detected;
    return [
      { port: 1, sensorName: "Port 1", fieldLabel: "", unit: "" },
      { port: 2, sensorName: "Port 2", fieldLabel: "", unit: "" },
      { port: 3, sensorName: "Port 3", fieldLabel: "", unit: "" },
    ];
  }, [selectedNodeMeta]);

  const runningSessionForTarget = effectiveTargetMac
    ? activeSessionByMacRef.current.get(effectiveTargetMac) || null
    : null;
  const isTargetRunning = Boolean(runningSessionForTarget);
  const hasPendingConfigDiff = Boolean(
    runningSessionForTarget &&
      (Number(currentCfg.freqHz) !== Number(runningSessionForTarget.targetHz) ||
        currentCfg.wave !== runningSessionForTarget.wave ||
        currentCfg.encoding !== runningSessionForTarget.encoding ||
        (currentCfg.wave === "off" &&
          Number(currentCfg.sensorPort ?? 1) !== Number(runningSessionForTarget.sensorPort ?? 1)))
  );
  const isViewingHistoricalWhileLive = Boolean(
    runningSessionForTarget && viewedSession && viewedSession.id !== runningSessionForTarget.id
  );

  const viewedStats = viewedSession ? viewedSession.buffer.getStats() : { min: null, max: null, avg: null };
  const viewedElapsedMs = viewedSession
    ? (viewedSession.stoppedAtMs || Date.now()) - viewedSession.startedAtMs
    : 0;
  const viewedTotalBatches = viewedSession
    ? viewedSession.batchesRx + viewedSession.lostBatches
    : 0;
  const viewedLossPct =
    viewedTotalBatches > 0 ? (viewedSession.lostBatches / viewedTotalBatches) * 100 : 0;

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {/* Ephemeral Status Toast (only visible when needed; auto-dismisses after 4s) */}
      {feedback && (
        <Box
          role="status"
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1.5,
            px: 1.75,
            py: 0.9,
            borderRadius: "8px",
            border: `1px solid ${
              feedback.tone === "error"
                ? TOKENS.errorBorder
                : feedback.tone === "success"
                  ? TOKENS.successBorder
                  : TOKENS.accentBorder
            }`,
            backgroundColor:
              feedback.tone === "error"
                ? TOKENS.errorTint
                : feedback.tone === "success"
                  ? TOKENS.successTint
                  : TOKENS.accentTint,
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
            {feedback.tone === "error" ? (
              <IoAlertCircleOutline size={15} color={TOKENS.error} />
            ) : (
              <IoCheckmarkCircleOutline
                size={15}
                color={feedback.tone === "success" ? TOKENS.success : TOKENS.accent}
              />
            )}
            <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textPrimary }}>
              {feedback.text}
            </Typography>
          </Box>
          <Button
            size="small"
            onClick={() => setFeedback(null)}
            sx={{
              color: TOKENS.textSecondary,
              minWidth: 0,
              px: 1,
              py: 0.25,
              textTransform: "none",
              fontSize: "0.75rem",
              "&:hover": { color: TOKENS.textPrimary },
            }}
          >
            {tr("Dismiss", "Đóng")}
          </Button>
        </Box>
      )}

      {/* 1. Unified Oscilloscope Workbench (Controls + Live Telemetry + Waveform in one surface) */}
      <Box sx={panelSx}>
        {/* Top Control Row */}
        <Box
          sx={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 1.25,
          }}
        >
          {/* Target Node */}
          <Box sx={{ flex: "1 1 240px", maxWidth: { md: 320 } }}>
            {knownNodes.length > 0 ? (
              <FormControl fullWidth size="small" sx={filterInputSx}>
                <InputLabel id="stress-node-select-label">Node</InputLabel>
                <Select
                  labelId="stress-node-select-label"
                  label="Node"
                  value={knownNodes.some((n) => n.mac === selectedMac) ? selectedMac : ""}
                  onChange={(e) => {
                    const nextMac = e.target.value;
                    setSelectedMac(nextMac);
                    const sess =
                      activeSessionByMacRef.current.get(nextMac) ||
                      sessionsRef.current.find((s) => normalizeMac(s.mac) === nextMac);
                    if (sess) setActiveSessionId(sess.id);
                  }}
                  MenuProps={selectMenuProps}
                >
                  {knownNodes.map((n) => {
                    const running = activeSessionByMacRef.current.has(n.mac);
                    return (
                      <MenuItem key={n.mac} value={n.mac}>
                        <Box
                          sx={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            width: "100%",
                            gap: 1.25,
                          }}
                        >
                          <Box sx={{ display: "flex", alignItems: "center", gap: 0.9, minWidth: 0, flex: 1, overflow: "hidden" }}>
                            <Box
                              sx={{
                                width: 7,
                                height: 7,
                                borderRadius: "50%",
                                flexShrink: 0,
                                backgroundColor: running
                                  ? TOKENS.accent
                                  : n.online
                                    ? TOKENS.success
                                    : TOKENS.error,
                              }}
                            />
                            <span
                              style={{
                                fontFamily: TOKENS.fontMono,
                                fontSize: "0.8125rem",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {n.name !== n.mac ? `${n.name} · ${n.mac}` : n.mac}
                            </span>
                          </Box>
                          {running && (
                            <span
                              style={{
                                fontSize: "0.6875rem",
                                fontWeight: 700,
                                color: TOKENS.accent,
                                flexShrink: 0,
                              }}
                            >
                              LIVE
                            </span>
                          )}
                        </Box>
                      </MenuItem>
                    );
                  })}
                </Select>
              </FormControl>
            ) : (
              <TextField
                fullWidth
                size="small"
                label="Target Node MAC"
                placeholder="AA:BB:CC:DD:EE:FF"
                value={manualMac}
                onChange={(e) => {
                  setManualMac(e.target.value);
                  setSelectedMac(normalizeMac(e.target.value));
                }}
                sx={filterInputSx}
              />
            )}
          </Box>

          {/* Waveform */}
          <Box sx={{ width: { xs: "calc(50% - 5px)", sm: 162 } }}>
            <FormControl fullWidth size="small" sx={filterInputSx}>
              <InputLabel id="stress-wave-label">{tr("Waveform", "Dạng sóng")}</InputLabel>
              <Select
                labelId="stress-wave-label"
                label={tr("Waveform", "Dạng sóng")}
                value={currentCfg.wave}
                onChange={(e) => applyConfigChange(effectiveTargetMac, { wave: e.target.value })}
                MenuProps={selectMenuProps}
              >
                <MenuItem value="sine">{tr("Sine Wave", "Sóng Sine")}</MenuItem>
                <MenuItem value="triangle">{tr("Triangle Wave", "Sóng Triangle")}</MenuItem>
                <MenuItem value="off">{tr("Real Sensor", "Cảm biến thật")}</MenuItem>
              </Select>
            </FormControl>
          </Box>

          {/* Per-Sensor Port Selector (shown only in Real Sensor mode) */}
          {currentCfg.wave === "off" && (
            <Box sx={{ width: { xs: "calc(50% - 5px)", sm: 190 } }}>
              <FormControl fullWidth size="small" sx={filterInputSx}>
                <InputLabel id="stress-port-label">{tr("Sensor Port", "Cảm biến (Port)")}</InputLabel>
                <Select
                  labelId="stress-port-label"
                  label={tr("Sensor Port", "Cảm biến (Port)")}
                  value={
                    availableSensorPorts.some((p) => p.port === Number(currentCfg.sensorPort ?? 1))
                      ? Number(currentCfg.sensorPort ?? 1)
                      : availableSensorPorts[0]?.port || 1
                  }
                  onChange={(e) =>
                    applyConfigChange(effectiveTargetMac, { sensorPort: Number(e.target.value) })
                  }
                  MenuProps={selectMenuProps}
                >
                  {availableSensorPorts.map((p) => (
                    <MenuItem key={p.port} value={p.port}>
                      {p.sensorName && p.sensorName !== `Port ${p.port}`
                        ? `P${p.port} · ${p.sensorName}${p.fieldLabel ? ` (${p.fieldLabel})` : ""}`
                        : `Port ${p.port}`}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            </Box>
          )}

          {/* Frequency */}
          <Box sx={{ width: { xs: "calc(50% - 5px)", sm: 120 } }}>
            <TextField
              fullWidth
              size="small"
              type="number"
              label={tr("Freq (Hz)", "Tần số (Hz)")}
              value={currentCfg.freqHz}
              onChange={(e) =>
                updateConfigForMac(effectiveTargetMac, {
                  freqHz: Math.max(1, Math.min(10000, Number(e.target.value) || 1)),
                })
              }
              onKeyDown={(e) => {
                if (e.key === "Enter" && effectiveTargetMac) {
                  handleStartStressTest(effectiveTargetMac);
                }
              }}
              inputProps={{ min: 1, max: 10000, step: 1, style: { fontFamily: TOKENS.fontMono } }}
              sx={filterInputSx}
            />
          </Box>

          {/* Encoding */}
          <Box sx={{ width: { xs: "100%", sm: 138 } }}>
            <FormControl fullWidth size="small" sx={filterInputSx}>
              <InputLabel id="stress-enc-label">Encoding</InputLabel>
              <Select
                labelId="stress-enc-label"
                label="Encoding"
                value={currentCfg.encoding}
                onChange={(e) => applyConfigChange(effectiveTargetMac, { encoding: e.target.value })}
                MenuProps={selectMenuProps}
              >
                <MenuItem value="binary">MSBIN v4</MenuItem>
                <MenuItem value="base64">Base64</MenuItem>
                <MenuItem value="json">JSON</MenuItem>
              </Select>
            </FormControl>
          </Box>

          {/* Primary Action (ONE unmistakable CTA on the right) */}
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 1,
              ml: { xs: 0, lg: "auto" },
            }}
          >
            {!wsConnected && (
              <Box component="span" sx={statusBadgeSx("error")}>
                WS Offline
              </Box>
            )}
            {!isTargetRunning ? (
              <Button
                variant="contained"
                size="small"
                disabled={!effectiveTargetMac}
                onClick={() => handleStartStressTest(effectiveTargetMac)}
                startIcon={<IoPlayOutline size={15} />}
                sx={primaryBtnSx}
              >
                {tr("Start Test", "Bắt đầu Test")}
              </Button>
            ) : (
              <>
                {hasPendingConfigDiff && (
                  <Button
                    variant="contained"
                    size="small"
                    disabled={!effectiveTargetMac}
                    onClick={() => handleStartStressTest(effectiveTargetMac)}
                    startIcon={<IoSyncOutline size={15} />}
                    sx={primaryBtnSx}
                  >
                    {tr("Apply", "Áp dụng")}
                  </Button>
                )}
                <Button
                  size="small"
                  onClick={() => handleStopStressTest(effectiveTargetMac)}
                  startIcon={<IoStopOutline size={15} />}
                  sx={dangerBtnSx}
                >
                  {tr("Stop Test", "Dừng Test")}
                </Button>
              </>
            )}
          </Box>
        </Box>

        {/* Preset Rail + Active Stream Context */}
        <Box
          sx={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1.25,
            mt: 1.5,
            pt: 1.25,
            borderTop: `1px solid ${TOKENS.borderSubtle}`,
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.6, flexWrap: "wrap" }}>
            {FREQ_PRESETS.map((hz) => {
              const active = Number(currentCfg.freqHz) === hz;
              return (
                <Button
                  key={hz}
                  size="small"
                  onClick={() => applyConfigChange(effectiveTargetMac, { freqHz: hz })}
                  sx={{
                    minWidth: 0,
                    px: 1.1,
                    py: 0.25,
                    minHeight: "26px",
                    fontSize: "0.75rem",
                    fontWeight: active ? 600 : 500,
                    ...monoSx,
                    borderRadius: "6px",
                    border: `1px solid ${active ? TOKENS.accentBorder : TOKENS.borderSubtle}`,
                    backgroundColor: active ? TOKENS.accentTint : "transparent",
                    color: active ? TOKENS.accent : TOKENS.textSecondary,
                    transition: "all 150ms ease",
                    "&:hover": {
                      borderColor: TOKENS.borderStrong,
                      color: TOKENS.textPrimary,
                      backgroundColor: active ? TOKENS.accentTint : TOKENS.bgHover,
                    },
                  }}
                >
                  {hz >= 1000 ? `${hz / 1000}k` : hz} Hz
                </Button>
              );
            })}
          </Box>

          {/* Compact Live / Viewing Context */}
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
            {viewedSession ? (
              <>
                <Box
                  component="span"
                  sx={{
                    ...statusBadgeSx(viewedSession.status === "running" ? "info" : "neutral"),
                    ...monoSx,
                  }}
                >
                  <Box
                    sx={{
                      width: 6,
                      height: 6,
                      borderRadius: "50%",
                      backgroundColor:
                        viewedSession.status === "running"
                          ? viewedSession.wave === "sine"
                            ? TOKENS.success
                            : TOKENS.accent
                          : TOKENS.textMuted,
                    }}
                  />
                  {viewedSession.status === "running"
                    ? viewedSession.confirmed
                      ? "LIVE"
                      : "SYNCING"
                    : "RECORDING"}
                  {" · "}
                  {viewedSession.mac}
                </Box>
                <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, ...monoSx }}>
                  {viewedSession.wireFormat} ·{" "}
                  {viewedSession.wave === "off"
                    ? `real · P${viewedSession.sensorPort || 1}`
                    : viewedSession.wave}
                </Typography>
                {isViewingHistoricalWhileLive && (
                  <Button
                    size="small"
                    onClick={() => setActiveSessionId(runningSessionForTarget.id)}
                    startIcon={<IoRadioOutline size={13} />}
                    sx={{
                      minWidth: 0,
                      px: 1,
                      py: 0.2,
                      minHeight: "24px",
                      fontSize: "0.75rem",
                      textTransform: "none",
                      color: TOKENS.accent,
                      "&:hover": { backgroundColor: TOKENS.accentTint },
                    }}
                  >
                    {tr("Return to Live", "Về chế độ Live")}
                  </Button>
                )}
              </>
            ) : (
              <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted }}>
                {tr("Idle · Ready for 1–10,000 Hz capture", "Sẵn sàng · Hỗ trợ thu mẫu 1–10,000 Hz")}
              </Typography>
            )}
          </Box>
        </Box>

        {/* Flat Inline Telemetry Strip (hairline separated, no nested card box) */}
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: {
              xs: "repeat(2, minmax(0, 1fr))",
              sm: "repeat(3, minmax(0, 1fr))",
              md: "repeat(5, minmax(0, 1fr))",
            },
            gap: 2,
            mt: 1.5,
            py: 1.5,
            borderTop: `1px solid ${TOKENS.borderSubtle}`,
            borderBottom: `1px solid ${TOKENS.borderSubtle}`,
          }}
        >
          <Box>
            <Typography sx={labelCapsSx}>{tr("Sample Rate", "Tần số mẫu")}</Typography>
            <Typography
              sx={{
                fontSize: "1rem",
                fontWeight: 700,
                color: TOKENS.textPrimary,
                mt: 0.35,
                ...monoSx,
              }}
            >
              {viewedSession ? `${viewedSession.actualHz.toFixed(1)} Hz` : "—"}
            </Typography>
            <Typography sx={{ fontSize: "0.72rem", color: TOKENS.textMuted, ...monoSx }}>
              {viewedSession
                ? `${tr("Target", "Mục tiêu")} ${formatFreqCompact(viewedSession.targetHz)}`
                : tr("No stream", "Chưa có luồng")}
            </Typography>
          </Box>

          <Box>
            <Typography sx={labelCapsSx}>{tr("Captured Samples", "Số mẫu đã thu")}</Typography>
            <Typography
              sx={{
                fontSize: "1rem",
                fontWeight: 700,
                color: TOKENS.accent,
                mt: 0.35,
                ...monoSx,
              }}
            >
              {viewedSession ? viewedSession.buffer.length.toLocaleString() : "0"}
            </Typography>
            <Typography sx={{ fontSize: "0.72rem", color: TOKENS.textMuted, ...monoSx }}>
              {viewedSession ? `${viewedSession.batchesRx.toLocaleString()} batch` : "0 batch"}
            </Typography>
          </Box>

          <Box>
            <Typography sx={labelCapsSx}>Packet Loss</Typography>
            <Typography
              sx={{
                fontSize: "1rem",
                fontWeight: 700,
                color:
                  !viewedSession
                    ? TOKENS.textSecondary
                    : viewedLossPct > 1
                      ? TOKENS.error
                      : viewedLossPct > 0
                        ? TOKENS.warning
                        : TOKENS.success,
                mt: 0.35,
                ...monoSx,
              }}
            >
              {viewedSession ? `${viewedLossPct.toFixed(2)}%` : "0.00%"}
            </Typography>
            <Typography sx={{ fontSize: "0.72rem", color: TOKENS.textMuted, ...monoSx }}>
              {viewedSession
                ? `${viewedSession.lostBatches.toLocaleString()} ${tr("dropped", "mất")}`
                : `0 ${tr("dropped", "mất")}`}
            </Typography>
          </Box>

          <Box>
            <Typography sx={labelCapsSx}>{tr("Amplitude", "Biên độ")}</Typography>
            <Typography
              sx={{
                fontSize: "1rem",
                fontWeight: 700,
                color: TOKENS.textPrimary,
                mt: 0.35,
                ...monoSx,
              }}
            >
              {viewedStats.min != null
                ? `${viewedStats.min.toFixed(0)} – ${viewedStats.max.toFixed(0)}`
                : "—"}
            </Typography>
            <Typography sx={{ fontSize: "0.72rem", color: TOKENS.textMuted, ...monoSx }}>
              {viewedStats.avg != null ? `Avg ${viewedStats.avg.toFixed(2)}` : "Avg —"}
            </Typography>
          </Box>

          <Box>
            <Typography sx={labelCapsSx}>{tr("Duration", "Thời lượng")}</Typography>
            <Typography
              sx={{
                fontSize: "1rem",
                fontWeight: 700,
                color: TOKENS.textPrimary,
                mt: 0.35,
                ...monoSx,
              }}
            >
              {viewedSession ? formatDuration(viewedElapsedMs) : "0.0s"}
            </Typography>
            <Typography sx={{ fontSize: "0.72rem", color: TOKENS.textMuted }}>
              {viewedSession?.status === "running"
                ? tr("Recording to buffer", "Đang ghi vào bộ đệm")
                : tr("Captured", "Đã lưu")}
            </Typography>
          </Box>
        </Box>

        {/* High-DPI Oscilloscope Canvas with SINGLE primary Export .xlsx in its toolbar */}
        <Box sx={{ mt: 1.75 }}>
          <StressWaveformChart
            session={viewedSession}
            renderTick={renderTick}
            height={410}
            toolbarRight={
              <Button
                size="small"
                disabled={!viewedSession || viewedSession.buffer.length === 0}
                onClick={() => handleDownloadExcel(viewedSession)}
                startIcon={<IoDownloadOutline size={14} />}
                sx={{
                  ...secondaryBtnSx,
                  minHeight: "30px",
                  px: 1.5,
                  py: 0.35,
                  fontSize: "0.75rem",
                }}
              >
                Export .xlsx
              </Button>
            }
          />
        </Box>
      </Box>

      {/* Multi-Node Quick Strip (only shown when > 1 node exists — zero clutter for single-node labs) */}
      {knownNodes.length > 1 && (
        <Box
          sx={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 1,
          }}
        >
          <Typography sx={{ ...labelCapsSx, mr: 0.5 }}>Fleet Nodes</Typography>
          {knownNodes.map((n) => {
            const runningSess = activeSessionByMacRef.current.get(n.mac);
            const isSelected = normalizeMac(selectedMac) === n.mac;
            return (
              <Box
                key={n.mac}
                onClick={() => {
                  setSelectedMac(n.mac);
                  const sess =
                    runningSess ||
                    sessionsRef.current.find((s) => normalizeMac(s.mac) === n.mac);
                  if (sess) setActiveSessionId(sess.id);
                }}
                sx={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 1,
                  px: 1.25,
                  py: 0.6,
                  borderRadius: "8px",
                  cursor: "pointer",
                  border: `1px solid ${isSelected ? TOKENS.accentBorder : TOKENS.borderDefault}`,
                  backgroundColor: isSelected ? TOKENS.accentTint : TOKENS.bgSurface,
                  transition: "border-color 150ms ease, background-color 150ms ease",
                  "&:hover": { borderColor: TOKENS.borderStrong },
                }}
              >
                <Box
                  sx={{
                    width: 7,
                    height: 7,
                    borderRadius: "50%",
                    backgroundColor: runningSess
                      ? TOKENS.accent
                      : n.online
                        ? TOKENS.success
                        : TOKENS.error,
                  }}
                />
                <Typography sx={{ fontSize: "0.75rem", fontWeight: 600, color: TOKENS.textPrimary, ...monoSx }}>
                  {n.mac}
                </Typography>
                <Typography sx={{ fontSize: "0.72rem", color: TOKENS.textMuted, ...monoSx }}>
                  {runningSess ? `${runningSess.actualHz.toFixed(0)} Hz` : "Idle"}
                </Typography>
                <Button
                  size="small"
                  aria-label={runningSess ? `Stop ${n.mac}` : `Start ${n.mac}`}
                  title={runningSess ? "Stop" : "Start"}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (runningSess) handleStopStressTest(n.mac);
                    else handleStartStressTest(n.mac);
                  }}
                  sx={{
                    minWidth: 0,
                    p: 0.4,
                    borderRadius: "5px",
                    color: runningSess ? TOKENS.error : TOKENS.accent,
                    "&:hover": {
                      backgroundColor: runningSess ? TOKENS.errorTint : TOKENS.accentTint,
                    },
                  }}
                >
                  {runningSess ? <IoStopOutline size={13} /> : <IoPlayOutline size={13} />}
                </Button>
              </Box>
            );
          })}
        </Box>
      )}

      {/* 2. Single Recorded Sessions Table (click any row to inspect in Oscilloscope above) */}
      <Box sx={panelSx}>
        <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 1.5 }}>
          <Typography component="h2" sx={sectionTitleSx}>
            {tr("Recorded Sessions", "Phiên đã ghi")}
          </Typography>
          <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, ...monoSx }}>
            {sessionsRef.current.length}{" "}
            {tr(sessionsRef.current.length === 1 ? "session" : "sessions", "phiên")}
          </Typography>
        </Box>

        {sessionsRef.current.length === 0 ? (
          <Box
            sx={{
              py: 3.5,
              textAlign: "center",
              border: `1px dashed ${TOKENS.borderDefault}`,
              borderRadius: "8px",
            }}
          >
            <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary }}>
              {tr(
                "No recordings yet. Press Start Test above to stream and record waveform data.",
                "Chưa có phiên ghi nào. Nhấn Bắt đầu Test ở trên để thu và ghi dữ liệu dạng sóng."
              )}
            </Typography>
          </Box>
        ) : (
          <Box
            sx={{
              overflowX: "auto",
              border: `1px solid ${TOKENS.borderSubtle}`,
              borderRadius: "8px",
            }}
          >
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
                  backgroundColor: TOKENS.bgShell,
                  borderBottom: `1px solid ${TOKENS.borderDefault}`,
                  whiteSpace: "nowrap",
                },
                "& td": {
                  py: 1,
                  px: 1.5,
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
                  <th>Node</th>
                  <th>{tr("Started", "Bắt đầu")}</th>
                  <th>{tr("Mode", "Chế độ")}</th>
                  <th>{tr("Status", "Trạng thái")}</th>
                  <th style={{ textAlign: "right" }}>{tr("Samples", "Số mẫu")}</th>
                  <th style={{ textAlign: "right" }}>Loss</th>
                  <th style={{ textAlign: "right" }}>{tr("Actions", "Thao tác")}</th>
                </tr>
              </thead>
              <tbody>
                {sessionsRef.current.map((s) => {
                  const isViewed = viewedSession && viewedSession.id === s.id;
                  const totB = s.batchesRx + s.lostBatches;
                  const lPct = totB > 0 ? (s.lostBatches / totB) * 100 : 0;
                  return (
                    <tr
                      key={s.id}
                      onClick={() => {
                        setActiveSessionId(s.id);
                        setSelectedMac(normalizeMac(s.mac));
                      }}
                      style={{
                        cursor: "pointer",
                        backgroundColor: isViewed ? "rgba(56, 189, 248, 0.07)" : undefined,
                      }}
                    >
                      <td style={{ fontFamily: TOKENS.fontMono, fontWeight: 600 }}>
                        <Box sx={{ display: "inline-flex", alignItems: "center", gap: 0.9 }}>
                          <Box
                            sx={{
                              width: 6,
                              height: 6,
                              borderRadius: "50%",
                              backgroundColor: isViewed ? TOKENS.accent : "transparent",
                            }}
                          />
                          {s.mac}
                        </Box>
                      </td>
                      <td style={{ fontFamily: TOKENS.fontMono, color: TOKENS.textSecondary }}>
                        {formatTimestampWithMs(s.startedAtMs)}
                      </td>
                      <td style={{ fontFamily: TOKENS.fontMono, color: TOKENS.textSecondary }}>
                        {formatFreqCompact(s.targetHz)} · {s.wave}
                      </td>
                      <td>
                        <Box
                          component="span"
                          sx={statusBadgeSx(s.status === "running" ? "info" : "neutral")}
                        >
                          {s.status === "running" ? "LIVE" : "CAPTURED"}
                        </Box>
                      </td>
                      <td style={{ textAlign: "right", fontFamily: TOKENS.fontMono, ...tabularSx }}>
                        {s.buffer.length.toLocaleString()}
                      </td>
                      <td
                        style={{
                          textAlign: "right",
                          fontFamily: TOKENS.fontMono,
                          color:
                            lPct > 1
                              ? TOKENS.error
                              : lPct > 0
                                ? TOKENS.warning
                                : TOKENS.textSecondary,
                          ...tabularSx,
                        }}
                      >
                        {lPct.toFixed(2)}%
                      </td>
                      <td style={{ textAlign: "right" }} onClick={(e) => e.stopPropagation()}>
                        <Box sx={{ display: "inline-flex", gap: 0.5 }}>
                          <Button
                            size="small"
                            aria-label={`Export ${s.mac} recording to Excel`}
                            title="Export .xlsx"
                            disabled={s.buffer.length === 0}
                            onClick={() => handleDownloadExcel(s)}
                            sx={{
                              minWidth: 0,
                              p: 0.65,
                              borderRadius: "6px",
                              color: TOKENS.textSecondary,
                              "&:hover": {
                                color: TOKENS.accent,
                                backgroundColor: TOKENS.accentTint,
                              },
                            }}
                          >
                            <IoDownloadOutline size={15} />
                          </Button>
                          <Button
                            size="small"
                            aria-label="Delete recording"
                            title="Delete recording"
                            onClick={() => handleDeleteSession(s.id)}
                            sx={{
                              minWidth: 0,
                              p: 0.65,
                              borderRadius: "6px",
                              color: TOKENS.textMuted,
                              "&:hover": {
                                color: TOKENS.error,
                                backgroundColor: TOKENS.errorTint,
                              },
                            }}
                          >
                            <IoTrashOutline size={15} />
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
      </Box>
    </Box>
  );
}
