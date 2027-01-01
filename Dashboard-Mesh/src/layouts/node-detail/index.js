import { useMemo, useState, useEffect } from "react";
import { useParams, NavLink } from "react-router-dom";
import Grid from "@mui/material/Grid";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import Tabs from "@mui/material/Tabs";
import Tab from "@mui/material/Tab";
import Switch from "@mui/material/Switch";
import Button from "@mui/material/Button";
import TextField from "@mui/material/TextField";
import MenuItem from "@mui/material/MenuItem";
import LinearProgress from "@mui/material/LinearProgress";
import Divider from "@mui/material/Divider";
import Dialog from "@mui/material/Dialog";
import DialogTitle from "@mui/material/DialogTitle";
import DialogContent from "@mui/material/DialogContent";
import DialogActions from "@mui/material/DialogActions";
import { IoArrowBackOutline, IoRefreshOutline } from "react-icons/io5";

import DashboardLayout from "examples/LayoutContainers/DashboardLayout";
import DashboardNavbar from "examples/Navbars/DashboardNavbar";
import SdCardManagerPanel from "components/SdCardManagerPanel";
import { useMeshNodesFromWebSocket } from "hooks/useMeshNodesFromWebSocket";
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

function formatLatency(latencyMs) {
  if (typeof latencyMs !== "number" || Number.isNaN(latencyMs)) return "—";
  if (latencyMs < 1000) return `${Math.round(latencyMs)} ms`;
  return `${(latencyMs / 1000).toFixed(2)} s`;
}

function formatPacketLoss(packetLoss) {
  if (typeof packetLoss !== "number" || !Number.isFinite(packetLoss)) return "—";
  return `${packetLoss.toFixed(1)}%`;
}

function formatUptime(uptimeS) {
  if (typeof uptimeS !== "number" || !Number.isFinite(uptimeS) || uptimeS < 0) return "—";
  const total = Math.floor(uptimeS);
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function perfColor(pct) {
  if (pct == null || !Number.isFinite(pct)) return TOKENS.textMuted;
  if (pct >= 88) return TOKENS.error;
  if (pct >= 75) return TOKENS.warning;
  return TOKENS.success;
}

function safeDecode(value) {
  if (typeof value !== "string") return "";
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function FlatSparkline({ data = [] }) {
  if (data.length < 2) return null;
  const width = 100;
  const height = 28;
  const pad = 2;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;
  const pts = data
    .map((val, i) => {
      const x = (i / (data.length - 1)) * width;
      const y = pad + (height - pad * 2) - ((val - min) / range) * (height - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} aria-hidden="true" style={{ display: "block" }}>
      <polyline fill="none" stroke={TOKENS.accent} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" points={pts} />
    </svg>
  );
}

function NodeDetail() {
  const { nodeId } = useParams();
  const { tr } = useLanguage();
  const decodedNodeId = useMemo(() => safeDecode(nodeId), [nodeId]);
  const { nodes, allNodes } = useMeshNodesFromWebSocket();
  const {
    sendMessage,
    wsConnected,
    nodePowerStates,
    nodeActuatorStates,
    nodeFreqStates = {},
    nodeSdStates = {},
    sensorCatalog = [],
  } = useMeshRealtime();

  const [activeTab, setActiveTab] = useState("sensors");
  const [sensorHistories, setSensorHistories] = useState({});
  const [nodeFreqDraft, setNodeFreqDraft] = useState("1");
  const [portReadDrafts, setPortReadDrafts] = useState({});
  const [portSendDrafts, setPortSendDrafts] = useState({});
  const [lastActionStatus, setLastActionStatus] = useState(null);
  const [pendingConfirm, setPendingConfirm] = useState(null);

  const node = useMemo(
    () => (allNodes || nodes).find((n) => n.id === decodedNodeId || n.ip === decodedNodeId),
    [allNodes, nodes, decodedNodeId]
  );

  const nodeKey = useMemo(() => node?.mac || node?.ip || decodedNodeId || "", [node, decodedNodeId]);

  const remoteNodeFreq = useMemo(() => {
    if (!nodeKey) return null;
    return nodeFreqStates[nodeKey] || nodeFreqStates[nodeKey.toUpperCase()] || null;
  }, [nodeFreqStates, nodeKey]);

  const activeNodeFreqHz = useMemo(() => {
    if (remoteNodeFreq && Number.isFinite(Number(remoteNodeFreq.freq_hz))) {
      return Number(remoteNodeFreq.freq_hz);
    }
    return 1;
  }, [remoteNodeFreq]);

  // Query live node telemetry send rate when opening Node Detail or when Node reconnects online
  const isNodeOnline = Boolean(node?.online);
  useEffect(() => {
    if (!nodeKey || !wsConnected) return;
    sendMessage({
      type: "set_mode",
      target: nodeKey,
      gw_id: node?.gw_id || undefined,
      action: "get",
      timestamp: Math.floor(Date.now() / 1000),
    });
  }, [nodeKey, wsConnected, isNodeOnline]);

  useEffect(() => {
    if (!remoteNodeFreq) return;
    if (Number.isFinite(Number(remoteNodeFreq.freq_hz))) {
      setNodeFreqDraft(String(Number(remoteNodeFreq.freq_hz)));
    }
    if (Array.isArray(remoteNodeFreq.port_freqs) && remoteNodeFreq.port_freqs.length >= 3) {
      setPortSendDrafts((prev) => {
        const next = { ...prev };
        for (let p = 1; p <= 3; p += 1) {
          const v = Number(remoteNodeFreq.port_freqs[p - 1]);
          if (Number.isFinite(v)) next[p] = String(v);
        }
        return next;
      });
    }
    if (Array.isArray(remoteNodeFreq.port_read_freqs) && remoteNodeFreq.port_read_freqs.length >= 3) {
      setPortReadDrafts((prev) => {
        const next = { ...prev };
        for (let p = 1; p <= 3; p += 1) {
          const v = Number(remoteNodeFreq.port_read_freqs[p - 1]);
          if (Number.isFinite(v)) next[p] = String(v);
        }
        return next;
      });
    }
  }, [remoteNodeFreq]);

  const catalogByType = useMemo(() => {
    const map = new Map();
    (Array.isArray(sensorCatalog) ? sensorCatalog : []).forEach((s) => {
      if (s && Number.isInteger(Number(s.sensor_type))) {
        map.set(Number(s.sensor_type), s);
      }
    });
    return map;
  }, [sensorCatalog]);

  const hardwareSensorRates = useMemo(() => {
    if (!node || !Array.isArray(node.ports)) return [];
    const remotePortSend = Array.isArray(remoteNodeFreq?.port_freqs) ? remoteNodeFreq.port_freqs : null;
    const remotePortRead = Array.isArray(remoteNodeFreq?.port_read_freqs) ? remoteNodeFreq.port_read_freqs : null;
    return node.ports
      .map((p) => {
        const portNum = Number(p.wirePort);
        const cat = catalogByType.get(Number(p.sensorType));
        const datasheetHz = Number.isFinite(Number(cat?.read_freq_hz)) ? Number(cat.read_freq_hz) : 1.0;
        const activeReadHz =
          remotePortRead && Number.isFinite(Number(remotePortRead[portNum - 1]))
            ? Number(remotePortRead[portNum - 1])
            : datasheetHz;
        const activeSendHz =
          remotePortSend && Number.isFinite(Number(remotePortSend[portNum - 1]))
            ? Number(remotePortSend[portNum - 1])
            : (Number.isFinite(Number(p.rateHz)) && Number(p.rateHz) > 0 ? Number(p.rateHz) : activeNodeFreqHz);
        return {
          port: portNum,
          sensorType: Number(p.sensorType),
          sensorName: p.sensorName || cat?.display_name || `Sensor #${p.sensorType}`,
          hwHz: datasheetHz,
          activeReadHz,
          activeSendHz,
        };
      })
      .filter((r) => Number.isFinite(r.port) && r.port >= 1)
      .sort((a, b) => a.port - b.port);
  }, [node, catalogByType, remoteNodeFreq, activeNodeFreqHz]);

  // Seed per-port input drafts from datasheet / live node status without overwriting user edits
  useEffect(() => {
    if (hardwareSensorRates.length === 0) return;
    setPortReadDrafts((prev) => {
      const next = { ...prev };
      let changed = false;
      hardwareSensorRates.forEach((row) => {
        if (next[row.port] === undefined) {
          next[row.port] = String(row.activeReadHz);
          changed = true;
        }
      });
      return changed ? next : prev;
    });
    setPortSendDrafts((prev) => {
      const next = { ...prev };
      let changed = false;
      hardwareSensorRates.forEach((row) => {
        if (next[row.port] === undefined) {
          next[row.port] = String(row.activeSendHz);
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [hardwareSensorRates]);

  const handleApplyPortConfig = (portNum, rawReadVal, rawSendVal) => {
    if (!nodeKey) return;
    const readHz = Number(rawReadVal);
    const sendHz = Math.round(Number(rawSendVal));
    if (!Number.isFinite(readHz) || readHz < 0 || readHz > 1000) {
      setLastActionStatus({
        time: new Date().toLocaleTimeString([], { hour12: false }),
        text: `Port ${portNum}: Tần số đọc không hợp lệ (0 – 1000 Hz)`,
        payload: { target: nodeKey, port: portNum, read_freq_hz: rawReadVal },
      });
      return;
    }
    if (!Number.isFinite(sendHz) || sendHz < 0 || sendHz > 10000) {
      setLastActionStatus({
        time: new Date().toLocaleTimeString([], { hour12: false }),
        text: `Port ${portNum}: Tần số gửi không hợp lệ (0 – 10000 Hz)`,
        payload: { target: nodeKey, port: portNum, freq_hz: rawSendVal },
      });
      return;
    }
    const cleanRead = Number(readHz.toFixed(2));
    setPortReadDrafts((prev) => ({ ...prev, [portNum]: String(cleanRead) }));
    setPortSendDrafts((prev) => ({ ...prev, [portNum]: String(sendHz) }));
    const payload = {
      type: "set_mode",
      target: nodeKey,
      port: portNum,
      read_freq_hz: cleanRead,
      freq_hz: sendHz,
      stress_test: false,
      timestamp: Math.floor(Date.now() / 1000),
    };
    sendMessage(payload);
    setLastActionStatus({
      time: new Date().toLocaleTimeString([], { hour12: false }),
      text: `Port ${portNum} (${nodeKey}): Đọc ${cleanRead} Hz · Gửi ${sendHz} Hz`,
      payload,
    });
  };

  const handleQueryNodeFreq = () => {
    if (!nodeKey) return;
    const payload = {
      type: "set_mode",
      target: nodeKey,
      action: "get",
      timestamp: Math.floor(Date.now() / 1000),
    };
    sendMessage(payload);
    setLastActionStatus({
      time: new Date().toLocaleTimeString([], { hour12: false }),
      text: `Synced telemetry send rate from ${nodeKey}`,
      payload,
    });
  };

  const handleApplyNodeFreq = (rawVal) => {
    if (!nodeKey) return;
    const hz = Math.round(Number(rawVal));
    if (!Number.isFinite(hz) || hz < 0 || hz > 10000) {
      setLastActionStatus({
        time: new Date().toLocaleTimeString([], { hour12: false }),
        text: "Invalid send rate: enter an integer from 0 (Stop) to 10000 Hz",
        payload: { target: nodeKey, freq_hz: rawVal },
      });
      return;
    }
    setNodeFreqDraft(String(hz));
    const payload = {
      type: "set_mode",
      target: nodeKey,
      freq_hz: hz,
      stress_test: false,
      timestamp: Math.floor(Date.now() / 1000),
    };
    sendMessage(payload);
    setLastActionStatus({
      time: new Date().toLocaleTimeString([], { hour12: false }),
      text: hz === 0 ? `Telemetry paused (0 Hz) on ${nodeKey}` : `Telemetry send rate set to ${hz} Hz on ${nodeKey}`,
      payload,
    });
  };

  // Power Manager state (IP5306 + 5V/3.3V rails)
  const [rail5v, setRail5v] = useState(true);
  const [rail3v3, setRail3v3] = useState(true);
  const [ip5306Boost, setIp5306Boost] = useState(true);
  const [ip5306LightLoad, setIp5306LightLoad] = useState(false);
  const [ip5306KeyMode, setIp5306KeyMode] = useState("double_click");
  const [batteryPercent, setBatteryPercent] = useState(85);
  const [batteryVoltage, setBatteryVoltage] = useState(4.12);
  const [isCharging, setIsCharging] = useState(false);
  const [ppsEnabled, setPpsEnabled] = useState(true);
  const [ppsActive, setPpsActive] = useState(false);
  const [ppsInfo, setPpsInfo] = useState(null);

  useEffect(() => {
    if (node) {
      const b = node.b !== undefined ? node.b : node.rawPayload?.b;
      const c = node.c !== undefined ? node.c : node.rawPayload?.c;
      if (typeof b === "number") {
        setBatteryPercent(b);
        setBatteryVoltage(3.0 + (b / 100) * 1.2);
      }
      if (typeof c === "number") {
        setIsCharging(c === 1);
      }
    }

    const pState =
      nodePowerStates[nodeKey] ||
      nodePowerStates[String(nodeKey || "").toUpperCase()];

    // Always prefer the freshest source between MSBIN v5 (node.ppsUpdatedAtMs)
    // and node_power_status (pState._receivedAtMs) so stale PPS=1/0 replies
    // never overwrite a subsequent LOCKED state.
    const nodePpsTs = Number(node?.ppsUpdatedAtMs || 0);
    const pStateTs = Number(pState?._receivedAtMs || 0);
    const hasNodePps = typeof node?.ppsEnabled === "boolean";
    const hasPStatePps = Boolean(pState?.pps && typeof pState.pps === "object");

    if (hasPStatePps) {
      setPpsInfo((prev) => {
        if (hasNodePps && nodePpsTs > pStateTs) {
          return {
            ...pState.pps,
            enabled: node.ppsEnabled,
            active: Boolean(node.ppsActive),
            state: node.ppsActive ? 2 : (node.ppsEnabled ? (pState.pps.state ?? 1) : 0),
          };
        }
        return pState.pps;
      });
    }

    if (hasNodePps && (!hasPStatePps || nodePpsTs >= pStateTs)) {
      setPpsEnabled(node.ppsEnabled);
      if (typeof node.ppsActive === "boolean") {
        setPpsActive(node.ppsActive);
      }
    } else if (hasPStatePps) {
      if (typeof pState.pps.enabled === "boolean") setPpsEnabled(pState.pps.enabled);
      if (typeof pState.pps.active === "boolean") setPpsActive(pState.pps.active);
    }

    if (pState) {
      if (pState.battery) {
        if (typeof pState.battery.percent === "number" && node?.b === undefined && node?.rawPayload?.b === undefined) {
          setBatteryPercent(pState.battery.percent);
        }
        if (typeof pState.battery.voltage_v === "number" && node?.b === undefined && node?.rawPayload?.b === undefined) {
          setBatteryVoltage(pState.battery.voltage_v);
        }
        if (typeof pState.battery.is_charging === "boolean" && node?.c === undefined && node?.rawPayload?.c === undefined) {
          setIsCharging(pState.battery.is_charging);
        }
      }
      if (pState.rails) {
        if (typeof pState.rails.rail_5v === "boolean") setRail5v(pState.rails.rail_5v);
        if (typeof pState.rails.rail_3v3 === "boolean") setRail3v3(pState.rails.rail_3v3);
      }
      if (pState.ip5306) {
        if (typeof pState.ip5306.boost_enabled === "boolean") setIp5306Boost(pState.ip5306.boost_enabled);
        if (typeof pState.ip5306.light_load_shutdown === "boolean") setIp5306LightLoad(pState.ip5306.light_load_shutdown);
        if (pState.ip5306.key_off_mode) setIp5306KeyMode(pState.ip5306.key_off_mode);
      }
    }
  }, [nodePowerStates, nodeKey, node]);

  // Actuators state
  const [actuators, setActuators] = useState([
    { id: 1, name: "Actuator 1 (Relay 1)", state: false, mode: "manual" },
    { id: 2, name: "Actuator 2 (Relay 2)", state: false, mode: "manual" },
    { id: 3, name: "Actuator 3 (Relay 3)", state: false, mode: "manual" },
  ]);

  useEffect(() => {
    const aState = nodeActuatorStates[nodeKey];
    if (aState && Array.isArray(aState.actuators)) {
      setActuators((prev) =>
        prev.map((ch) => {
          const remote = aState.actuators.find((r) => r.channel === ch.id);
          if (remote) {
            return {
              ...ch,
              name: remote.name || ch.name,
              state: Boolean(remote.state),
              mode: remote.mode || ch.mode,
            };
          }
          return ch;
        })
      );
    }
  }, [nodeActuatorStates, nodeKey]);

  const executeToggleRail = (railName, nextVal) => {
    const next5v = railName === "5v" ? nextVal : rail5v;
    const next3v3 = railName === "3v3" ? nextVal : rail3v3;
    if (railName === "5v") setRail5v(nextVal);
    if (railName === "3v3") setRail3v3(nextVal);

    const payload = {
      type: "node_power_cmd",
      targetMac: node?.mac || node?.ip || decodedNodeId,
      targetIp: node?.ip || "",
      command: "set_power_rails",
      data: { rail_5v: next5v ? 1 : 0, rail_3v3: next3v3 ? 1 : 0 },
      timestamp: Math.floor(Date.now() / 1000),
    };
    sendMessage(payload);
    setLastActionStatus({
      time: new Date().toLocaleTimeString([], { hour12: false }),
      text: `Power rails updated: 5V=${next5v ? "ON" : "OFF"}, 3.3V=${next3v3 ? "ON" : "OFF"}`,
      payload,
    });
  };

  const requestToggleRail = (railName, nextVal) => {
    const railLabel = railName === "5v" ? "5V Peripheral Rail (PMS7003, MH-Z14A)" : "3.3V Sensor Rail (BME280, AHT10, DHT22)";
    setPendingConfirm({
      title: `Confirm ${railName.toUpperCase()} Rail State Change`,
      body: `Switch ${railLabel} to ${nextVal ? "ON" : "OFF"} on node ${nodeKey}? ${!nextVal ? "Connected sensors on this rail will stop reporting immediately." : ""}`,
      danger: !nextVal,
      onConfirm: () => executeToggleRail(railName, nextVal),
    });
  };

  const handleTogglePpsMode = (nextVal) => {
    setPpsEnabled(nextVal);
    if (!nextVal) {
      setPpsActive(false);
      setPpsInfo((prev) => (prev ? { ...prev, enabled: false, active: false, state: 0 } : prev));
    } else {
      setPpsActive(false);
      setPpsInfo((prev) => (prev ? { ...prev, enabled: true, active: false, state: 1 } : { enabled: true, active: false, state: 1 }));
    }
    const payload = {
      type: "node_power_cmd",
      targetMac: node?.mac || node?.ip || decodedNodeId,
      targetIp: node?.ip || "",
      command: "set_pps_mode",
      data: { pps_enable: nextVal ? 1 : 0 },
      timestamp: Math.floor(Date.now() / 1000),
    };
    sendMessage(payload);
    setLastActionStatus({
      time: new Date().toLocaleTimeString([], { hour12: false }),
      text: `DS3231 1-PPS calibration ${nextVal ? "ENABLED (scanning GPIO 26)" : "DISABLED (free-running ESP32 XO, GPIO 26 released)"}`,
      payload,
    });
  };

  const handleQueryPpsStatus = () => {
    const payload = {
      type: "node_power_cmd",
      targetMac: node?.mac || node?.ip || decodedNodeId,
      targetIp: node?.ip || "",
      command: "get_pps_status",
      data: {},
      timestamp: Math.floor(Date.now() / 1000),
    };
    sendMessage(payload);
  };

  // While 1-PPS is in scanning state (enabled but not yet locked and not timed out),
  // automatically poll get_pps_status so the button flips to ON/LOCKED with live drift_ppm
  // as soon as DS3231 locks (~2s), or shows No Signal after 10s.
  useEffect(() => {
    const isScanning = ppsEnabled && !ppsActive && ppsInfo?.state !== 3;
    if (!isScanning || !nodeKey) return undefined;
    const t1 = setTimeout(() => handleQueryPpsStatus(), 2500);
    const t2 = setTimeout(() => handleQueryPpsStatus(), 5500);
    const t3 = setTimeout(() => handleQueryPpsStatus(), 11000);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
    };
  }, [ppsEnabled, ppsActive, ppsInfo?.state, nodeKey]);

  // Fetch initial PPS diagnostics when entering Sampling tab
  useEffect(() => {
    if (activeTab === "sampling" && nodeKey) {
      handleQueryPpsStatus();
    }
  }, [activeTab, nodeKey]);

  const handleSaveIp5306Config = () => {
    const payload = {
      type: "node_power_cmd",
      targetMac: node?.mac || node?.ip || decodedNodeId,
      targetIp: node?.ip || "",
      command: "set_ip5306",
      data: {
        boost_enable: ip5306Boost ? 1 : 0,
        light_load_off: ip5306LightLoad ? 1 : 0,
        key_off_mode: ip5306KeyMode,
      },
      timestamp: Math.floor(Date.now() / 1000),
    };
    sendMessage(payload);
    setLastActionStatus({
      time: new Date().toLocaleTimeString([], { hour12: false }),
      text: `IP5306 config sent: Boost=${ip5306Boost ? "ON" : "OFF"}, LightLoad=${ip5306LightLoad ? "ON" : "OFF"}, Key=${ip5306KeyMode}`,
      payload,
    });
  };

  const handleToggleActuator = (chId, nextState) => {
    setActuators((prev) => prev.map((c) => (c.id === chId ? { ...c, state: nextState } : c)));
    const targetCh = actuators.find((c) => c.id === chId);
    const payload = {
      type: "node_actuator_cmd",
      targetMac: node?.mac || node?.ip || decodedNodeId,
      targetIp: node?.ip || "",
      channel: chId,
      action: "SET_STATE",
      state: nextState ? 1 : 0,
      mode: targetCh?.mode || "manual",
      timestamp: Math.floor(Date.now() / 1000),
    };
    sendMessage(payload);
    setLastActionStatus({
      time: new Date().toLocaleTimeString([], { hour12: false }),
      text: `${targetCh?.name || `Channel ${chId}`} set to ${nextState ? "ON" : "OFF"}`,
      payload,
    });
  };

  const handlePulseActuator = (chId, seconds) => {
    const targetCh = actuators.find((c) => c.id === chId);
    setActuators((prev) => prev.map((c) => (c.id === chId ? { ...c, state: true } : c)));
    const payload = {
      type: "node_actuator_cmd",
      targetMac: node?.mac || node?.ip || decodedNodeId,
      targetIp: node?.ip || "",
      channel: chId,
      action: "PULSE",
      state: 1,
      mode: "pulse",
      pulse_duration_s: seconds,
      timestamp: Math.floor(Date.now() / 1000),
    };
    sendMessage(payload);
    setLastActionStatus({
      time: new Date().toLocaleTimeString([], { hour12: false }),
      text: `${targetCh?.name || `Channel ${chId}`} pulse triggered (${seconds}s)`,
      payload,
    });
    setTimeout(() => {
      setActuators((prev) => prev.map((c) => (c.id === chId ? { ...c, state: false } : c)));
    }, seconds * 1000);
  };

  const executeEmergencyAllOff = () => {
    setActuators((prev) => prev.map((c) => ({ ...c, state: false })));
    const payload = {
      type: "node_actuator_cmd",
      targetMac: node?.mac || node?.ip || decodedNodeId,
      targetIp: node?.ip || "",
      action: "EMERGENCY_ALL_OFF",
      timestamp: Math.floor(Date.now() / 1000),
    };
    sendMessage(payload);
    setLastActionStatus({
      time: new Date().toLocaleTimeString([], { hour12: false }),
      text: "Emergency stop dispatched: all 3 actuator channels turned OFF.",
      payload,
    });
  };

  const requestEmergencyAllOff = () => {
    setPendingConfirm({
      title: "Confirm Emergency All OFF",
      body: `Immediately disengage all 3 actuator relay channels on node ${nodeKey}?`,
      danger: true,
      onConfirm: executeEmergencyAllOff,
    });
  };

  const executeUnbindNode = () => {
    if (!nodeKey || !sendMessage) return;
    const payload = {
      type: "node_power_cmd",
      command: "mesh_pair_unbind",
      targetMac: nodeKey,
      gw_id: node?.gw_id || "gw-default",
      timestamp: Math.floor(Date.now() / 1000),
    };
    sendMessage(payload);
    setLastActionStatus({
      time: new Date().toLocaleTimeString([], { hour12: false }),
      text: tr(
        `Unbind command sent to ${nodeKey}. Node will erase NVS binding & reboot to UNBOUND scan mode.`,
        `Đã gửi lệnh gỡ khóa tới ${nodeKey}. Node sẽ xóa cấu hình NVS và khởi động lại ở chế độ chờ ghép đôi.`
      ),
      payload,
    });
  };

  const requestUnbindNode = () => {
    setPendingConfirm({
      title: tr("Unbind Node from Gateway", "Gỡ khóa Node khỏi Gateway"),
      body: tr(
        `Unbind ${nodeKey} from Gateway "${node?.gw_id || "gw-default"}"? The node will erase its saved Mesh credentials, reboot into UNBOUND discovery mode, and wait to be claimed by a Gateway.`,
        `Gỡ khóa Node ${nodeKey} khỏi Gateway "${node?.gw_id || "gw-default"}"? Node sẽ xóa thông tin mạng Mesh trong NVS, khởi động lại sang chế độ chưa gán (UNBOUND) để chuyển sang Gateway khác.`
      ),
      danger: true,
      onConfirm: executeUnbindNode,
    });
  };

  const sensorRows = useMemo(() => {
    if (!node || !Array.isArray(node.ports)) return [];
    const rows = [];
    node.ports.forEach((portRow) => {
      const readings = Array.isArray(portRow.readings) ? portRow.readings : [];
      readings.forEach((r) => {
        rows.push({
          key: `${node.ip || node.id}:${portRow.wirePort}:${r.key}:${r.index}`,
          sensorName: portRow.sensorName || "Unknown Sensor",
          port: portRow.wirePort,
          label: r.label || r.key || "Value",
          unit: r.unit || "",
          value: r.value,
        });
      });
    });
    return rows;
  }, [node]);

  useEffect(() => {
    if (sensorRows.length === 0) return;
    setSensorHistories((prev) => {
      const next = { ...prev };
      let changed = false;
      sensorRows.forEach((s) => {
        const val = Number(s.value);
        if (Number.isFinite(val)) {
          next[s.key] = [...(next[s.key] || []), val].slice(-20);
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [sensorRows]);

  const nodeSdInfo = useMemo(() => {
    const k = String(node?.mac || node?.ip || node?.id || decodedNodeId || "").trim().toUpperCase();
    return (k && nodeSdStates?.[k]) || null;
  }, [node, decodedNodeId, nodeSdStates]);

  const infoRows = useMemo(() => {
    if (!node) return [];
    const sdPct = nodeSdInfo?.used_pct != null ? Number(nodeSdInfo.used_pct) : null;
    const sdAtCap80 =
      (sdPct != null && sdPct >= 80) ||
      nodeSdInfo?.state === "low" ||
      nodeSdInfo?.state === "full";
    const sdText = nodeSdInfo
      ? nodeSdInfo.mounted
        ? `${sdPct ?? 0}% (${(Math.max(0, (nodeSdInfo.total_kb || 0) - (nodeSdInfo.free_kb || 0)) / 1024).toFixed(1)} / ${((nodeSdInfo.total_kb || 0) / 1024).toFixed(1)} MB)`
        : nodeSdInfo.state === "ejected"
          ? tr("Ejected", "Đã tháo an toàn")
          : tr("No Card", "Không có thẻ")
      : "—";
    return [
      { label: tr("Name", "Tên Node"), value: node.name || "Mesh Node" },
      { label: "Node IP / MAC", value: node.ip || node.id || "—", mono: true },
      { label: tr("Status", "Trạng thái"), badge: node.online ? { text: "Online", tone: "success" } : { text: "Offline", tone: "error" } },
      { label: "Mesh Level", badge: { text: node.meshLevel === 255 ? "Wi-Fi Standalone" : node.meshLevel === 0 || node.meshLevel === 1 ? "ROOT (L1)" : node.meshLevel != null ? `Level ${node.meshLevel}` : "—", tone: node.meshLevel === 255 ? "success" : node.meshLevel === 0 || node.meshLevel === 1 ? "info" : "neutral" } },
      { label: "Gateway", value: node.gw_id || "gw-default", mono: true },
      { label: "Firmware", value: node.firmwareVersion || "0.0.0", mono: true },
      { label: "Schema Version", value: node.schemaVersion != null ? `v${node.schemaVersion}` : "—", mono: true },
      { label: "Packet Loss", value: formatPacketLoss(node.packetLoss), mono: true },
      { label: tr("Reconnects", "Số lần kết nối lại"), value: `${node.reconnectCount || 0}`, mono: true },
      { label: tr("Sensor Ports", "Số cổng cảm biến"), value: String(node.portCount ?? 0), mono: true },
      {
        label: tr("CPU Load", "Tải CPU"),
        meter:
          node.cpuLoadPct != null && Number.isFinite(Number(node.cpuLoadPct))
            ? {
                pct: Math.max(0, Math.min(100, Number(node.cpuLoadPct))),
                text: `${Math.round(Number(node.cpuLoadPct))}%`,
              }
            : null,
        value: "—",
        mono: true,
      },
      {
        label: tr("RAM Usage", "Bộ nhớ RAM"),
        meter:
          node.ramUsedPct != null && Number.isFinite(Number(node.ramUsedPct))
            ? {
                pct: Math.max(0, Math.min(100, Number(node.ramUsedPct))),
                text:
                  node.freeHeapKb != null && Number.isFinite(Number(node.freeHeapKb))
                    ? `${Math.round(Number(node.ramUsedPct))}% (${Math.round(Number(node.freeHeapKb))} KB ${tr("free", "trống")})`
                    : `${Math.round(Number(node.ramUsedPct))}%`,
              }
            : null,
        value:
          node.freeHeapKb != null && Number.isFinite(Number(node.freeHeapKb))
            ? `${Math.round(Number(node.freeHeapKb))} KB ${tr("free", "trống")}`
            : "—",
        mono: true,
      },
      {
        label: tr("Uptime / RSSI", "Uptime / Tín hiệu"),
        value:
          node.uptimeS != null || (node.parentRssi != null && node.parentRssi !== 0)
            ? `${formatUptime(node.uptimeS)}${node.parentRssi != null && node.parentRssi !== 0 ? ` · ${node.parentRssi} dBm` : ""}`
            : "—",
        mono: true,
      },
      {
        label: tr("SD Storage", "Bộ nhớ thẻ SD"),
        value: sdText,
        mono: true,
        danger: sdAtCap80,
      },
      {
        label: tr("Runtime Errors", "Lỗi Runtime"),
        badge:
          Array.isArray(node.runtimeErrors) && node.runtimeErrors.length > 0
            ? { text: `${node.runtimeErrors.length} ${tr("code(s)", "mã lỗi")}`, tone: "warning" }
            : { text: tr("None", "Không có"), tone: "success" },
      },
      { label: "Node RTC", value: node.rtcIso || "—", mono: true },
      { label: tr("Latency", "Độ trễ"), value: formatLatency(node.latencyMs), mono: true },
      { label: tr("Last Seen", "Gần nhất"), value: node.lastSeenIso ? new Date(node.lastSeenIso).toLocaleString() : "—", mono: true },
    ];
  }, [node, nodeSdInfo, tr]);

  const runtimeErrorDetails = useMemo(() => {
    const codes = Array.isArray(node?.runtimeErrors) ? node.runtimeErrors : [];
    return codes.map((code) => resolveMrrErrorCode(code));
  }, [node]);

  return (
    <DashboardLayout>
      <DashboardNavbar />

      {/* Top Back & Status Bar */}
      <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 1.5, mb: 2.5 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
          <Button
            component={NavLink}
            to="/nodes"
            size="small"
            startIcon={<IoArrowBackOutline size={15} />}
            sx={secondaryBtnSx}
          >
            {tr("Back to Nodes", "Quay lại danh sách Node")}
          </Button>
          <Typography sx={{ fontSize: "0.875rem", color: TOKENS.textSecondary, ...monoSx }}>
            {decodedNodeId}
          </Typography>
        </Box>

        {lastActionStatus && (
          <Box component="span" sx={statusBadgeSx("info")}>
            [{lastActionStatus.time}] {lastActionStatus.text}
          </Box>
        )}
      </Box>

      {!node ? (
        <Box sx={{ ...panelSx, py: 5, textAlign: "center" }}>
          <Typography sx={{ fontSize: "0.9375rem", fontWeight: 600, color: TOKENS.textPrimary }}>
            {tr("Node Not Found in Live Snapshot", "Không tìm thấy Node trong dữ liệu hiện tại")}
          </Typography>
          <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, mt: 0.75 }}>
            {tr("No telemetry has been received for", "Chưa nhận được bản tin nào từ")}{" "}
            <span style={{ fontFamily: TOKENS.fontMono }}>{decodedNodeId}</span>{" "}
            {tr("in the active session.", "trong phiên đang hoạt động.")}
          </Typography>
        </Box>
      ) : (
        <Grid container spacing={2.5} alignItems="flex-start">
          {/* Left Column: Fixed Node Metadata */}
          <Grid item xs={12} lg={4}>
            <Box sx={panelSx}>
              <Typography component="h2" sx={{ ...sectionTitleSx, mb: 1.5 }}>
                {tr("Node Specification", "Thông số Node")}
              </Typography>
              <Box sx={{ display: "flex", flexDirection: "column" }}>
                {infoRows.map((row, idx) => (
                  <Box key={row.label}>
                    <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1.5, py: 1 }}>
                      <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary }}>
                        {row.label}
                      </Typography>
                      {row.badge ? (
                        <Box component="span" sx={statusBadgeSx(row.badge.tone)}>
                          {row.badge.text}
                        </Box>
                      ) : row.meter ? (
                        <Box sx={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 0.45, minWidth: 132 }}>
                          <Typography
                            sx={{
                              fontSize: "0.8125rem",
                              fontWeight: 600,
                              color: perfColor(row.meter.pct),
                              textAlign: "right",
                              ...monoSx,
                              ...tabularSx,
                            }}
                          >
                            {row.meter.text}
                          </Typography>
                          <LinearProgress
                            variant="determinate"
                            value={row.meter.pct}
                            sx={{
                              width: "100%",
                              height: 5,
                              borderRadius: "999px",
                              backgroundColor: TOKENS.bgHover,
                              "& .MuiLinearProgress-bar": {
                                borderRadius: "999px",
                                backgroundColor: perfColor(row.meter.pct),
                              },
                            }}
                          />
                        </Box>
                      ) : (
                        <Typography
                          sx={{
                            fontSize: "0.8125rem",
                            fontWeight: row.danger ? 700 : 500,
                            color: row.danger ? TOKENS.error : TOKENS.textPrimary,
                            textAlign: "right",
                            wordBreak: "break-word",
                            ...(row.mono ? monoSx : {}),
                          }}
                        >
                          {row.value}
                        </Typography>
                      )}
                    </Box>
                    {idx < infoRows.length - 1 && <Divider sx={{ my: 0, borderColor: TOKENS.borderSubtle }} />}
                  </Box>
                ))}
              </Box>
              {node.meshLevel !== 0 && node.meshLevel !== 1 && (
                <Box sx={{ mt: 2, pt: 1.5, borderTop: `1px solid ${TOKENS.borderSubtle}` }}>
                  <Button
                    fullWidth
                    size="small"
                    disabled={!wsConnected}
                    onClick={requestUnbindNode}
                    sx={dangerBtnSx}
                  >
                    {tr("Unbind from Gateway", "Gỡ khóa khỏi Gateway (Unbind)")}
                  </Button>
                </Box>
              )}
            </Box>
          </Grid>

          {/* Right Column: Tabs */}
          <Grid item xs={12} lg={8}>
            <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <Box
                sx={{
                  backgroundColor: TOKENS.bgSurface,
                  border: `1px solid ${TOKENS.borderDefault}`,
                  borderRadius: "10px",
                  px: 1,
                }}
              >
                <Tabs
                  value={activeTab}
                  onChange={(_e, val) => setActiveTab(val)}
                  variant="scrollable"
                  scrollButtons="auto"
                  sx={{
                    minHeight: 44,
                    backgroundColor: "transparent",
                    p: 0,
                    "& .MuiTabs-indicator": { backgroundColor: TOKENS.accent, height: 2, borderRadius: "2px" },
                    "& .MuiTab-root": {
                      minHeight: 44,
                      minWidth: "auto",
                      textTransform: "none",
                      fontSize: "0.875rem",
                      fontWeight: 500,
                      color: `${TOKENS.textSecondary} !important`,
                      px: 2,
                      py: 1,
                      "&.Mui-selected": { color: `${TOKENS.textPrimary} !important`, fontWeight: 600 },
                      "&:hover": { color: `${TOKENS.textPrimary} !important` },
                    },
                  }}
                >
                  <Tab label={tr("Sensors & Health", "Cảm biến & Tình trạng")} value="sensors" />
                  <Tab label={tr("Sampling Config", "Cấu hình tần số gửi")} value="sampling" />
                  <Tab label={tr("Power Manager (IP5306)", "Quản lý nguồn (IP5306)")} value="power" />
                  <Tab label={tr("Actuators (3 Channels)", "Điều khiển Actuator (3 kênh)")} value="actuator" />
                  <Tab label={tr("SD Card", "Thẻ nhớ SD")} value="sdcard" />
                </Tabs>
              </Box>

              {/* TAB 1: SENSORS & HEALTH */}
              {activeTab === "sensors" && (
                <>
                  <Box sx={panelSx}>
                    <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 1.5 }}>
                      <Typography component="h3" sx={sectionTitleSx}>
                        {tr("Runtime Error Diagnostics", "Chẩn đoán lỗi Runtime")}
                      </Typography>
                      <Box component="span" sx={statusBadgeSx(runtimeErrorDetails.length > 0 ? "warning" : "success")}>
                        {runtimeErrorDetails.length > 0
                          ? `${runtimeErrorDetails.length} ${tr("active", "đang có")}`
                          : tr("Nominal", "Bình thường")}
                      </Box>
                    </Box>

                    {runtimeErrorDetails.length === 0 ? (
                      <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary }}>
                        {tr("No runtime error codes reported by this node.", "Node không báo mã lỗi runtime nào.")}
                      </Typography>
                    ) : (
                      <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
                        {runtimeErrorDetails.map((item, idx) => (
                          <Box key={`${item.rawCode || "err"}-${idx}`} sx={wellSx}>
                            <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.warning, ...monoSx }}>
                              {item.normalized || String(item.rawCode || "—")} — {item.summary || "Unknown error code"}
                            </Typography>
                            {item.matches.length === 0 ? (
                              <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.5 }}>
                                No definition matched in ErrorCodes.h registry.
                              </Typography>
                            ) : (
                              item.matches.slice(0, 3).map((m) => (
                                <Typography key={`${m.symbol}-${m.codeHex}`} sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.25, ...monoSx }}>
                                  {m.codeHex} · [{m.moduleLabel}] {m.symbol} — {m.description}
                                </Typography>
                              ))
                            )}
                          </Box>
                        ))}
                      </Box>
                    )}
                  </Box>

                  <Box sx={panelSx}>
                    <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 1, mb: 1.5 }}>
                      <Typography component="h3" sx={sectionTitleSx}>
                        {tr("Live Sensor Readings", "Giá trị cảm biến trực tiếp")}
                      </Typography>
                      <Button
                        size="small"
                        onClick={() => setActiveTab("sampling")}
                        sx={{ ...secondaryBtnSx, py: 0.35, px: 1.25, fontSize: "0.75rem" }}
                      >
                        {tr("Send Rate", "Tốc độ gửi")}: {activeNodeFreqHz} Hz
                      </Button>
                    </Box>

                    {sensorRows.length === 0 ? (
                      <Box sx={{ ...wellSx, py: 3, textAlign: "center" }}>
                        <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary }}>
                          No sensor channels reported by this node yet.
                        </Typography>
                      </Box>
                    ) : (
                      <Grid container spacing={1.5}>
                        {sensorRows.map((s) => (
                          <Grid key={s.key} item xs={12} sm={6}>
                            <Box sx={{ ...wellSx, height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 1.25 }}>
                              <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 1 }}>
                                <Box>
                                  <Typography sx={{ fontSize: "0.875rem", fontWeight: 600, color: TOKENS.textPrimary }}>
                                    {s.sensorName}
                                  </Typography>
                                  <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>
                                    Port {s.port} · {s.label}
                                  </Typography>
                                </Box>
                                {s.unit && (
                                  <Typography sx={{ fontSize: "0.75rem", fontWeight: 600, color: TOKENS.accent, ...monoSx }}>
                                    {s.unit}
                                  </Typography>
                                )}
                              </Box>
                              <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 1 }}>
                                <Typography sx={{ fontSize: "1.375rem", fontWeight: 600, color: TOKENS.textPrimary, ...monoSx }}>
                                  {Number.isFinite(Number(s.value)) ? Number(s.value).toFixed(3) : String(s.value)}
                                </Typography>
                                <FlatSparkline data={sensorHistories[s.key]} />
                              </Box>
                            </Box>
                          </Grid>
                        ))}
                      </Grid>
                    )}
                  </Box>
                </>
              )}

              {/* TAB 2: SAMPLING CONFIG (NODE & PER-PORT READ/SEND RATES) */}
              {activeTab === "sampling" && (
                <>
                  <Box sx={panelSx}>
                    <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 1.5, mb: 2 }}>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                        <Typography component="h3" sx={sectionTitleSx}>
                          {tr("Node Telemetry Send Frequency", "Tần số gửi dữ liệu của Node")}
                        </Typography>
                        <Box
                          component="span"
                          sx={statusBadgeSx(
                            activeNodeFreqHz === 0 ? "warning" : activeNodeFreqHz > 10 ? "info" : "success"
                          )}
                        >
                          {activeNodeFreqHz === 0
                            ? tr("Stopped · 0 Hz", "Đã dừng · 0 Hz")
                            : activeNodeFreqHz <= 10
                              ? `${activeNodeFreqHz} Hz · Direct MSBIN v4`
                              : `${activeNodeFreqHz} Hz · Batch MSBIN v4`}
                        </Box>
                      </Box>
                      <Button
                        size="small"
                        startIcon={<IoRefreshOutline size={14} />}
                        onClick={handleQueryNodeFreq}
                        sx={secondaryBtnSx}
                      >
                        {tr("Sync from Node", "Đồng bộ từ Node")}
                      </Button>
                    </Box>

                    <Box sx={{ ...wellSx, display: "flex", flexDirection: "column", gap: 1.5 }}>
                      {/* Custom Frequency Input */}
                      <Box>
                        <Typography sx={{ ...labelCapsSx, mb: 0.75 }}>
                          {tr("Custom Send Rate (0 – 10,000 Hz)", "Tần số gửi tùy chỉnh (0 – 10,000 Hz)")}
                        </Typography>
                        <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                          <TextField
                            size="small"
                            type="number"
                            placeholder="Hz"
                            value={nodeFreqDraft}
                            onChange={(e) => setNodeFreqDraft(e.target.value)}
                            inputProps={{ min: 0, max: 10000, step: 1 }}
                            sx={{
                              ...filterInputSx,
                              width: 180,
                              "& .MuiInputBase-input": { ...monoSx, py: 0.8 },
                            }}
                          />
                          <Button
                            size="small"
                            onClick={() => handleApplyNodeFreq(nodeFreqDraft)}
                            sx={{ ...primaryBtnSx, px: 2.25, py: 0.75 }}
                          >
                            {tr("Apply to Node", "Áp dụng xuống Node")}
                          </Button>
                          <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, ml: { sm: "auto" }, ...monoSx }}>
                            {activeNodeFreqHz > 0
                              ? `TX Period: ${activeNodeFreqHz <= 10 ? `${Math.round(1000 / activeNodeFreqHz)} ms` : "Auto-batch"}`
                              : "TX Paused"}
                          </Typography>
                        </Box>
                      </Box>
                    </Box>
                  </Box>

                  {/* DS3231 1-PPS Hardware Clock Discipline Control */}
                  <Box sx={panelSx}>
                    <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 1.5, mb: 1.5 }}>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                        <Typography component="h3" sx={sectionTitleSx}>
                          {tr("DS3231 1-PPS Clock Calibration", "Hiệu chuẩn đồng hồ DS3231 1-PPS")}
                        </Typography>
                        <Box
                          component="span"
                          sx={statusBadgeSx(
                            !ppsEnabled
                              ? "neutral"
                              : ppsActive
                                ? "success"
                                : ppsInfo?.state === 3
                                  ? "warning"
                                  : "info"
                          )}
                        >
                          {!ppsEnabled
                            ? tr("OFF · Free-running XO", "TẮT · Thạch anh ESP32 tự chạy")
                            : ppsActive
                              ? tr("LOCKED · 1-PPS Active", "ĐÃ KHÓA · 1-PPS Hoạt động")
                              : ppsInfo?.state === 3
                                ? tr("No 1-PPS Signal", "Không có tín hiệu 1-PPS")
                                : tr("Detecting (10s)...", "Đang dò 1-PPS (10s)...")}
                        </Box>
                      </Box>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                        <Button
                          size="small"
                          startIcon={<IoRefreshOutline size={14} />}
                          onClick={handleQueryPpsStatus}
                          sx={secondaryBtnSx}
                        >
                          {tr("Refresh", "Làm mới")}
                        </Button>
                        <Button
                          size="small"
                          onClick={() => handleTogglePpsMode(!ppsEnabled)}
                          sx={
                            ppsEnabled && ppsActive
                              ? {
                                  ...primaryBtnSx,
                                  minWidth: 108,
                                  px: 2.25,
                                  py: 0.65,
                                  fontWeight: 700,
                                }
                              : ppsEnabled && ppsInfo?.state === 3
                                ? {
                                    ...secondaryBtnSx,
                                    minWidth: 108,
                                    px: 2,
                                    py: 0.65,
                                    borderColor: TOKENS.warning,
                                    color: TOKENS.warning,
                                  }
                                : ppsEnabled
                                  ? {
                                      ...secondaryBtnSx,
                                      minWidth: 116,
                                      px: 2,
                                      py: 0.65,
                                      borderColor: TOKENS.accent,
                                      color: TOKENS.accent,
                                      backgroundColor: TOKENS.accentSoft,
                                    }
                                  : {
                                      ...secondaryBtnSx,
                                      minWidth: 108,
                                      px: 2.25,
                                      py: 0.65,
                                    }
                          }
                        >
                          {!ppsEnabled
                            ? tr("OFF", "Tắt")
                            : ppsActive
                              ? tr("ON", "Bật")
                              : ppsInfo?.state === 3
                                ? tr("No Signal", "Không có xung")
                                : "Scanning..."}
                        </Button>
                      </Box>
                    </Box>

                    <Box sx={{ ...wellSx, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 1.5 }}>
                      <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>
                        {ppsEnabled
                          ? tr(
                              "Disciplines ESP32 timestamp & 1–10 kHz sampling rate via DS3231 1 Hz TCXO (±2 ppm). Claims GPIO 26 while active.",
                              "Đồng bộ timestamp & tần số lấy mẫu 1–10 kHz theo DS3231 1 Hz TCXO (±2 ppm). Chiếm chân GPIO 26 khi đang khóa."
                            )
                          : tr(
                              "1-PPS disabled: Node uses raw ESP32 crystal and releases GPIO 26 for PIN_PULSE_1 (DHT11/DHT22).",
                              "Đã tắt 1-PPS: Node dùng thạch anh ESP32 tự do và giải phóng chân GPIO 26 cho PIN_PULSE_1 (DHT11/DHT22)."
                            )}
                      </Typography>
                      {ppsInfo && (
                        <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, ...monoSx }}>
                          {`GPIO ${ppsInfo.gpio ?? 26} · Drift: ${Number.isFinite(Number(ppsInfo.drift_ppm)) ? `${Number(ppsInfo.drift_ppm) >= 0 ? "+" : ""}${Number(ppsInfo.drift_ppm).toFixed(2)}` : "0.00"} ppm · Pulses: ${ppsInfo.pulses ?? 0}`}
                        </Typography>
                      )}
                    </Box>
                  </Box>

                  {/* Software-Configurable Per-Port Sensor Read & Send Rates */}
                  <Box sx={panelSx}>
                    <Typography component="h3" sx={{ ...sectionTitleSx, mb: 1.5 }}>
                      {tr("Per-Port Sensor Read & Send Frequency", "Cấu hình tần số đọc & gửi theo từng Port")}
                    </Typography>

                    {hardwareSensorRates.length === 0 ? (
                      <Box sx={{ ...wellSx, py: 2.5, textAlign: "center" }}>
                        <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary }}>
                          {tr("No sensor ports currently reported by this node.", "Chưa có cổng cảm biến nào được báo từ Node này.")}
                        </Typography>
                      </Box>
                    ) : (
                      <Grid container spacing={1.5}>
                        {hardwareSensorRates.map((row) => {
                          const readDraft = portReadDrafts[row.port] ?? String(row.activeReadHz);
                          const sendDraft = portSendDrafts[row.port] ?? String(row.activeSendHz);
                          return (
                            <Grid key={`hw-rate-${row.port}`} item xs={12} md={6}>
                              <Box sx={{ ...wellSx, display: "flex", flexDirection: "column", gap: 1.25 }}>
                                <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 1 }}>
                                  <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                                    <Box component="span" sx={statusBadgeSx("info")}>
                                      Port {row.port}
                                    </Box>
                                    <Typography sx={{ fontSize: "0.875rem", fontWeight: 600, color: TOKENS.textPrimary }}>
                                      {row.sensorName}
                                    </Typography>
                                  </Box>
                                  <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, ...monoSx }}>
                                    {tr("Default", "Mặc định")}: {row.hwHz} Hz
                                  </Typography>
                                </Box>

                                <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1 }}>
                                  <Box>
                                    <Typography sx={{ ...labelCapsSx, mb: 0.5 }}>
                                      {tr("Read Rate (Hz)", "Tần số đọc (Hz)")}
                                    </Typography>
                                    <TextField
                                      size="small"
                                      fullWidth
                                      type="number"
                                      value={readDraft}
                                      onChange={(e) =>
                                        setPortReadDrafts((prev) => ({ ...prev, [row.port]: e.target.value }))
                                      }
                                      inputProps={{ min: 0, max: 1000, step: 0.1 }}
                                      sx={{
                                        ...filterInputSx,
                                        "& .MuiInputBase-input": { ...monoSx, py: 0.65 },
                                      }}
                                    />
                                  </Box>
                                  <Box>
                                    <Typography sx={{ ...labelCapsSx, mb: 0.5 }}>
                                      {tr("Send Rate (Hz)", "Tần số gửi (Hz)")}
                                    </Typography>
                                    <TextField
                                      size="small"
                                      fullWidth
                                      type="number"
                                      value={sendDraft}
                                      onChange={(e) =>
                                        setPortSendDrafts((prev) => ({ ...prev, [row.port]: e.target.value }))
                                      }
                                      inputProps={{ min: 0, max: 10000, step: 1 }}
                                      sx={{
                                        ...filterInputSx,
                                        "& .MuiInputBase-input": { ...monoSx, py: 0.65 },
                                      }}
                                    />
                                  </Box>
                                </Box>

                                <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1, pt: 0.25 }}>
                                  <Button
                                    size="small"
                                    onClick={() => handleApplyPortConfig(row.port, row.hwHz, sendDraft)}
                                    sx={{ ...secondaryBtnSx, fontSize: "0.75rem", py: 0.5, px: 1.25 }}
                                  >
                                    {tr("Reset Default", "Mặc định")} ({row.hwHz} Hz)
                                  </Button>
                                  <Button
                                    size="small"
                                    onClick={() => handleApplyPortConfig(row.port, readDraft, sendDraft)}
                                    sx={{ ...primaryBtnSx, fontSize: "0.75rem", py: 0.5, px: 1.75 }}
                                  >
                                    {tr("Apply Port", "Áp dụng")} {row.port}
                                  </Button>
                                </Box>
                              </Box>
                            </Grid>
                          );
                        })}
                      </Grid>
                    )}
                  </Box>

                  {lastActionStatus?.payload?.type === "set_mode" && (
                    <Box sx={panelSx}>
                      <Typography sx={{ ...labelCapsSx, mb: 1 }}>
                        Last Dispatched Command
                      </Typography>
                      <Box
                        component="pre"
                        sx={{
                          ...wellSx,
                          m: 0,
                          fontSize: "0.75rem",
                          color: TOKENS.accent,
                          overflowX: "auto",
                          ...monoSx,
                        }}
                      >
                        {JSON.stringify(lastActionStatus.payload, null, 2)}
                      </Box>
                    </Box>
                  )}
                </>
              )}

              {/* TAB 2: POWER MANAGER (IP5306 + POWER RAILS) */}
              {activeTab === "power" && (
                <>
                  <Box sx={panelSx}>
                    <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 1, mb: 2 }}>
                      <Box>
                        <Typography component="h3" sx={sectionTitleSx}>
                          IP5306 Battery &amp; Power Telemetry
                        </Typography>
                        <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>
                          I2C PMIC (0x75)
                        </Typography>
                      </Box>
                      <Box component="span" sx={statusBadgeSx(isCharging ? "success" : "info")}>
                        {isCharging ? "Charging" : "Discharging"}
                      </Box>
                    </Box>

                    <Grid container spacing={1.5}>
                      <Grid item xs={12} sm={4}>
                        <Box sx={wellSx}>
                          <Typography sx={labelCapsSx}>Battery Level</Typography>
                          <Typography sx={{ fontSize: "1.5rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.5, ...monoSx }}>
                            {batteryPercent}%
                          </Typography>
                          <LinearProgress
                            variant="determinate"
                            value={Math.max(0, Math.min(100, batteryPercent))}
                            sx={{
                              mt: 1,
                              height: 6,
                              borderRadius: 3,
                              backgroundColor: TOKENS.borderSubtle,
                              "& .MuiLinearProgress-bar": {
                                backgroundColor: batteryPercent > 50 ? TOKENS.success : batteryPercent > 20 ? TOKENS.warning : TOKENS.error,
                              },
                            }}
                          />
                        </Box>
                      </Grid>
                      <Grid item xs={6} sm={4}>
                        <Box sx={wellSx}>
                          <Typography sx={labelCapsSx}>Battery Voltage</Typography>
                          <Typography sx={{ fontSize: "1.5rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.5, ...monoSx }}>
                            {batteryVoltage.toFixed(2)} V
                          </Typography>
                          <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.5, ...tabularSx }}>
                            Range 3.00V – 4.20V
                          </Typography>
                        </Box>
                      </Grid>
                      <Grid item xs={6} sm={4}>
                        <Box sx={wellSx}>
                          <Typography sx={labelCapsSx}>Supply Mode</Typography>
                          <Typography sx={{ fontSize: "0.9375rem", fontWeight: 600, color: TOKENS.textPrimary, mt: 0.75 }}>
                            {isCharging ? "Constant Current" : "Battery Standalone"}
                          </Typography>
                          <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mt: 0.5 }}>
                            Input: 5.0V USB / Solar
                          </Typography>
                        </Box>
                      </Grid>
                    </Grid>
                  </Box>

                  <Box sx={panelSx}>
                    <Typography component="h3" sx={sectionTitleSx}>
                      Peripheral Power Rails
                    </Typography>
                    <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mb: 2 }}>
                      Switching rails affects live hardware immediately. Confirmation is required before dispatching.
                    </Typography>

                    <Grid container spacing={1.5}>
                      <Grid item xs={12} sm={6}>
                        <Box sx={{ ...wellSx, borderColor: rail5v ? TOKENS.accentBorder : TOKENS.borderSubtle }}>
                          <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 1 }}>
                            <Typography sx={{ fontSize: "0.9375rem", fontWeight: 600, color: TOKENS.textPrimary }}>
                              5.0V Power Rail
                            </Typography>
                            <Switch
                              checked={rail5v}
                              onChange={(e) => requestToggleRail("5v", e.target.checked)}
                              inputProps={{ "aria-label": "Toggle 5V power rail" }}
                            />
                          </Box>
                          <Box component="span" sx={statusBadgeSx(rail5v ? "success" : "neutral")}>
                            {rail5v ? "5.0V Active" : "5.0V Off"}
                          </Box>
                          <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 1.25 }}>
                            Supplies high-drain 5V peripherals: PMS7003 particulate sensor and MH-Z14A CO2 sensor.
                          </Typography>
                        </Box>
                      </Grid>

                      <Grid item xs={12} sm={6}>
                        <Box sx={{ ...wellSx, borderColor: rail3v3 ? TOKENS.accentBorder : TOKENS.borderSubtle }}>
                          <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 1 }}>
                            <Typography sx={{ fontSize: "0.9375rem", fontWeight: 600, color: TOKENS.textPrimary }}>
                              3.3V Power Rail
                            </Typography>
                            <Switch
                              checked={rail3v3}
                              onChange={(e) => requestToggleRail("3v3", e.target.checked)}
                              inputProps={{ "aria-label": "Toggle 3.3V power rail" }}
                            />
                          </Box>
                          <Box component="span" sx={statusBadgeSx(rail3v3 ? "success" : "neutral")}>
                            {rail3v3 ? "3.3V Active" : "3.3V Off"}
                          </Box>
                          <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 1.25 }}>
                            Supplies 3.3V I2C/SPI sensor bus: BME280, AHT10, and DHT22 modules.
                          </Typography>
                        </Box>
                      </Grid>
                    </Grid>
                  </Box>

                  <Box sx={panelSx}>
                    <Typography component="h3" sx={{ ...sectionTitleSx, mb: 1.5 }}>
                      IP5306 Register Configuration
                    </Typography>

                    <Grid container spacing={1.5}>
                      <Grid item xs={12} sm={6}>
                        <Box sx={{ ...wellSx, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          <Box>
                            <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textPrimary }}>
                              Boost 5V Output Circuit
                            </Typography>
                            <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>
                              Enable synchronous 5V step-up converter
                            </Typography>
                          </Box>
                          <Switch
                            checked={ip5306Boost}
                            onChange={(e) => setIp5306Boost(e.target.checked)}
                            inputProps={{ "aria-label": "Enable IP5306 5V boost" }}
                          />
                        </Box>
                      </Grid>

                      <Grid item xs={12} sm={6}>
                        <Box sx={{ ...wellSx, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          <Box>
                            <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textPrimary }}>
                              Light-Load Auto Shutdown
                            </Typography>
                            <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>
                              Shut down below 45 mA (keep OFF for sensors)
                            </Typography>
                          </Box>
                          <Switch
                            checked={ip5306LightLoad}
                            onChange={(e) => setIp5306LightLoad(e.target.checked)}
                            inputProps={{ "aria-label": "Enable IP5306 light-load shutdown" }}
                          />
                        </Box>
                      </Grid>

                      <Grid item xs={12} sm={6}>
                        <TextField
                          select
                          fullWidth
                          size="small"
                          label="Power Key Off Mode"
                          value={ip5306KeyMode}
                          onChange={(e) => setIp5306KeyMode(e.target.value)}
                          SelectProps={{ MenuProps: selectMenuProps }}
                          sx={filterInputSx}
                        >
                          <MenuItem value="double_click">Double Click to Shutdown</MenuItem>
                          <MenuItem value="long_press">Long Press (&gt; 2s) to Shutdown</MenuItem>
                        </TextField>
                      </Grid>

                      <Grid item xs={12} sm={6} sx={{ display: "flex", alignItems: "center" }}>
                        <Button fullWidth variant="contained" onClick={handleSaveIp5306Config} sx={primaryBtnSx}>
                          Apply IP5306 Configuration
                        </Button>
                      </Grid>
                    </Grid>
                  </Box>
                </>
              )}

              {/* TAB 3: ACTUATOR CONTROL */}
              {activeTab === "actuator" && (
                <>
                  <Box sx={panelSx}>
                    <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 1.5, mb: 2 }}>
                      <Box>
                        <Typography component="h3" sx={sectionTitleSx}>
                          Hardware Actuator Channels
                        </Typography>
                        <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>
                          Direct control for relays, solenoid valves, fans, and alarms
                        </Typography>
                      </Box>
                      <Button size="small" onClick={requestEmergencyAllOff} sx={dangerBtnSx}>
                        Emergency All OFF
                      </Button>
                    </Box>

                    <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
                      {actuators.map((ch) => (
                        <Box
                          key={ch.id}
                          sx={{
                            ...wellSx,
                            borderColor: ch.state ? TOKENS.successBorder : TOKENS.borderSubtle,
                          }}
                        >
                          <Grid container spacing={2} alignItems="center">
                            <Grid item xs={12} sm={4}>
                              <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 0.5 }}>
                                <Box component="span" sx={statusBadgeSx("info")}>
                                  CH {ch.id}
                                </Box>
                                <Typography sx={{ fontSize: "0.875rem", fontWeight: 600, color: TOKENS.textPrimary }}>
                                  {ch.name}
                                </Typography>
                              </Box>
                              <Box component="span" sx={statusBadgeSx(ch.state ? "success" : "neutral")}>
                                {ch.state ? "Active (ON)" : "Inactive (OFF)"}
                              </Box>
                            </Grid>

                            <Grid item xs={12} sm={4}>
                              <TextField
                                select
                                fullWidth
                                size="small"
                                label="Operating Mode"
                                value={ch.mode}
                                onChange={(e) =>
                                  setActuators((prev) =>
                                    prev.map((c) => (c.id === ch.id ? { ...c, mode: e.target.value } : c))
                                  )
                                }
                                SelectProps={{ MenuProps: selectMenuProps }}
                                sx={filterInputSx}
                              >
                                <MenuItem value="manual">Manual Toggle</MenuItem>
                                <MenuItem value="pulse">Timed Pulse</MenuItem>
                                <MenuItem value="auto">Auto Threshold</MenuItem>
                              </TextField>
                            </Grid>

                            <Grid item xs={12} sm={4} sx={{ display: "flex", justifyContent: { xs: "flex-start", sm: "flex-end" }, alignItems: "center", gap: 1 }}>
                              {ch.mode === "pulse" ? (
                                <>
                                  <Button size="small" onClick={() => handlePulseActuator(ch.id, 5)} sx={secondaryBtnSx}>
                                    Pulse 5s
                                  </Button>
                                  <Button size="small" onClick={() => handlePulseActuator(ch.id, 10)} sx={secondaryBtnSx}>
                                    Pulse 10s
                                  </Button>
                                </>
                              ) : (
                                <Switch
                                  checked={ch.state}
                                  onChange={(e) => handleToggleActuator(ch.id, e.target.checked)}
                                  inputProps={{ "aria-label": `Toggle ${ch.name}` }}
                                />
                              )}
                            </Grid>
                          </Grid>
                        </Box>
                      ))}
                    </Box>
                  </Box>

                  {lastActionStatus && (
                    <Box sx={panelSx}>
                      <Typography sx={{ ...labelCapsSx, mb: 1 }}>
                        Last Dispatched WebSocket Command
                      </Typography>
                      <Box
                        component="pre"
                        sx={{
                          ...wellSx,
                          m: 0,
                          fontSize: "0.75rem",
                          color: TOKENS.accent,
                          overflowX: "auto",
                          ...monoSx,
                        }}
                      >
                        {JSON.stringify(lastActionStatus.payload, null, 2)}
                      </Box>
                    </Box>
                  )}
                </>
              )}

              {/* TAB 4: SD CARD STORAGE MANAGER */}
              {activeTab === "sdcard" && (
                <SdCardManagerPanel
                  scope="node"
                  gwId={node?.gw_id || ""}
                  targetMac={nodeKey}
                  deviceLabel={node?.nodeName || ""}
                  initialStatus={nodeSdInfo}
                  online={Boolean(node?.online)}
                  title={tr(`Node SD Card (${nodeKey})`, `Quản lý thẻ nhớ SD Node (${nodeKey})`)}
                />
              )}
            </Box>
          </Grid>
        </Grid>
      )}

      {/* Safety Confirmation Dialog for Power Rails & Emergency Stop */}
      <Dialog
        open={Boolean(pendingConfirm)}
        onClose={() => setPendingConfirm(null)}
        PaperProps={{ sx: { ...dialogPaperSx, width: "100%", maxWidth: 420 } }}
      >
        <DialogTitle sx={{ fontSize: "1rem", fontWeight: 600, color: pendingConfirm?.danger ? TOKENS.error : TOKENS.textPrimary }}>
          {pendingConfirm?.title}
        </DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: "0.875rem", color: TOKENS.textPrimary }}>
            {pendingConfirm?.body}
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setPendingConfirm(null)} sx={secondaryBtnSx}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              const fn = pendingConfirm?.onConfirm;
              setPendingConfirm(null);
              if (fn) fn();
            }}
            sx={pendingConfirm?.danger ? dangerBtnSx : primaryBtnSx}
          >
            Confirm Action
          </Button>
        </DialogActions>
      </Dialog>
    </DashboardLayout>
  );
}

export default NodeDetail;
