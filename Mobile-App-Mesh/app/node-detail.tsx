import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  Activity,
  AlertTriangle,
  Battery,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Clock,
  Cpu,
  LineChart,
  Power,
  Radio,
  RefreshCw,
  Sliders,
  Unlink,
  Zap,
} from 'lucide-react-native';

import { MiniLineChart } from '@/components/MiniLineChart';
import SdCardManagerPanel from '@/components/SdCardManagerPanel';
import { COLORS, MONO_TEXT, SIZES } from '@/constants/theme';
import { useHistoryFilterStore } from '@/store/useHistoryFilterStore';
import { useTr } from '@/store/useLanguageStore';
import { useMeshStore } from '@/store/useMeshStore';
import { useToastStore } from '@/store/useToastStore';
import { resolveMrrErrorCode } from '@/utils/mrsErrorCodes';

type DetailTab = 'sensors' | 'sampling' | 'power' | 'actuators' | 'sd';

const NODE_FREQ_PRESETS = [0, 1, 2, 5, 10];
const PULSE_PRESETS = [5, 15, 30];

function formatUptime(seconds?: number): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '—';
  const s = Math.floor(seconds);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

function formatPacketLoss(val?: number): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
  return `${val.toFixed(1)}%`;
}

function formatLatency(ms?: number | null): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
  return `${Math.round(ms)} ms`;
}

function perfColor(pct: number): string {
  if (pct >= 85) return COLORS.error;
  if (pct >= 60) return COLORS.warning;
  return COLORS.success;
}

type SpecBadgeTone = 'success' | 'error' | 'warning' | 'info' | 'neutral';

function badgeStyleForTone(tone: SpecBadgeTone) {
  switch (tone) {
    case 'success':
      return { bg: COLORS.successDark, border: COLORS.successBorder, text: COLORS.success };
    case 'error':
      return { bg: COLORS.errorDark, border: COLORS.errorBorder, text: COLORS.error };
    case 'warning':
      return { bg: COLORS.warningDark, border: COLORS.warningBorder, text: COLORS.warning };
    case 'info':
      return { bg: COLORS.primaryTint, border: COLORS.primaryBorder, text: COLORS.primary };
    default:
      return { bg: COLORS.surfaceWell, border: COLORS.borderStrong, text: COLORS.secondary };
  }
}

type SpecRow = {
  label: string;
  value?: string;
  mono?: boolean;
  danger?: boolean;
  badge?: { text: string; tone: SpecBadgeTone };
  meter?: { pct: number; text: string } | null;
};

type ActuatorChannel = {
  id: number;
  name: string;
  state: boolean;
  mode: string;
};

export default function NodeDetailScreen() {
  const router = useRouter();
  const { tr } = useTr();
  const params = useLocalSearchParams<{ mac?: string }>();
  const macParam = Array.isArray(params.mac) ? params.mac[0] : params.mac || '';

  const nodesRecord = useMeshStore((s) => s.nodes);
  const wsStatus = useMeshStore((s) => s.wsStatus);
  const sendWsMessage = useMeshStore((s) => s.sendWsMessage);
  const nodePowerByMac = useMeshStore((s) => s.nodePowerByMac);
  const nodeActuatorByMac = useMeshStore((s) => s.nodeActuatorByMac);
  const nodeFreqByMac = useMeshStore((s) => s.nodeFreqByMac);
  const sdStatusByKey = useMeshStore((s) => s.sdStatusByKey);
  const sensorCatalog = useMeshStore((s) => s.sensorCatalog);
  const setSelectedMac = useHistoryFilterStore((s) => s.setSelectedMac);

  const node = useMemo(() => {
    if (!macParam) return null;
    if (nodesRecord[macParam]) return nodesRecord[macParam];
    const upper = macParam.toUpperCase();
    return Object.values(nodesRecord).find((n) => n.ip.toUpperCase() === upper) || null;
  }, [nodesRecord, macParam]);

  const targetMac = (node?.ip || macParam).toUpperCase();
  const remotePower = nodePowerByMac[targetMac];
  const remoteActuator = nodeActuatorByMac[targetMac];
  const remoteFreq = nodeFreqByMac[targetMac];
  const nodeSdInfo = sdStatusByKey[`node:${targetMac}`] || null;

  const [activeTab, setActiveTab] = useState<DetailTab>('sensors');
  const [specsExpanded, setSpecsExpanded] = useState(true);
  const [lastActionText, setLastActionText] = useState<string | null>(null);
  const [sensorHistories, setSensorHistories] = useState<Record<string, number[]>>({});

  // Sampling state
  const [freqDraft, setFreqDraft] = useState('1');
  const [portReadDrafts, setPortReadDrafts] = useState<Record<number, string>>({});
  const [portSendDrafts, setPortSendDrafts] = useState<Record<number, string>>({});

  // Power & IP5306 & 1-PPS state
  const [rail3v3, setRail3v3] = useState(true);
  const [rail5v, setRail5v] = useState(true);
  const [batteryPercent, setBatteryPercent] = useState<number | null>(null);
  const [batteryVoltage, setBatteryVoltage] = useState<number | null>(null);
  const [isCharging, setIsCharging] = useState(false);
  const [ppsEnabled, setPpsEnabled] = useState(true);
  const [ppsActive, setPpsActive] = useState(false);
  const [ppsInfo, setPpsInfo] = useState<Record<string, any> | null>(null);
  const [ip5306Boost, setIp5306Boost] = useState(true);
  const [ip5306LightLoad, setIp5306LightLoad] = useState(false);
  const [ip5306KeyMode, setIp5306KeyMode] = useState<'double_click' | 'long_press'>('double_click');

  // Actuators state
  const [actuators, setActuators] = useState<ActuatorChannel[]>([
    { id: 1, name: 'Actuator 1 (Relay 1)', state: false, mode: 'manual' },
    { id: 2, name: 'Actuator 2 (Relay 2)', state: false, mode: 'manual' },
    { id: 3, name: 'Actuator 3 (Relay 3)', state: false, mode: 'manual' },
  ]);

  const activeNodeFreqHz = useMemo(() => {
    const f = Number(remoteFreq?.freq_hz);
    if (Number.isFinite(f) && f >= 0) return f;
    if (node?.highRate?.rateHz) return Number(node.highRate.rateHz);
    return 1;
  }, [remoteFreq, node?.highRate?.rateHz]);

  const catalogByType = useMemo(() => {
    const map = new Map<number, { display_name?: string; read_freq_hz?: number }>();
    (sensorCatalog || []).forEach((s) => {
      if (s && Number.isInteger(Number(s.sensor_type))) {
        map.set(Number(s.sensor_type), s);
      }
    });
    return map;
  }, [sensorCatalog]);

  const groupedSensors = useMemo(() => {
    if (!node?.sensorEntries?.length) return [];
    const map = new Map<
      number,
      {
        port: number;
        sensorType?: number;
        sensorName: string;
        rateHz?: number;
        entries: typeof node.sensorEntries;
      }
    >();
    node.sensorEntries.forEach((entry) => {
      const p = entry.port || 1;
      const existing = map.get(p);
      if (existing) {
        existing.entries.push(entry);
        if (entry.rateHz && !existing.rateHz) existing.rateHz = entry.rateHz;
      } else {
        map.set(p, {
          port: p,
          sensorType: entry.sensorType,
          sensorName: (entry.sensorName || 'Sensor').replace(/^SENSOR_/, ''),
          rateHz: entry.rateHz,
          entries: [entry],
        });
      }
    });
    return Array.from(map.values()).sort((a, b) => a.port - b.port);
  }, [node?.sensorEntries]);

  // Append sparkline history for every live sensor field (20-point window matching Web)
  useEffect(() => {
    if (!node?.sensorEntries?.length) return;
    setSensorHistories((prev) => {
      const next = { ...prev };
      let changed = false;
      node.sensorEntries.forEach((entry) => {
        const key = `${targetMac}:${entry.port}:${entry.key}`;
        const val = Number(entry.value);
        if (Number.isFinite(val)) {
          const cur = next[key] || [];
          if (cur.length === 0 || cur[cur.length - 1] !== val || cur.length < 2) {
            next[key] = [...cur, val].slice(-20);
            changed = true;
          }
        }
      });
      return changed ? next : prev;
    });
  }, [node?.sensorEntries, node?.lastSeen, targetMac]);

  // Sync Battery, Rails, IP5306, and 1-PPS (prefer freshest timestamp between MSBIN v5 & node_power_status)
  useEffect(() => {
    if (node) {
      if (typeof node.batteryPercent === 'number' && Number.isFinite(node.batteryPercent)) {
        setBatteryPercent(node.batteryPercent);
        setBatteryVoltage(3.0 + (node.batteryPercent / 100) * 1.2);
      }
      if (typeof node.isCharging === 'boolean') {
        setIsCharging(node.isCharging);
      }
      if (typeof node.rail3v3 === 'boolean') setRail3v3(node.rail3v3);
      if (typeof node.rail5v === 'boolean') setRail5v(node.rail5v);
    }

    const nodePpsTs = Number(node?.ppsUpdatedAtMs || 0);
    const pStateTs = Number(remotePower?.updatedAt || 0);
    const hasNodePps = typeof node?.ppsEnabled === 'boolean';
    const hasPStatePps = Boolean(remotePower?.pps && typeof remotePower.pps === 'object');

    if (hasPStatePps) {
      setPpsInfo(() => {
        if (hasNodePps && nodePpsTs > pStateTs) {
          return {
            ...remotePower.pps,
            enabled: node?.ppsEnabled,
            active: Boolean(node?.ppsActive),
            state: node?.ppsActive
              ? 2
              : node?.ppsEnabled
                ? (remotePower.pps.state ?? 1)
                : 0,
          };
        }
        return remotePower.pps;
      });
    }

    if (hasNodePps && (!hasPStatePps || nodePpsTs >= pStateTs)) {
      setPpsEnabled(Boolean(node?.ppsEnabled));
      if (typeof node?.ppsActive === 'boolean') setPpsActive(node.ppsActive);
    } else if (hasPStatePps) {
      if (typeof remotePower.pps.enabled === 'boolean') setPpsEnabled(remotePower.pps.enabled);
      if (typeof remotePower.pps.active === 'boolean') setPpsActive(remotePower.pps.active);
    }

    if (remotePower) {
      if (remotePower.battery && node?.batteryPercent === undefined) {
        if (typeof remotePower.battery.percent === 'number')
          setBatteryPercent(remotePower.battery.percent);
        if (typeof remotePower.battery.voltage_v === 'number')
          setBatteryVoltage(remotePower.battery.voltage_v);
        if (typeof remotePower.battery.is_charging === 'boolean')
          setIsCharging(remotePower.battery.is_charging);
      }
      if (remotePower.rails) {
        if (typeof remotePower.rails.rail_3v3 === 'boolean') setRail3v3(remotePower.rails.rail_3v3);
        if (typeof remotePower.rails.rail_5v === 'boolean') setRail5v(remotePower.rails.rail_5v);
      }
      if (remotePower.ip5306) {
        if (typeof remotePower.ip5306.boost_enabled === 'boolean')
          setIp5306Boost(remotePower.ip5306.boost_enabled);
        if (typeof remotePower.ip5306.light_load_shutdown === 'boolean')
          setIp5306LightLoad(remotePower.ip5306.light_load_shutdown);
        if (
          remotePower.ip5306.key_off_mode === 'double_click' ||
          remotePower.ip5306.key_off_mode === 'long_press'
        ) {
          setIp5306KeyMode(remotePower.ip5306.key_off_mode);
        }
      }
    }
  }, [node, remotePower]);

  // Sync Node & Per-Port frequency drafts from live node_freq_status
  useEffect(() => {
    if (!remoteFreq) return;
    if (Number.isFinite(Number(remoteFreq.freq_hz))) {
      setFreqDraft(String(Number(remoteFreq.freq_hz)));
    }
    if (Array.isArray(remoteFreq.port_freqs) && remoteFreq.port_freqs.length >= 3) {
      setPortSendDrafts((prev) => {
        const next = { ...prev };
        for (let p = 1; p <= 3; p += 1) {
          const v = Number(remoteFreq.port_freqs[p - 1]);
          if (Number.isFinite(v)) next[p] = String(v);
        }
        return next;
      });
    }
    if (Array.isArray(remoteFreq.port_read_freqs) && remoteFreq.port_read_freqs.length >= 3) {
      setPortReadDrafts((prev) => {
        const next = { ...prev };
        for (let p = 1; p <= 3; p += 1) {
          const v = Number(remoteFreq.port_read_freqs[p - 1]);
          if (Number.isFinite(v)) next[p] = String(v);
        }
        return next;
      });
    }
  }, [remoteFreq]);

  const hardwareSensorRates = useMemo(() => {
    const remotePortSend = Array.isArray(remoteFreq?.port_freqs) ? remoteFreq.port_freqs : null;
    const remotePortRead = Array.isArray(remoteFreq?.port_read_freqs)
      ? remoteFreq.port_read_freqs
      : null;
    return groupedSensors.map((g) => {
      const cat = g.sensorType != null ? catalogByType.get(Number(g.sensorType)) : undefined;
      const datasheetHz =
        cat?.read_freq_hz != null && Number.isFinite(Number(cat.read_freq_hz))
          ? Number(cat.read_freq_hz)
          : 1.0;
      const activeReadHz =
        remotePortRead && Number.isFinite(Number(remotePortRead[g.port - 1]))
          ? Number(remotePortRead[g.port - 1])
          : datasheetHz;
      const activeSendHz =
        remotePortSend && Number.isFinite(Number(remotePortSend[g.port - 1]))
          ? Number(remotePortSend[g.port - 1])
          : g.rateHz && g.rateHz > 0
            ? g.rateHz
            : activeNodeFreqHz;
      return {
        port: g.port,
        sensorName: g.sensorName,
        hwHz: datasheetHz,
        activeReadHz,
        activeSendHz,
      };
    });
  }, [groupedSensors, catalogByType, remoteFreq, activeNodeFreqHz]);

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

  // Sync Actuators from remote status or MSBIN v5 ioMask
  useEffect(() => {
    if (remoteActuator && Array.isArray(remoteActuator.actuators)) {
      setActuators((prev) =>
        prev.map((ch) => {
          const remote = remoteActuator.actuators.find((r: any) => r?.channel === ch.id);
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
    } else if (typeof node?.ioMask === 'number') {
      const mask = node.ioMask;
      setActuators((prev) =>
        prev.map((ch) => ({
          ...ch,
          state: Boolean((mask >> (ch.id - 1)) & 0x01),
        }))
      );
    }
  }, [remoteActuator, node?.ioMask]);

  // Query live node freq, SD status & PPS status on open
  useEffect(() => {
    if (!targetMac || wsStatus !== 'Connected') return;
    sendWsMessage({
      type: 'set_mode',
      target: targetMac,
      gw_id: node?.gwId || undefined,
      action: 'get',
      timestamp: Math.floor(Date.now() / 1000),
    });
    sendWsMessage({
      type: 'sd_cmd',
      scope: 'node',
      target: targetMac,
      req_id: `sd_init_${Date.now().toString(36)}`,
      action: 'status',
    });
  }, [targetMac, wsStatus]);

  useEffect(() => {
    if (activeTab === 'sampling' && targetMac && wsStatus === 'Connected') {
      sendWsMessage({
        type: 'node_power_cmd',
        targetMac,
        targetIp: targetMac,
        command: 'get_pps_status',
        data: {},
        timestamp: Math.floor(Date.now() / 1000),
      });
    }
  }, [activeTab, targetMac, wsStatus]);

  const recordAction = (text: string) => {
    const t = new Date().toLocaleTimeString([], { hour12: false });
    setLastActionText(`[${t}] ${text}`);
  };

  const dispatchToast = (
    ok: boolean,
    title: string,
    msg: string,
    tone: 'success' | 'info' = 'success'
  ) => {
    if (ok) recordAction(`${title}: ${msg}`);
    useToastStore
      .getState()
      .showToast(
        ok ? title : tr('Send Failed', 'Gửi thất bại'),
        ok ? msg : tr('WebSocket is not connected.', 'Chưa kết nối WebSocket.'),
        ok ? tone : 'error'
      );
  };

  const handleQueryNodeFreq = () => {
    const ok = sendWsMessage({
      type: 'set_mode',
      target: targetMac,
      action: 'get',
      timestamp: Math.floor(Date.now() / 1000),
    });
    dispatchToast(ok, tr('Sync Requested', 'Đã đồng bộ'), `${targetMac} · set_mode get`, 'info');
  };

  const handleApplyNodeFreq = (hzOverride?: number) => {
    const hz = Math.round(hzOverride ?? Number(freqDraft));
    if (!Number.isFinite(hz) || hz < 0 || hz > 10000) {
      useToastStore
        .getState()
        .showToast(tr('Invalid Rate', 'Tần số không hợp lệ'), '0 – 10000 Hz', 'error');
      return;
    }
    setFreqDraft(String(hz));
    const ok = sendWsMessage({
      type: 'set_mode',
      target: targetMac,
      freq_hz: hz,
      stress_test: false,
      timestamp: Math.floor(Date.now() / 1000),
    });
    dispatchToast(
      ok,
      tr('Telemetry Rate Updated', 'Đã cập nhật tần số gửi'),
      hz === 0 ? `${targetMac} → PAUSED (0 Hz)` : `${targetMac} → ${hz} Hz`
    );
  };

  const handleApplyPortFreq = (portNum: number, rawRead?: number | string, rawSend?: number | string) => {
    const readHz = Number(rawRead ?? portReadDrafts[portNum] ?? '1');
    const sendHz = Math.round(Number(rawSend ?? portSendDrafts[portNum] ?? freqDraft ?? '1'));
    if (!Number.isFinite(readHz) || readHz < 0 || readHz > 1000) {
      useToastStore
        .getState()
        .showToast(tr('Invalid Read Rate', 'Tần số đọc sai'), '0 – 1000 Hz', 'error');
      return;
    }
    if (!Number.isFinite(sendHz) || sendHz < 0 || sendHz > 10000) {
      useToastStore
        .getState()
        .showToast(tr('Invalid Send Rate', 'Tần số gửi sai'), '0 – 10000 Hz', 'error');
      return;
    }
    const cleanRead = Number(readHz.toFixed(2));
    setPortReadDrafts((prev) => ({ ...prev, [portNum]: String(cleanRead) }));
    setPortSendDrafts((prev) => ({ ...prev, [portNum]: String(sendHz) }));
    const ok = sendWsMessage({
      type: 'set_mode',
      target: targetMac,
      port: portNum,
      read_freq_hz: cleanRead,
      freq_hz: sendHz,
      stress_test: false,
      timestamp: Math.floor(Date.now() / 1000),
    });
    dispatchToast(
      ok,
      `Port ${portNum} ${tr('Updated', 'Đã cập nhật')}`,
      `${tr('Read', 'Đọc')} ${cleanRead} Hz · ${tr('Send', 'Gửi')} ${sendHz} Hz`
    );
  };

  const handleTogglePps = (nextVal: boolean) => {
    setPpsEnabled(nextVal);
    if (!nextVal) {
      setPpsActive(false);
      setPpsInfo((prev) => (prev ? { ...prev, enabled: false, active: false, state: 0 } : prev));
    } else {
      setPpsActive(false);
      setPpsInfo((prev) =>
        prev
          ? { ...prev, enabled: true, active: false, state: 1 }
          : { enabled: true, active: false, state: 1 }
      );
    }
    const ok = sendWsMessage({
      type: 'node_power_cmd',
      targetMac,
      targetIp: targetMac,
      command: 'set_pps_mode',
      data: { pps_enable: nextVal ? 1 : 0 },
      timestamp: Math.floor(Date.now() / 1000),
    });
    dispatchToast(
      ok,
      tr('1-PPS Updated', 'Đã cập nhật 1-PPS'),
      `DS3231 1-PPS ${nextVal ? 'ENABLED (GPIO 26)' : 'DISABLED'}`,
      'info'
    );
  };

  const handleQueryPpsStatus = () => {
    const ok = sendWsMessage({
      type: 'node_power_cmd',
      targetMac,
      targetIp: targetMac,
      command: 'get_pps_status',
      data: {},
      timestamp: Math.floor(Date.now() / 1000),
    });
    dispatchToast(ok, tr('Query Sent', 'Đã kiểm tra 1-PPS'), `${targetMac} · get_pps_status`, 'info');
  };

  const sendPowerRails = (next3v3: boolean, next5v: boolean) => {
    setRail3v3(next3v3);
    setRail5v(next5v);
    const ok = sendWsMessage({
      type: 'node_power_cmd',
      targetMac,
      targetIp: targetMac,
      command: 'set_power_rails',
      data: { rail_5v: next5v ? 1 : 0, rail_3v3: next3v3 ? 1 : 0 },
      timestamp: Math.floor(Date.now() / 1000),
    });
    dispatchToast(
      ok,
      tr('Power Rails Updated', 'Đã gửi lệnh đường nguồn'),
      `5V=${next5v ? 'ON' : 'OFF'} · 3.3V=${next3v3 ? 'ON' : 'OFF'}`
    );
  };

  const handleToggleRail = (rail: '3v3' | '5v', nextVal: boolean) => {
    const apply = () => {
      if (rail === '3v3') sendPowerRails(nextVal, rail5v);
      else sendPowerRails(rail3v3, nextVal);
    };
    if (!nextVal) {
      Alert.alert(
        tr(`Turn OFF ${rail.toUpperCase()} Rail?`, `Tắt đường nguồn ${rail.toUpperCase()}?`),
        tr(
          `Sensors on the ${rail.toUpperCase()} rail of ${targetMac} will stop reporting immediately.`,
          `Cảm biến dùng nguồn ${rail.toUpperCase()} trên ${targetMac} sẽ ngừng gửi dữ liệu ngay lập tức.`
        ),
        [
          { text: tr('Cancel', 'Hủy'), style: 'cancel' },
          { text: tr('Turn OFF', 'Tắt nguồn'), style: 'destructive', onPress: apply },
        ]
      );
    } else {
      apply();
    }
  };

  const handleSaveIp5306 = () => {
    const ok = sendWsMessage({
      type: 'node_power_cmd',
      targetMac,
      targetIp: targetMac,
      command: 'set_ip5306',
      data: {
        boost_enable: ip5306Boost ? 1 : 0,
        light_load_off: ip5306LightLoad ? 1 : 0,
        key_off_mode: ip5306KeyMode,
      },
      timestamp: Math.floor(Date.now() / 1000),
    });
    dispatchToast(
      ok,
      tr('IP5306 Config Sent', 'Đã gửi cấu hình IP5306'),
      `Boost=${ip5306Boost ? 'ON' : 'OFF'} · LightLoad=${ip5306LightLoad ? 'ON' : 'OFF'} · Key=${ip5306KeyMode}`
    );
  };

  const handleUnbindNode = () => {
    Alert.alert(
      tr('Unbind Node from Gateway?', 'Gỡ khóa Node khỏi Gateway?'),
      tr(
        `Erase Mesh binding on ${targetMac} and reboot into UNBOUND scan mode?`,
        `Xóa thông tin ghép đôi trên ${targetMac} và khởi động lại sang chế độ chờ ghép đôi (UNBOUND)?`
      ),
      [
        { text: tr('Cancel', 'Hủy'), style: 'cancel' },
        {
          text: tr('Unbind', 'Gỡ khóa'),
          style: 'destructive',
          onPress: () => {
            const ok = sendWsMessage({
              type: 'node_power_cmd',
              command: 'mesh_pair_unbind',
              targetMac,
              timestamp: Math.floor(Date.now() / 1000),
            });
            dispatchToast(ok, tr('Unbind Sent', 'Đã gửi lệnh gỡ khóa'), targetMac, 'info');
          },
        },
      ]
    );
  };

  const handleToggleActuator = (chId: number, nextState: boolean) => {
    const chObj = actuators.find((c) => c.id === chId);
    setActuators((prev) => prev.map((c) => (c.id === chId ? { ...c, state: nextState } : c)));
    const ok = sendWsMessage({
      type: 'node_actuator_cmd',
      targetMac,
      targetIp: targetMac,
      channel: chId,
      action: 'SET_STATE',
      state: nextState ? 1 : 0,
      mode: chObj?.mode || 'manual',
      timestamp: Math.floor(Date.now() / 1000),
    });
    dispatchToast(ok, `${chObj?.name || `Actuator ${chId}`} → ${nextState ? 'ON' : 'OFF'}`, targetMac, 'info');
  };

  const handlePulseActuator = (chId: number, seconds: number) => {
    const chObj = actuators.find((c) => c.id === chId);
    setActuators((prev) => prev.map((c) => (c.id === chId ? { ...c, state: true } : c)));
    const ok = sendWsMessage({
      type: 'node_actuator_cmd',
      targetMac,
      targetIp: targetMac,
      channel: chId,
      action: 'PULSE',
      state: 1,
      mode: 'pulse',
      pulse_duration_s: seconds,
      timestamp: Math.floor(Date.now() / 1000),
    });
    dispatchToast(ok, `${chObj?.name || `Actuator ${chId}`} PULSE (${seconds}s)`, targetMac, 'info');
    setTimeout(() => {
      setActuators((prev) => prev.map((c) => (c.id === chId ? { ...c, state: false } : c)));
    }, seconds * 1000);
  };

  const handleEmergencyAllOff = () => {
    Alert.alert(
      tr('Emergency All OFF?', 'Tắt khẩn cấp tất cả kênh?'),
      tr(
        `Immediately turn OFF all 3 actuator channels on ${targetMac}?`,
        `Ngắt khẩn cấp toàn bộ 3 kênh Relay/Actuator trên ${targetMac}?`
      ),
      [
        { text: tr('Cancel', 'Hủy'), style: 'cancel' },
        {
          text: tr('ALL OFF', 'TẮT HẾT'),
          style: 'destructive',
          onPress: () => {
            setActuators((prev) => prev.map((c) => ({ ...c, state: false })));
            const ok = sendWsMessage({
              type: 'node_actuator_cmd',
              targetMac,
              targetIp: targetMac,
              action: 'EMERGENCY_ALL_OFF',
              timestamp: Math.floor(Date.now() / 1000),
            });
            dispatchToast(ok, tr('Emergency Stop Sent', 'Đã ngắt toàn bộ Actuator'), targetMac, 'info');
          },
        },
      ]
    );
  };

  // Full 18-row Node Specification matching Web Dashboard verbatim
  const specRows: SpecRow[] = useMemo(() => {
    if (!node) return [];
    const sdPct = nodeSdInfo?.used_pct != null ? Number(nodeSdInfo.used_pct) : null;
    const sdAtCap80 =
      (sdPct != null && sdPct >= 80) ||
      nodeSdInfo?.state === 'low' ||
      nodeSdInfo?.state === 'full';
    const sdText = nodeSdInfo
      ? nodeSdInfo.mounted
        ? `${sdPct ?? 0}% (${(
            Math.max(0, (Number(nodeSdInfo.total_kb) || 0) - (Number(nodeSdInfo.free_kb) || 0)) /
            1024
          ).toFixed(1)} / ${((Number(nodeSdInfo.total_kb) || 0) / 1024).toFixed(1)} MB)`
        : nodeSdInfo.state === 'ejected'
          ? tr('Ejected', 'Đã tháo an toàn')
          : tr('No Card', 'Không có thẻ')
      : '—';

    const levelBadge: { text: string; tone: SpecBadgeTone } =
      node.meshLevel === 255
        ? { text: 'Wi-Fi Standalone', tone: 'success' }
        : node.meshLevel === 0 || node.meshLevel === 1
          ? { text: 'ROOT (L1)', tone: 'info' }
          : { text: `Level ${node.meshLevel}`, tone: 'neutral' };

    const cpuValid = node.cpuLoadPct != null && Number.isFinite(Number(node.cpuLoadPct));
    const ramValid = node.ramUsedPct != null && Number.isFinite(Number(node.ramUsedPct));
    const heapValid = node.freeHeapKb != null && Number.isFinite(Number(node.freeHeapKb));
    const rssiValid = node.parentRssi != null && node.parentRssi !== 0;

    return [
      { label: tr('Name', 'Tên Node'), value: node.name || 'Mesh Node' },
      { label: 'Node IP / MAC', value: node.ip || '—', mono: true },
      {
        label: tr('Status', 'Trạng thái'),
        badge:
          node.status === 'Online'
            ? { text: 'Online', tone: 'success' }
            : { text: 'Offline', tone: 'error' },
      },
      { label: 'Mesh Level', badge: levelBadge },
      { label: 'Gateway', value: node.gwId || 'gw-default', mono: true },
      { label: 'Firmware', value: node.firmwareVersion || '0.0.0', mono: true },
      {
        label: 'Schema Version',
        value: node.schemaVersion ? `v${node.schemaVersion}` : '—',
        mono: true,
      },
      { label: 'Packet Loss', value: formatPacketLoss(node.packetLoss), mono: true },
      {
        label: tr('Reconnects', 'Số lần kết nối lại'),
        value: String(node.reconnectCount ?? 0),
        mono: true,
      },
      {
        label: tr('Sensor Ports', 'Số cổng cảm biến'),
        value: String(node.portCount ?? groupedSensors.length ?? 0),
        mono: true,
      },
      {
        label: tr('CPU Load', 'Tải CPU'),
        meter: cpuValid
          ? {
              pct: Math.max(0, Math.min(100, Number(node.cpuLoadPct))),
              text: `${Math.round(Number(node.cpuLoadPct))}%`,
            }
          : null,
        value: '—',
        mono: true,
      },
      {
        label: tr('RAM Usage', 'Bộ nhớ RAM'),
        meter: ramValid
          ? {
              pct: Math.max(0, Math.min(100, Number(node.ramUsedPct))),
              text: heapValid
                ? `${Math.round(Number(node.ramUsedPct))}% (${Math.round(Number(node.freeHeapKb))} KB ${tr('free', 'trống')})`
                : `${Math.round(Number(node.ramUsedPct))}%`,
            }
          : null,
        value: heapValid
          ? `${Math.round(Number(node.freeHeapKb))} KB ${tr('free', 'trống')}`
          : '—',
        mono: true,
      },
      {
        label: tr('Uptime / RSSI', 'Uptime / Tín hiệu'),
        value:
          node.uptimeS != null || rssiValid
            ? `${formatUptime(node.uptimeS)}${rssiValid ? ` · ${node.parentRssi} dBm` : ''}`
            : '—',
        mono: true,
      },
      {
        label: tr('SD Storage', 'Bộ nhớ thẻ SD'),
        value: sdText,
        mono: true,
        danger: sdAtCap80,
      },
      {
        label: tr('Runtime Errors', 'Lỗi Runtime'),
        badge:
          node.runtimeErrors.length > 0
            ? {
                text: `${node.runtimeErrors.length} ${tr('code(s)', 'mã lỗi')}`,
                tone: 'warning',
              }
            : { text: tr('None', 'Không có'), tone: 'success' },
      },
      { label: 'Node RTC', value: node.rtcIso || '—', mono: true },
      { label: tr('Latency', 'Độ trễ'), value: formatLatency(node.latencyMs), mono: true },
      {
        label: tr('Last Seen', 'Gần nhất'),
        value: node.lastSeen ? new Date(node.lastSeen).toLocaleString() : '—',
        mono: true,
      },
    ];
  }, [node, nodeSdInfo, groupedSensors.length, tr]);

  const runtimeErrorDetails = useMemo(
    () => (node?.runtimeErrors || []).map((code) => resolveMrrErrorCode(code)),
    [node?.runtimeErrors]
  );

  const isOnline = node?.status === 'Online';
  const showUnbindBtn =
    node != null && node.meshLevel !== 0 && node.meshLevel !== 1 && node.meshLevel !== 255;

  const ppsStatusBadge: { text: string; tone: SpecBadgeTone } = !ppsEnabled
    ? { text: tr('OFF · ESP32 XO', 'TẮT · Thạch anh ESP32'), tone: 'neutral' }
    : ppsActive
      ? { text: tr('LOCKED · 1-PPS Active', 'ĐÃ KHÓA · 1-PPS Hoạt động'), tone: 'success' }
      : ppsInfo?.state === 3
        ? { text: tr('No 1-PPS Signal', 'Không có tín hiệu 1-PPS'), tone: 'warning' }
        : { text: tr('Detecting (10s)...', 'Đang dò 1-PPS (10s)...'), tone: 'info' };

  const ppsBadgeStyle = badgeStyleForTone(ppsStatusBadge.tone);

  const batPctDisplay = batteryPercent ?? 0;
  const batVoltDisplay = batteryVoltage ?? (batteryPercent != null ? 3.0 + (batteryPercent / 100) * 1.2 : null);

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      {/* Top Bar */}
      <View style={styles.topBar}>
        <TouchableOpacity style={styles.backBtn} onPress={() => router.back()} activeOpacity={0.7}>
          <ChevronLeft size={18} color={COLORS.textMain} />
        </TouchableOpacity>
        <View style={styles.topTitleWrap}>
          <Text style={styles.topTitle} numberOfLines={1}>
            {node?.name || targetMac || tr('Node Detail', 'Chi tiết Node')}
          </Text>
          <Text style={[styles.topSub, MONO_TEXT]} numberOfLines={1}>
            {targetMac || '—'}
          </Text>
        </View>
        <View
          style={[
            styles.statusBadge,
            {
              backgroundColor: isOnline ? COLORS.successDark : COLORS.errorDark,
              borderColor: isOnline ? COLORS.successBorder : COLORS.errorBorder,
            },
          ]}
        >
          <View style={[styles.dot, { backgroundColor: isOnline ? COLORS.success : COLORS.error }]} />
          <Text style={[styles.statusText, { color: isOnline ? COLORS.success : COLORS.error }]}>
            {isOnline ? 'Online' : 'Offline'}
          </Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {lastActionText && (
          <View style={styles.actionBanner}>
            <Text style={[styles.actionBannerText, MONO_TEXT]} numberOfLines={2}>
              {lastActionText}
            </Text>
          </View>
        )}

        {!node ? (
          <View style={styles.emptyPanel}>
            <Cpu size={24} color={COLORS.textMuted} />
            <Text style={styles.emptyTitle}>
              {tr('Node Not Found in Live Snapshot', 'Không tìm thấy Node trong dữ liệu hiện tại')}
            </Text>
            <Text style={styles.emptySub}>
              {tr(
                `No telemetry received for ${targetMac || 'this node'} in the active session.`,
                `Chưa nhận được bản tin nào từ ${targetMac || 'Node này'} trong phiên đang hoạt động.`
              )}
            </Text>
          </View>
        ) : (
          <>
            {/* Full 18-Field Node Specification Panel (Collapsible, Expanded by Default) */}
            <View style={styles.panel}>
              <TouchableOpacity
                style={styles.specHeader}
                activeOpacity={0.75}
                onPress={() => setSpecsExpanded((v) => !v)}
              >
                <View style={styles.titleRow}>
                  <Cpu size={15} color={COLORS.primary} />
                  <Text style={styles.panelTitle}>
                    {tr('Node Specification', 'Thông số Node')}
                  </Text>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Text style={[styles.monoSub, MONO_TEXT]}>
                    {node.meshLevel === 255
                      ? 'Wi-Fi'
                      : `L${node.meshLevel}`}
                    {' · '}
                    v{(node.firmwareVersion || '0.0.0').replace(/^v/i, '')}
                  </Text>
                  {specsExpanded ? (
                    <ChevronUp size={16} color={COLORS.secondary} />
                  ) : (
                    <ChevronDown size={16} color={COLORS.secondary} />
                  )}
                </View>
              </TouchableOpacity>

              {specsExpanded && (
                <View style={styles.specList}>
                  {specRows.map((row, idx) => (
                    <View
                      key={row.label}
                      style={[
                        styles.specRow,
                        idx < specRows.length - 1 && styles.specRowBorder,
                      ]}
                    >
                      <Text style={styles.specLabel}>{row.label}</Text>
                      {row.badge ? (
                        <View
                          style={[
                            styles.specBadge,
                            {
                              backgroundColor: badgeStyleForTone(row.badge.tone).bg,
                              borderColor: badgeStyleForTone(row.badge.tone).border,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.specBadgeText,
                              { color: badgeStyleForTone(row.badge.tone).text },
                            ]}
                          >
                            {row.badge.text}
                          </Text>
                        </View>
                      ) : row.meter ? (
                        <View style={styles.meterWrap}>
                          <Text
                            style={[
                              styles.specValue,
                              MONO_TEXT,
                              { color: perfColor(row.meter.pct), fontWeight: '700' },
                            ]}
                          >
                            {row.meter.text}
                          </Text>
                          <View style={styles.meterTrack}>
                            <View
                              style={[
                                styles.meterFill,
                                {
                                  width: `${row.meter.pct}%`,
                                  backgroundColor: perfColor(row.meter.pct),
                                },
                              ]}
                            />
                          </View>
                        </View>
                      ) : (
                        <Text
                          style={[
                            styles.specValue,
                            row.mono && MONO_TEXT,
                            row.danger && { color: COLORS.error, fontWeight: '700' },
                          ]}
                          numberOfLines={2}
                        >
                          {row.value || '—'}
                        </Text>
                      )}
                    </View>
                  ))}

                  {showUnbindBtn && (
                    <TouchableOpacity
                      style={[styles.dangerFullBtn, { marginTop: 12 }]}
                      activeOpacity={0.75}
                      onPress={handleUnbindNode}
                    >
                      <Unlink size={14} color={COLORS.error} />
                      <Text style={styles.dangerFullBtnText}>
                        {tr('Unbind from Gateway', 'Gỡ khóa khỏi Gateway (Unbind)')}
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
              )}
            </View>

            {/* 5-Tab Bar matching Web Node Detail */}
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <View style={styles.tabRow}>
                {(
                  [
                    { id: 'sensors', label: tr('Sensors & Health', 'Cảm biến & Tình trạng') },
                    { id: 'sampling', label: tr('Sampling & 1-PPS', 'Tần số gửi & 1-PPS') },
                    { id: 'power', label: tr('Power (IP5306)', 'Nguồn (IP5306)') },
                    { id: 'actuators', label: tr('Actuators (3 Ch)', 'Actuator (3 kênh)') },
                    { id: 'sd', label: tr('SD Card', 'Thẻ nhớ SD') },
                  ] as Array<{ id: DetailTab; label: string }>
                ).map((t) => {
                  const active = activeTab === t.id;
                  return (
                    <TouchableOpacity
                      key={t.id}
                      style={[styles.tabPill, active && styles.tabPillActive]}
                      onPress={() => setActiveTab(t.id)}
                      activeOpacity={0.75}
                    >
                      <Text style={[styles.tabText, active && styles.tabTextActive]}>{t.label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </ScrollView>

            {/* TAB 1: SENSORS & HEALTH */}
            {activeTab === 'sensors' && (
              <View style={{ gap: 10 }}>
                {/* Runtime Error Diagnostics (with full ErrorCodes.h decoding like Web) */}
                <View style={styles.panel}>
                  <View style={styles.panelHeader}>
                    <View style={styles.titleRow}>
                      {runtimeErrorDetails.length === 0 ? (
                        <CheckCircle2 size={14} color={COLORS.success} />
                      ) : (
                        <AlertTriangle size={14} color={COLORS.warning} />
                      )}
                      <Text style={styles.panelTitle}>
                        {tr('Runtime Error Diagnostics', 'Chẩn đoán lỗi Runtime')}
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.specBadge,
                        {
                          backgroundColor:
                            runtimeErrorDetails.length > 0 ? COLORS.warningDark : COLORS.successDark,
                          borderColor:
                            runtimeErrorDetails.length > 0
                              ? COLORS.warningBorder
                              : COLORS.successBorder,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.specBadgeText,
                          {
                            color:
                              runtimeErrorDetails.length > 0 ? COLORS.warning : COLORS.success,
                          },
                        ]}
                      >
                        {runtimeErrorDetails.length > 0
                          ? `${runtimeErrorDetails.length} ${tr('active', 'đang có')}`
                          : tr('Nominal', 'Bình thường')}
                      </Text>
                    </View>
                  </View>

                  {runtimeErrorDetails.length === 0 ? (
                    <Text style={styles.descText}>
                      {tr(
                        'No runtime error codes reported by this node.',
                        'Node không báo mã lỗi runtime nào.'
                      )}
                    </Text>
                  ) : (
                    <View style={{ gap: 8 }}>
                      {runtimeErrorDetails.map((item, idx) => (
                        <View key={`${item.rawCode}-${idx}`} style={styles.faultCard}>
                          <Text style={[styles.faultTitle, MONO_TEXT]}>
                            {item.normalized || item.rawCode} — {item.summary}
                          </Text>
                          {item.matches.length === 0 ? (
                            <Text style={styles.faultDesc}>
                              No definition matched in ErrorCodes.h registry.
                            </Text>
                          ) : (
                            item.matches.slice(0, 3).map((m) => (
                              <Text
                                key={`${m.symbol}-${m.codeHex}`}
                                style={[styles.faultDesc, MONO_TEXT]}
                              >
                                {m.codeHex} · [{m.moduleLabel}] {m.symbol} — {m.description}
                              </Text>
                            ))
                          )}
                        </View>
                      ))}
                    </View>
                  )}
                </View>

                {/* Live Sensor Readings + Sparklines */}
                <View style={styles.panel}>
                  <View style={styles.panelHeader}>
                    <View style={styles.titleRow}>
                      <Activity size={14} color={COLORS.secondary} />
                      <Text style={styles.panelTitle}>
                        {tr('Live Sensor Readings', 'Giá trị cảm biến trực tiếp')}
                      </Text>
                    </View>
                    <TouchableOpacity
                      style={styles.miniBtn}
                      onPress={() => setActiveTab('sampling')}
                    >
                      <Text style={[styles.miniBtnText, MONO_TEXT]}>
                        {tr('Send', 'Gửi')}: {activeNodeFreqHz} Hz
                      </Text>
                    </TouchableOpacity>
                  </View>

                  {groupedSensors.length === 0 ? (
                    <View style={styles.wellBox}>
                      <Text style={styles.emptySub}>
                        {tr(
                          'No sensor channels reported by this node yet.',
                          'Chưa nhận được chỉ số cảm biến nào từ Node này.'
                        )}
                      </Text>
                    </View>
                  ) : (
                    <View style={{ gap: 10 }}>
                      {groupedSensors.map((group) => (
                        <View key={group.port} style={styles.sensorGroupBox}>
                          <View style={styles.sensorGroupHeader}>
                            <Text style={styles.sensorGroupTitle}>
                              Port {group.port} · {group.sensorName}
                            </Text>
                            <Text style={[styles.monoSub, MONO_TEXT]}>
                              {group.rateHz ? `${group.rateHz} Hz · ` : ''}
                              {group.entries.length} {tr('fields', 'trường')}
                            </Text>
                          </View>

                          <View style={styles.readingGrid}>
                            {group.entries.map((entry) => {
                              const histKey = `${targetMac}:${entry.port}:${entry.key}`;
                              const hist = sensorHistories[histKey] || [];
                              return (
                                <View
                                  key={`${entry.port}-${entry.key}`}
                                  style={styles.readingCell}
                                >
                                  <View style={styles.readingTopRow}>
                                    <Text style={styles.readingLabel} numberOfLines={1}>
                                      {entry.label || entry.key}
                                    </Text>
                                    {!!entry.unit && (
                                      <Text style={[styles.readingUnit, MONO_TEXT]}>
                                        {entry.unit}
                                      </Text>
                                    )}
                                  </View>
                                  <Text style={[styles.readingVal, MONO_TEXT]}>
                                    {typeof entry.value === 'number' && Number.isFinite(entry.value)
                                      ? entry.value.toFixed(3)
                                      : '—'}
                                  </Text>
                                  {hist.length >= 2 && (
                                    <View style={styles.sparklineWrap}>
                                      <MiniLineChart values={hist} color={COLORS.primary} />
                                    </View>
                                  )}
                                </View>
                              );
                            })}
                          </View>
                        </View>
                      ))}
                    </View>
                  )}
                </View>

                {/* High-Rate Stream Summary (if active) */}
                {node.highRate && node.highRate.rateHz > 0 && (
                  <View style={styles.panel}>
                    <View style={styles.panelHeader}>
                      <View style={styles.titleRow}>
                        <Zap size={14} color={COLORS.primary} />
                        <Text style={styles.panelTitle}>
                          {tr('High-Rate Telemetry Stream', 'Luồng tốc độ cao (Batch)')}
                        </Text>
                      </View>
                      <Text style={[styles.monoSub, MONO_TEXT]}>
                        {node.highRate.rateHz} Hz · {node.highRate.encoding || 'msbin_v4'}
                      </Text>
                    </View>
                    <View style={styles.tripleGrid}>
                      <View style={styles.tripleCell}>
                        <Text style={styles.smallCap}>MIN</Text>
                        <Text style={[styles.tripleVal, MONO_TEXT]}>
                          {node.highRate.min != null ? node.highRate.min.toFixed(2) : '—'}
                        </Text>
                      </View>
                      <View style={styles.tripleCell}>
                        <Text style={styles.smallCap}>AVG</Text>
                        <Text style={[styles.tripleVal, MONO_TEXT]}>
                          {node.highRate.avg != null ? node.highRate.avg.toFixed(2) : '—'}
                        </Text>
                      </View>
                      <View style={styles.tripleCell}>
                        <Text style={styles.smallCap}>MAX</Text>
                        <Text style={[styles.tripleVal, MONO_TEXT]}>
                          {node.highRate.max != null ? node.highRate.max.toFixed(2) : '—'}
                        </Text>
                      </View>
                    </View>
                  </View>
                )}

                {/* Open History */}
                <TouchableOpacity
                  style={styles.secondaryFullBtn}
                  activeOpacity={0.75}
                  onPress={() => {
                    setSelectedMac(targetMac);
                    router.push('/(tabs)/history' as any);
                  }}
                >
                  <LineChart size={15} color={COLORS.primary} />
                  <Text style={styles.secondaryFullBtnText}>
                    {tr('Open History & Charts for this Node', 'Mở Lịch sử & Biểu đồ cho Node này')}
                  </Text>
                </TouchableOpacity>
              </View>
            )}

            {/* TAB 2: SAMPLING CONFIG & 1-PPS */}
            {activeTab === 'sampling' && (
              <View style={{ gap: 10 }}>
                <View style={styles.panel}>
                  <View style={styles.panelHeader}>
                    <View style={styles.titleRow}>
                      <Clock size={14} color={COLORS.secondary} />
                      <Text style={styles.panelTitle}>
                        {tr('Node Telemetry Send Frequency', 'Tần số gửi dữ liệu của Node')}
                      </Text>
                    </View>
                    <TouchableOpacity style={styles.miniBtn} onPress={handleQueryNodeFreq}>
                      <RefreshCw size={12} color={COLORS.secondary} />
                      <Text style={styles.miniBtnText}>{tr('Sync', 'Đồng bộ')}</Text>
                    </TouchableOpacity>
                  </View>

                  <View style={styles.freqStatusRow}>
                    <View
                      style={[
                        styles.specBadge,
                        {
                          backgroundColor: badgeStyleForTone(
                            activeNodeFreqHz === 0
                              ? 'warning'
                              : activeNodeFreqHz > 10
                                ? 'info'
                                : 'success'
                          ).bg,
                          borderColor: badgeStyleForTone(
                            activeNodeFreqHz === 0
                              ? 'warning'
                              : activeNodeFreqHz > 10
                                ? 'info'
                                : 'success'
                          ).border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.specBadgeText,
                          MONO_TEXT,
                          {
                            color: badgeStyleForTone(
                              activeNodeFreqHz === 0
                                ? 'warning'
                                : activeNodeFreqHz > 10
                                  ? 'info'
                                  : 'success'
                            ).text,
                          },
                        ]}
                      >
                        {activeNodeFreqHz === 0
                          ? tr('Stopped · 0 Hz', 'Đã dừng · 0 Hz')
                          : activeNodeFreqHz <= 10
                            ? `${activeNodeFreqHz} Hz · Direct MSBIN v4`
                            : `${activeNodeFreqHz} Hz · Batch MSBIN v4`}
                      </Text>
                    </View>
                    <Text style={[styles.monoSub, MONO_TEXT]}>
                      {activeNodeFreqHz > 0
                        ? `TX: ${activeNodeFreqHz <= 10 ? `${Math.round(1000 / activeNodeFreqHz)} ms` : 'Auto-batch'}`
                        : 'TX Paused'}
                    </Text>
                  </View>

                  <View style={styles.presetRow}>
                    {NODE_FREQ_PRESETS.map((hz) => (
                      <TouchableOpacity
                        key={hz}
                        style={[
                          styles.presetPill,
                          String(hz) === freqDraft && styles.presetPillActive,
                        ]}
                        onPress={() => handleApplyNodeFreq(hz)}
                      >
                        <Text
                          style={[
                            styles.presetText,
                            MONO_TEXT,
                            String(hz) === freqDraft && styles.presetTextActive,
                          ]}
                        >
                          {hz === 0 ? 'STOP' : `${hz} Hz`}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>

                  <Text style={styles.smallCap}>
                    {tr('CUSTOM SEND RATE (0 – 10,000 Hz)', 'TẦN SỐ GỬI TÙY CHỈNH (0 – 10,000 Hz)')}
                  </Text>
                  <View style={styles.inlineInputRow}>
                    <TextInput
                      style={[styles.input, MONO_TEXT, { flex: 1 }]}
                      keyboardType="numeric"
                      value={freqDraft}
                      onChangeText={setFreqDraft}
                      placeholder="0 - 10000"
                      placeholderTextColor={COLORS.textMuted}
                    />
                    <TouchableOpacity
                      style={styles.applyBtn}
                      onPress={() => handleApplyNodeFreq()}
                    >
                      <Text style={styles.applyBtnText}>{tr('Apply', 'Áp dụng')}</Text>
                    </TouchableOpacity>
                  </View>
                </View>

                {/* DS3231 1-PPS Clock Calibration */}
                <View style={styles.panel}>
                  <View style={styles.panelHeader}>
                    <View style={styles.titleRow}>
                      <Radio size={14} color={COLORS.secondary} />
                      <Text style={styles.panelTitle}>
                        {tr('DS3231 1-PPS Clock Calibration', 'Hiệu chuẩn đồng hồ DS3231 1-PPS')}
                      </Text>
                    </View>
                    <TouchableOpacity style={styles.miniBtn} onPress={handleQueryPpsStatus}>
                      <RefreshCw size={12} color={COLORS.secondary} />
                      <Text style={styles.miniBtnText}>{tr('Refresh', 'Làm mới')}</Text>
                    </TouchableOpacity>
                  </View>

                  <View style={styles.switchRow}>
                    <View style={{ flex: 1, gap: 5 }}>
                      <View
                        style={[
                          styles.specBadge,
                          {
                            alignSelf: 'flex-start',
                            backgroundColor: ppsBadgeStyle.bg,
                            borderColor: ppsBadgeStyle.border,
                          },
                        ]}
                      >
                        <Text style={[styles.specBadgeText, { color: ppsBadgeStyle.text }]}>
                          {ppsStatusBadge.text}
                        </Text>
                      </View>
                      <Text style={styles.switchSub}>
                        {ppsEnabled
                          ? tr(
                              'Disciplines ESP32 timestamp & 1–10 kHz sampling via DS3231 TCXO (±2 ppm). Claims GPIO 26.',
                              'Đồng bộ timestamp & tần số lấy mẫu 1–10 kHz theo DS3231 TCXO (±2 ppm). Chiếm chân GPIO 26.'
                            )
                          : tr(
                              '1-PPS disabled: raw ESP32 crystal; GPIO 26 released for DHT11/DHT22.',
                              'Đã tắt 1-PPS: dùng thạch anh ESP32 tự do; giải phóng GPIO 26 cho DHT11/DHT22.'
                            )}
                      </Text>
                    </View>
                    <Switch
                      value={ppsEnabled}
                      onValueChange={handleTogglePps}
                      trackColor={{ false: COLORS.borderStrong, true: COLORS.primaryBorder }}
                      thumbColor={ppsEnabled ? COLORS.primary : COLORS.textMuted}
                    />
                  </View>

                  {ppsInfo && (
                    <View style={[styles.wellBox, { marginTop: 10 }]}>
                      <Text style={[styles.monoSub, MONO_TEXT]}>
                        {`GPIO ${ppsInfo.gpio ?? 26} · Drift: ${
                          Number.isFinite(Number(ppsInfo.drift_ppm))
                            ? `${Number(ppsInfo.drift_ppm) >= 0 ? '+' : ''}${Number(ppsInfo.drift_ppm).toFixed(2)}`
                            : '0.00'
                        } ppm · Pulses: ${ppsInfo.pulses ?? 0}`}
                      </Text>
                    </View>
                  )}
                </View>

                {/* Per-port Read & Send Frequency (with Default Reset matching Web) */}
                <View style={styles.panel}>
                  <View style={styles.panelHeader}>
                    <View style={styles.titleRow}>
                      <Sliders size={14} color={COLORS.secondary} />
                      <Text style={styles.panelTitle}>
                        {tr('Per-Port Read & Send Rate', 'Cấu hình tần số Đọc & Gửi từng Port')}
                      </Text>
                    </View>
                  </View>

                  {hardwareSensorRates.length === 0 ? (
                    <View style={styles.wellBox}>
                      <Text style={styles.emptySub}>
                        {tr(
                          'No sensor ports currently reported by this node.',
                          'Chưa có cổng cảm biến nào được báo từ Node này.'
                        )}
                      </Text>
                    </View>
                  ) : (
                    hardwareSensorRates.map((row) => {
                      const readDraft = portReadDrafts[row.port] ?? String(row.activeReadHz);
                      const sendDraft = portSendDrafts[row.port] ?? String(row.activeSendHz);
                      return (
                        <View key={row.port} style={styles.portFreqCard}>
                          <View style={styles.portFreqHeader}>
                            <Text style={styles.portFreqTitle}>
                              Port {row.port} · {row.sensorName}
                            </Text>
                            <Text style={[styles.monoSub, MONO_TEXT]}>
                              {tr('Default', 'Mặc định')}: {row.hwHz} Hz
                            </Text>
                          </View>
                          <View style={styles.inlineInputRow}>
                            <View style={{ flex: 1 }}>
                              <Text style={styles.smallCap}>{tr('READ (Hz)', 'ĐỌC (Hz)')}</Text>
                              <TextInput
                                style={[styles.input, MONO_TEXT]}
                                keyboardType="decimal-pad"
                                value={readDraft}
                                onChangeText={(v) =>
                                  setPortReadDrafts((prev) => ({ ...prev, [row.port]: v }))
                                }
                              />
                            </View>
                            <View style={{ flex: 1 }}>
                              <Text style={styles.smallCap}>{tr('SEND (Hz)', 'GỬI (Hz)')}</Text>
                              <TextInput
                                style={[styles.input, MONO_TEXT]}
                                keyboardType="numeric"
                                value={sendDraft}
                                onChangeText={(v) =>
                                  setPortSendDrafts((prev) => ({ ...prev, [row.port]: v }))
                                }
                              />
                            </View>
                          </View>
                          <View style={styles.portFreqActions}>
                            <TouchableOpacity
                              style={styles.miniBtn}
                              onPress={() => handleApplyPortFreq(row.port, row.hwHz, sendDraft)}
                            >
                              <Text style={styles.miniBtnText}>
                                {tr('Reset Default', 'Mặc định')} ({row.hwHz} Hz)
                              </Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              style={styles.smallApplyBtn}
                              onPress={() => handleApplyPortFreq(row.port, readDraft, sendDraft)}
                            >
                              <Text style={styles.applyBtnText}>
                                {tr('Apply Port', 'Áp dụng')} {row.port}
                              </Text>
                            </TouchableOpacity>
                          </View>
                        </View>
                      );
                    })
                  )}
                </View>
              </View>
            )}

            {/* TAB 3: POWER MANAGER (IP5306 BATTERY TELEMETRY + RAILS + REGISTERS) */}
            {activeTab === 'power' && (
              <View style={{ gap: 10 }}>
                {/* IP5306 Battery & Power Telemetry Card (matches Web) */}
                <View style={styles.panel}>
                  <View style={styles.panelHeader}>
                    <View style={styles.titleRow}>
                      <Battery size={14} color={COLORS.secondary} />
                      <View>
                        <Text style={styles.panelTitle}>
                          {tr('IP5306 Battery & Power Telemetry', 'Pin & Nguồn IP5306')}
                        </Text>
                        <Text style={styles.monoSub}>I2C PMIC (0x75)</Text>
                      </View>
                    </View>
                    <View
                      style={[
                        styles.specBadge,
                        {
                          backgroundColor: isCharging ? COLORS.successDark : COLORS.primaryTint,
                          borderColor: isCharging ? COLORS.successBorder : COLORS.primaryBorder,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.specBadgeText,
                          { color: isCharging ? COLORS.success : COLORS.primary },
                        ]}
                      >
                        {isCharging ? tr('Charging', 'Đang sạc') : tr('Discharging', 'Đang xả pin')}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.tripleGrid}>
                    <View style={styles.tripleCell}>
                      <Text style={styles.smallCap}>{tr('BATTERY', 'MỨC PIN')}</Text>
                      <Text style={[styles.tripleVal, MONO_TEXT]}>
                        {batteryPercent != null ? `${batPctDisplay}%` : '—'}
                      </Text>
                      <View style={[styles.meterTrack, { width: '100%', marginTop: 6 }]}>
                        <View
                          style={[
                            styles.meterFill,
                            {
                              width: `${Math.max(0, Math.min(100, batPctDisplay))}%`,
                              backgroundColor:
                                batPctDisplay > 50
                                  ? COLORS.success
                                  : batPctDisplay > 20
                                    ? COLORS.warning
                                    : COLORS.error,
                            },
                          ]}
                        />
                      </View>
                    </View>

                    <View style={styles.tripleCell}>
                      <Text style={styles.smallCap}>{tr('VOLTAGE', 'ĐIỆN ÁP')}</Text>
                      <Text style={[styles.tripleVal, MONO_TEXT]}>
                        {batVoltDisplay != null ? `${batVoltDisplay.toFixed(2)} V` : '—'}
                      </Text>
                      <Text style={[styles.tinyMuted, MONO_TEXT]}>3.00 – 4.20V</Text>
                    </View>

                    <View style={styles.tripleCell}>
                      <Text style={styles.smallCap}>{tr('SUPPLY', 'NGUỒN')}</Text>
                      <Text style={styles.supplyText} numberOfLines={2}>
                        {isCharging
                          ? tr('USB / Solar 5V', 'Sạc USB / Solar')
                          : tr('Battery Only', 'Pin độc lập')}
                      </Text>
                    </View>
                  </View>
                </View>

                {/* Peripheral Power Rails */}
                <View style={styles.panel}>
                  <View style={styles.panelHeader}>
                    <View style={styles.titleRow}>
                      <Zap size={14} color={COLORS.secondary} />
                      <Text style={styles.panelTitle}>
                        {tr('Peripheral Power Rails', 'Đóng/ngắt đường nguồn ngoại vi')}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.switchRow}>
                    <View style={{ flex: 1 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Text style={styles.switchTitle}>+5.0V Power Rail</Text>
                        <View
                          style={[
                            styles.specBadge,
                            {
                              backgroundColor: rail5v ? COLORS.successDark : COLORS.surfaceWell,
                              borderColor: rail5v ? COLORS.successBorder : COLORS.borderStrong,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.specBadgeText,
                              { color: rail5v ? COLORS.success : COLORS.textMuted },
                            ]}
                          >
                            {rail5v ? 'ON' : 'OFF'}
                          </Text>
                        </View>
                      </View>
                      <Text style={styles.switchSub}>PMS7003, MH-Z14A, RS485</Text>
                    </View>
                    <Switch
                      value={rail5v}
                      onValueChange={(v) => handleToggleRail('5v', v)}
                      trackColor={{ false: COLORS.borderStrong, true: COLORS.successBorder }}
                      thumbColor={rail5v ? COLORS.success : COLORS.textMuted}
                    />
                  </View>

                  <View style={[styles.switchRow, styles.dividerTop]}>
                    <View style={{ flex: 1 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Text style={styles.switchTitle}>+3.3V Sensor Rail</Text>
                        <View
                          style={[
                            styles.specBadge,
                            {
                              backgroundColor: rail3v3 ? COLORS.successDark : COLORS.surfaceWell,
                              borderColor: rail3v3 ? COLORS.successBorder : COLORS.borderStrong,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.specBadgeText,
                              { color: rail3v3 ? COLORS.success : COLORS.textMuted },
                            ]}
                          >
                            {rail3v3 ? 'ON' : 'OFF'}
                          </Text>
                        </View>
                      </View>
                      <Text style={styles.switchSub}>BME280, HTU21D, AHT10, DHT22</Text>
                    </View>
                    <Switch
                      value={rail3v3}
                      onValueChange={(v) => handleToggleRail('3v3', v)}
                      trackColor={{ false: COLORS.borderStrong, true: COLORS.successBorder }}
                      thumbColor={rail3v3 ? COLORS.success : COLORS.textMuted}
                    />
                  </View>
                </View>

                {/* IP5306 Register Settings */}
                <View style={styles.panel}>
                  <View style={styles.panelHeader}>
                    <View style={styles.titleRow}>
                      <Sliders size={14} color={COLORS.secondary} />
                      <Text style={styles.panelTitle}>
                        {tr('IP5306 Register Configuration', 'Cấu hình thanh ghi IP5306')}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.switchRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.switchTitle}>
                        {tr('Boost 5V Output Circuit', 'Bật mạch tăng áp Boost 5V')}
                      </Text>
                      <Text style={styles.switchSub}>
                        {tr('Enable synchronous 5V step-up converter', 'Duy trì nguồn 5V khi chạy pin')}
                      </Text>
                    </View>
                    <Switch
                      value={ip5306Boost}
                      onValueChange={setIp5306Boost}
                      trackColor={{ false: COLORS.borderStrong, true: COLORS.primaryBorder }}
                      thumbColor={ip5306Boost ? COLORS.primary : COLORS.textMuted}
                    />
                  </View>

                  <View style={[styles.switchRow, styles.dividerTop]}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.switchTitle}>
                        {tr('Light-Load Auto Shutdown', 'Tự ngắt khi tải nhẹ')}
                      </Text>
                      <Text style={styles.switchSub}>
                        {tr(
                          'Shut down below 45 mA (keep OFF for sensors)',
                          'Tắt khi dòng < 45 mA (nên tắt cho cảm biến)'
                        )}
                      </Text>
                    </View>
                    <Switch
                      value={ip5306LightLoad}
                      onValueChange={setIp5306LightLoad}
                      trackColor={{ false: COLORS.borderStrong, true: COLORS.primaryBorder }}
                      thumbColor={ip5306LightLoad ? COLORS.primary : COLORS.textMuted}
                    />
                  </View>

                  <View style={[styles.dividerTop, { paddingTop: 10 }]}>
                    <Text style={styles.smallCap}>{tr('POWER KEY OFF MODE', 'CHẾ ĐỘ NÚT NGUỒN')}</Text>
                    <View style={[styles.presetRow, { marginTop: 6, marginBottom: 10 }]}>
                      {(
                        [
                          { id: 'double_click', label: tr('Double Click', 'Nhấn đúp') },
                          { id: 'long_press', label: tr('Long Press', 'Nhấn giữ') },
                        ] as const
                      ).map((opt) => (
                        <TouchableOpacity
                          key={opt.id}
                          style={[
                            styles.presetPill,
                            { flex: 1, alignItems: 'center' },
                            ip5306KeyMode === opt.id && styles.presetPillActive,
                          ]}
                          onPress={() => setIp5306KeyMode(opt.id)}
                        >
                          <Text
                            style={[
                              styles.presetText,
                              ip5306KeyMode === opt.id && styles.presetTextActive,
                            ]}
                          >
                            {opt.label}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                    <TouchableOpacity style={styles.applyBtn} onPress={handleSaveIp5306}>
                      <Text style={styles.applyBtnText}>
                        {tr('Apply IP5306 Config', 'Gửi cấu hình IP5306')}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            )}

            {/* TAB 4: ACTUATORS (3 CHANNELS + PULSE + EMERGENCY OFF) */}
            {activeTab === 'actuators' && (
              <View style={{ gap: 10 }}>
                {actuators.map((ch) => (
                  <View key={ch.id} style={styles.panel}>
                    <View style={styles.switchRow}>
                      <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <Text style={styles.switchTitle}>{ch.name}</Text>
                          <View
                            style={[
                              styles.specBadge,
                              {
                                backgroundColor: ch.state ? COLORS.successDark : COLORS.surfaceWell,
                                borderColor: ch.state ? COLORS.successBorder : COLORS.borderStrong,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.specBadgeText,
                                { color: ch.state ? COLORS.success : COLORS.textMuted },
                              ]}
                            >
                              {ch.state ? 'ON' : 'OFF'}
                            </Text>
                          </View>
                        </View>
                        <Text style={[styles.switchSub, MONO_TEXT]}>
                          Port {ch.id} · Mode: {ch.mode}
                        </Text>
                      </View>
                      <Switch
                        value={ch.state}
                        onValueChange={(v) => handleToggleActuator(ch.id, v)}
                        trackColor={{ false: COLORS.borderStrong, true: COLORS.successBorder }}
                        thumbColor={ch.state ? COLORS.success : COLORS.textMuted}
                      />
                    </View>
                    <View style={[styles.presetRow, { marginTop: 10, marginBottom: 0 }]}>
                      <Text style={[styles.smallCap, { alignSelf: 'center', marginRight: 4, marginBottom: 0 }]}>
                        PULSE:
                      </Text>
                      {PULSE_PRESETS.map((sec) => (
                        <TouchableOpacity
                          key={sec}
                          style={styles.presetPill}
                          onPress={() => handlePulseActuator(ch.id, sec)}
                        >
                          <Text style={[styles.presetText, MONO_TEXT]}>{sec}s</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  </View>
                ))}

                <TouchableOpacity
                  style={styles.dangerFullBtn}
                  activeOpacity={0.75}
                  onPress={handleEmergencyAllOff}
                >
                  <Power size={15} color={COLORS.error} />
                  <Text style={styles.dangerFullBtnText}>
                    {tr('EMERGENCY ALL OFF (CH 1–3)', 'NGẮT KHẨN CẤP TẤT CẢ (CH 1–3)')}
                  </Text>
                </TouchableOpacity>
              </View>
            )}

            {/* TAB 5: NODE SD CARD */}
            {activeTab === 'sd' && (
              <SdCardManagerPanel targetType="node" targetId={targetMac} />
            )}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.shell,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderSubtle,
    paddingHorizontal: 14,
    height: 56,
    gap: 10,
  },
  backBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    justifyContent: 'center',
    alignItems: 'center',
  },
  topTitleWrap: { flex: 1, minWidth: 0 },
  topTitle: { fontSize: 15.5, fontWeight: '600', color: COLORS.textMain },
  topSub: { fontSize: 11, color: COLORS.textMuted, marginTop: 1 },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    gap: 5,
  },
  dot: { width: 6, height: 6, borderRadius: 3 },
  statusText: { fontSize: 11, fontWeight: '600' },
  scrollContent: { padding: 14, paddingBottom: 36, gap: 12 },
  actionBanner: {
    backgroundColor: COLORS.primaryTint,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    borderRadius: SIZES.wellRadius,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  actionBannerText: { fontSize: 11, color: COLORS.primary, fontWeight: '600' },
  emptyPanel: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    padding: 32,
    alignItems: 'center',
    gap: 6,
  },
  emptyTitle: { fontSize: 15, fontWeight: '600', color: COLORS.textMain, marginTop: 4 },
  emptySub: { fontSize: 12.5, color: COLORS.textMuted, textAlign: 'center' },
  specHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  specList: { marginTop: 10 },
  specRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 8,
  },
  specRowBorder: {
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderSubtle,
  },
  specLabel: { fontSize: 12, color: COLORS.secondary, flexShrink: 0 },
  specValue: {
    fontSize: 12,
    fontWeight: '500',
    color: COLORS.textMain,
    textAlign: 'right',
    flexShrink: 1,
  },
  specBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 5,
    borderWidth: 1,
  },
  specBadgeText: { fontSize: 10.5, fontWeight: '700' },
  meterWrap: { alignItems: 'flex-end', minWidth: 126, gap: 4 },
  meterTrack: {
    width: 126,
    height: 5,
    borderRadius: 3,
    backgroundColor: COLORS.surfaceWell,
    overflow: 'hidden',
  },
  meterFill: { height: '100%', borderRadius: 3 },
  tabRow: { flexDirection: 'row', gap: 7 },
  tabPill: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  tabPillActive: {
    backgroundColor: COLORS.primaryTint,
    borderColor: COLORS.primaryBorder,
  },
  tabText: { fontSize: 12, fontWeight: '600', color: COLORS.secondary },
  tabTextActive: { color: COLORS.primary },
  panel: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    padding: 14,
  },
  panelHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 10,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 7, flex: 1 },
  panelTitle: { fontSize: 13.5, fontWeight: '600', color: COLORS.textMain },
  monoSub: { fontSize: 11, color: COLORS.textMuted },
  descText: { fontSize: 12, color: COLORS.textMuted },
  wellBox: {
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    padding: 10,
  },
  faultCard: {
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.warningBorder,
    borderRadius: SIZES.wellRadius,
    padding: 10,
    gap: 4,
  },
  faultTitle: { fontSize: 12, fontWeight: '700', color: COLORS.warning },
  faultDesc: { fontSize: 11, color: COLORS.secondary, lineHeight: 16 },
  sensorGroupBox: {
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    padding: 10,
    gap: 8,
  },
  sensorGroupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sensorGroupTitle: { fontSize: 12.5, fontWeight: '700', color: COLORS.textMain },
  readingGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  readingCell: {
    width: '48.2%',
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.wellRadius,
    padding: 10,
  },
  readingTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 4,
    marginBottom: 4,
  },
  readingLabel: { fontSize: 10.5, color: COLORS.textMuted, flex: 1 },
  readingVal: { fontSize: 17, fontWeight: '700', color: COLORS.textMain },
  readingUnit: { fontSize: 10.5, fontWeight: '600', color: COLORS.primary },
  sparklineWrap: { height: 28, marginTop: 6, overflow: 'hidden' },
  tripleGrid: { flexDirection: 'row', gap: 8 },
  tripleCell: {
    flex: 1,
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    padding: 10,
  },
  tripleVal: { fontSize: 15, fontWeight: '700', color: COLORS.textMain, marginTop: 2 },
  tinyMuted: { fontSize: 9.5, color: COLORS.textMuted, marginTop: 4 },
  supplyText: { fontSize: 12, fontWeight: '600', color: COLORS.textMain, marginTop: 3 },
  freqStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  miniBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
    backgroundColor: COLORS.surfaceLight,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
  },
  miniBtnText: { fontSize: 11, fontWeight: '600', color: COLORS.secondary },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 },
  presetPill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
  },
  presetPillActive: {
    backgroundColor: COLORS.primaryTint,
    borderColor: COLORS.primaryBorder,
  },
  presetText: { fontSize: 11.5, fontWeight: '600', color: COLORS.secondary },
  presetTextActive: { color: COLORS.primary },
  inlineInputRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  input: {
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderInput,
    borderRadius: SIZES.wellRadius,
    paddingHorizontal: 10,
    height: 38,
    color: COLORS.textMain,
    fontSize: 13,
  },
  applyBtn: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 14,
    height: 38,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  smallApplyBtn: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
    justifyContent: 'center',
    alignItems: 'center',
  },
  applyBtnText: { fontSize: 12, fontWeight: '700', color: '#0B0F17' },
  portFreqCard: {
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    padding: 10,
    marginTop: 8,
  },
  portFreqHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  portFreqTitle: { fontSize: 12, fontWeight: '700', color: COLORS.textMain },
  portFreqActions: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 10,
  },
  smallCap: { fontSize: 9.5, fontWeight: '700', color: COLORS.textMuted, marginBottom: 4 },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingVertical: 4,
  },
  switchTitle: { fontSize: 13, fontWeight: '600', color: COLORS.textMain },
  switchSub: { fontSize: 11.5, color: COLORS.textMuted, marginTop: 2, lineHeight: 16 },
  dividerTop: {
    borderTopWidth: 1,
    borderTopColor: COLORS.borderSubtle,
    marginTop: 8,
    paddingTop: 10,
  },
  secondaryFullBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    borderRadius: SIZES.radius,
    paddingVertical: 12,
  },
  secondaryFullBtnText: { fontSize: 13, fontWeight: '600', color: COLORS.primary },
  dangerFullBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: COLORS.errorDark,
    borderWidth: 1,
    borderColor: COLORS.errorBorder,
    borderRadius: SIZES.radius,
    paddingVertical: 11,
  },
  dangerFullBtnText: { fontSize: 12.5, fontWeight: '700', color: COLORS.error },
});
