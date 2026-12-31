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
  ChevronLeft,
  Clock,
  Cpu,
  HardDrive,
  LineChart,
  Power,
  Radio,
  RefreshCw,
  Sliders,
  Unlink,
  Zap,
} from 'lucide-react-native';

import SdCardManagerPanel from '@/components/SdCardManagerPanel';
import { COLORS, MONO_TEXT, SIZES } from '@/constants/theme';
import { useHistoryFilterStore } from '@/store/useHistoryFilterStore';
import { useTr } from '@/store/useLanguageStore';
import { useMeshStore } from '@/store/useMeshStore';
import { useToastStore } from '@/store/useToastStore';

type DetailTab = 'sensors' | 'sampling' | 'power' | 'actuators' | 'sd';

const NODE_FREQ_PRESETS = [0, 1, 2, 5, 10];
const PULSE_PRESETS = [5, 15, 30];

function formatUptime(seconds?: number): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return '--';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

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

  const [activeTab, setActiveTab] = useState<DetailTab>('sensors');

  // Sampling state
  const [freqDraft, setFreqDraft] = useState('1');
  const [portReadDrafts, setPortReadDrafts] = useState<Record<number, string>>({});
  const [portSendDrafts, setPortSendDrafts] = useState<Record<number, string>>({});

  // Power & IP5306 & 1-PPS state
  const [rail3v3, setRail3v3] = useState(true);
  const [rail5v, setRail5v] = useState(true);
  const [ppsEnabled, setPpsEnabled] = useState(true);
  const [ip5306Boost, setIp5306Boost] = useState(true);
  const [ip5306LightLoad, setIp5306LightLoad] = useState(false);
  const [ip5306KeyMode, setIp5306KeyMode] = useState<'double_click' | 'long_press'>('double_click');

  // Actuators state
  const [actuators, setActuators] = useState<Record<number, boolean>>({ 1: false, 2: false, 3: false });

  // Sync from node telemetry & remote WS status packets
  useEffect(() => {
    if (typeof node?.rail3v3 === 'boolean') setRail3v3(node.rail3v3);
    if (typeof node?.rail5v === 'boolean') setRail5v(node.rail5v);
    if (typeof node?.ppsEnabled === 'boolean') setPpsEnabled(node.ppsEnabled);
  }, [node?.rail3v3, node?.rail5v, node?.ppsEnabled]);

  useEffect(() => {
    if (!remotePower) return;
    if (typeof remotePower.rails?.rail_3v3 === 'boolean') setRail3v3(remotePower.rails.rail_3v3);
    if (typeof remotePower.rails?.rail_5v === 'boolean') setRail5v(remotePower.rails.rail_5v);
    if (typeof remotePower.pps?.enabled === 'boolean') setPpsEnabled(remotePower.pps.enabled);
    if (typeof remotePower.ip5306?.boost_enabled === 'boolean')
      setIp5306Boost(remotePower.ip5306.boost_enabled);
    if (typeof remotePower.ip5306?.light_load_shutdown === 'boolean')
      setIp5306LightLoad(remotePower.ip5306.light_load_shutdown);
    if (
      remotePower.ip5306?.key_off_mode === 'double_click' ||
      remotePower.ip5306?.key_off_mode === 'long_press'
    ) {
      setIp5306KeyMode(remotePower.ip5306.key_off_mode);
    }
  }, [remotePower]);

  useEffect(() => {
    if (!remoteFreq) return;
    if (Number.isFinite(Number(remoteFreq.freq_hz))) {
      setFreqDraft(String(Number(remoteFreq.freq_hz)));
    }
  }, [remoteFreq]);

  useEffect(() => {
    if (!remoteActuator || !Array.isArray(remoteActuator.actuators)) return;
    setActuators((prev) => {
      const next = { ...prev };
      remoteActuator.actuators.forEach((ch: any) => {
        if (ch?.channel >= 1 && ch?.channel <= 3) next[ch.channel] = Boolean(ch.state);
      });
      return next;
    });
  }, [remoteActuator]);

  // Query live node freq on open & PPS status on sampling tab
  useEffect(() => {
    if (!targetMac || wsStatus !== 'Connected') return;
    sendWsMessage({
      type: 'set_mode',
      target: targetMac,
      action: 'get',
      timestamp: Math.floor(Date.now() / 1000),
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

  const groupedSensors = useMemo(() => {
    if (!node?.sensorEntries?.length) return [];
    const map = new Map<number, { port: number; sensorName: string; entries: typeof node.sensorEntries }>();
    node.sensorEntries.forEach((entry) => {
      const p = entry.port || 1;
      const existing = map.get(p);
      if (existing) {
        existing.entries.push(entry);
      } else {
        map.set(p, {
          port: p,
          sensorName: (entry.sensorName || 'Sensor').replace(/^SENSOR_/, ''),
          entries: [entry],
        });
      }
    });
    return Array.from(map.values()).sort((a, b) => a.port - b.port);
  }, [node?.sensorEntries]);

  const dispatchToast = (ok: boolean, title: string, msg: string, tone: 'success' | 'info' = 'success') => {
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
    dispatchToast(ok, tr('Sync Requested', 'Đã yêu cầu đồng bộ'), `${targetMac} · set_mode get`, 'info');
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
      tr('Telemetry Rate Updated', 'Đã gửi tần số gửi'),
      hz === 0 ? `${targetMac} → PAUSED (0 Hz)` : `${targetMac} → ${hz} Hz`
    );
  };

  const handleApplyPortFreq = (portNum: number) => {
    const readHz = Number(portReadDrafts[portNum] ?? '1');
    const sendHz = Math.round(Number(portSendDrafts[portNum] ?? freqDraft ?? '1'));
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
    const ok = sendWsMessage({
      type: 'set_mode',
      target: targetMac,
      port: portNum,
      read_freq_hz: Number(readHz.toFixed(2)),
      freq_hz: sendHz,
      stress_test: false,
      timestamp: Math.floor(Date.now() / 1000),
    });
    dispatchToast(
      ok,
      `Port ${portNum} ${tr('Updated', 'Đã cập nhật')}`,
      `${tr('Read', 'Đọc')} ${readHz} Hz · ${tr('Send', 'Gửi')} ${sendHz} Hz`
    );
  };

  const handleTogglePps = (nextVal: boolean) => {
    setPpsEnabled(nextVal);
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
      `3.3V=${next3v3 ? 'ON' : 'OFF'} · 5V=${next5v ? 'ON' : 'OFF'}`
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
      `Boost=${ip5306Boost ? 'ON' : 'OFF'} · LightLoad=${ip5306LightLoad ? 'ON' : 'OFF'}`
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

  const handleToggleActuator = (ch: number, nextState: boolean) => {
    setActuators((prev) => ({ ...prev, [ch]: nextState }));
    const ok = sendWsMessage({
      type: 'node_actuator_cmd',
      targetMac,
      targetIp: targetMac,
      channel: ch,
      action: 'SET_STATE',
      state: nextState ? 1 : 0,
      mode: 'manual',
      timestamp: Math.floor(Date.now() / 1000),
    });
    dispatchToast(ok, `Actuator ${ch} → ${nextState ? 'ON' : 'OFF'}`, targetMac, 'info');
  };

  const handlePulseActuator = (ch: number, seconds: number) => {
    setActuators((prev) => ({ ...prev, [ch]: true }));
    const ok = sendWsMessage({
      type: 'node_actuator_cmd',
      targetMac,
      targetIp: targetMac,
      channel: ch,
      action: 'PULSE',
      state: 1,
      mode: 'pulse',
      pulse_duration_s: seconds,
      timestamp: Math.floor(Date.now() / 1000),
    });
    dispatchToast(ok, `Actuator ${ch} PULSE (${seconds}s)`, targetMac, 'info');
    setTimeout(() => {
      setActuators((prev) => ({ ...prev, [ch]: false }));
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
            setActuators({ 1: false, 2: false, 3: false });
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

  const isOnline = node?.status === 'Online';
  const errors = node?.runtimeErrors || [];
  const ppsActive = Boolean(node?.ppsActive || remotePower?.pps?.active);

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
            {targetMac || '--'}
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
        {!node ? (
          <View style={styles.emptyPanel}>
            <Cpu size={24} color={COLORS.textMuted} />
            <Text style={styles.emptyTitle}>{tr('Node Not Found', 'Không tìm thấy Node')}</Text>
            <Text style={styles.emptySub}>
              {tr(
                `No live telemetry cached for ${targetMac || 'this node'} yet.`,
                `Chưa nhận được gói dữ liệu nào từ ${targetMac || 'Node này'}.`
              )}
            </Text>
          </View>
        ) : (
          <>
            {/* Hardware KPI Strip */}
            <View style={styles.kpiGrid}>
              <View style={styles.kpiCell}>
                <Text style={styles.kpiLabel}>HOP / FW</Text>
                <Text style={[styles.kpiVal, MONO_TEXT]}>
                  L{node.meshLevel ?? 1} · v{(node.firmwareVersion || '--').replace(/^v/i, '')}
                </Text>
              </View>
              <View style={styles.kpiCell}>
                <Text style={styles.kpiLabel}>PARENT RSSI</Text>
                <Text style={[styles.kpiVal, MONO_TEXT]}>
                  {node.parentRssi !== undefined ? `${node.parentRssi} dBm` : '--'}
                </Text>
              </View>
              <View style={styles.kpiCell}>
                <Text style={styles.kpiLabel}>{tr('BATTERY', 'PIN')}</Text>
                <Text style={[styles.kpiVal, MONO_TEXT]}>
                  {node.batteryPercent !== undefined
                    ? `${node.batteryPercent}%${node.isCharging ? ' CHG' : ''}`
                    : '--'}
                </Text>
              </View>
              <View style={styles.kpiCell}>
                <Text style={styles.kpiLabel}>HEAP / UPTIME</Text>
                <Text style={[styles.kpiVal, MONO_TEXT]}>
                  {node.freeHeapKb !== undefined ? `${node.freeHeapKb}KB` : '--'} ·{' '}
                  {formatUptime(node.uptimeS)}
                </Text>
              </View>
            </View>

            {/* 5-Tab Bar matching Web Node Detail */}
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <View style={styles.tabRow}>
                {(
                  [
                    { id: 'sensors', label: tr('Sensors', 'Cảm biến') },
                    { id: 'sampling', label: tr('Sampling & PPS', 'Tần số & PPS') },
                    { id: 'power', label: tr('Power (IP5306)', 'Nguồn (IP5306)') },
                    { id: 'actuators', label: tr('Actuators', 'Actuator') },
                    { id: 'sd', label: tr('SD Card', 'Thẻ SD') },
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
                {groupedSensors.length === 0 ? (
                  <View style={styles.panel}>
                    <Text style={styles.emptySub}>
                      {tr('No sensor readings received yet.', 'Chưa nhận được chỉ số cảm biến nào.')}
                    </Text>
                  </View>
                ) : (
                  groupedSensors.map((group) => (
                    <View key={group.port} style={styles.panel}>
                      <View style={styles.panelHeader}>
                        <View style={styles.titleRow}>
                          <Activity size={14} color={COLORS.secondary} />
                          <Text style={styles.panelTitle}>
                            Port {group.port} · {group.sensorName}
                          </Text>
                        </View>
                        <Text style={[styles.monoSub, MONO_TEXT]}>
                          {group.entries.length} {tr('fields', 'trường')}
                        </Text>
                      </View>
                      <View style={styles.readingGrid}>
                        {group.entries.map((entry) => (
                          <View key={`${entry.port}-${entry.key}`} style={styles.readingCell}>
                            <Text style={styles.readingLabel}>{entry.label || entry.key}</Text>
                            <View style={styles.readingValRow}>
                              <Text style={[styles.readingVal, MONO_TEXT]}>
                                {typeof entry.value === 'number'
                                  ? Number.isInteger(entry.value)
                                    ? String(entry.value)
                                    : entry.value.toFixed(2)
                                  : '--'}
                              </Text>
                              {!!entry.unit && (
                                <Text style={[styles.readingUnit, MONO_TEXT]}>{entry.unit}</Text>
                              )}
                            </View>
                          </View>
                        ))}
                      </View>
                    </View>
                  ))
                )}

                {/* Runtime Faults */}
                <View style={styles.panel}>
                  <View style={styles.panelHeader}>
                    <View style={styles.titleRow}>
                      {errors.length === 0 ? (
                        <CheckCircle2 size={14} color={COLORS.success} />
                      ) : (
                        <AlertTriangle size={14} color={COLORS.error} />
                      )}
                      <Text style={styles.panelTitle}>
                        {tr(`Runtime Diagnostics (${errors.length})`, `Chẩn đoán lỗi (${errors.length})`)}
                      </Text>
                    </View>
                  </View>
                  {errors.length === 0 ? (
                    <Text style={styles.descText}>
                      {tr('No active runtime faults reported.', 'Không phát hiện mã lỗi hoạt động nào.')}
                    </Text>
                  ) : (
                    errors.map((err, idx) => (
                      <View key={`${err}-${idx}`} style={styles.faultRow}>
                        <Text style={[styles.faultCode, MONO_TEXT]}>{err}</Text>
                      </View>
                    ))
                  )}
                </View>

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
                        {tr('Node Telemetry Send Rate (Hz)', 'Tần số gửi gói Telemetry (Hz)')}
                      </Text>
                    </View>
                    <TouchableOpacity style={styles.miniBtn} onPress={handleQueryNodeFreq}>
                      <RefreshCw size={12} color={COLORS.secondary} />
                      <Text style={styles.miniBtnText}>{tr('Sync', 'Đồng bộ')}</Text>
                    </TouchableOpacity>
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

                {/* Per-port read & send frequency */}
                {groupedSensors.length > 0 && (
                  <View style={styles.panel}>
                    <View style={styles.panelHeader}>
                      <View style={styles.titleRow}>
                        <Sliders size={14} color={COLORS.secondary} />
                        <Text style={styles.panelTitle}>
                          {tr('Per-Port Read / Send Rate', 'Tần số Đọc / Gửi từng Port')}
                        </Text>
                      </View>
                    </View>
                    {groupedSensors.map((group) => (
                      <View key={group.port} style={styles.portFreqCard}>
                        <Text style={styles.portFreqTitle}>
                          Port {group.port} · {group.sensorName}
                        </Text>
                        <View style={styles.inlineInputRow}>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.smallCap}>{tr('READ (Hz)', 'ĐỌC (Hz)')}</Text>
                            <TextInput
                              style={[styles.input, MONO_TEXT]}
                              keyboardType="decimal-pad"
                              value={portReadDrafts[group.port] ?? '1'}
                              onChangeText={(v) =>
                                setPortReadDrafts((prev) => ({ ...prev, [group.port]: v }))
                              }
                            />
                          </View>
                          <View style={{ flex: 1 }}>
                            <Text style={styles.smallCap}>{tr('SEND (Hz)', 'GỬI (Hz)')}</Text>
                            <TextInput
                              style={[styles.input, MONO_TEXT]}
                              keyboardType="numeric"
                              value={portSendDrafts[group.port] ?? freqDraft}
                              onChangeText={(v) =>
                                setPortSendDrafts((prev) => ({ ...prev, [group.port]: v }))
                              }
                            />
                          </View>
                          <TouchableOpacity
                            style={[styles.applyBtn, { alignSelf: 'flex-end' }]}
                            onPress={() => handleApplyPortFreq(group.port)}
                          >
                            <Text style={styles.applyBtnText}>{tr('Set', 'Lưu')}</Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    ))}
                  </View>
                )}

                {/* DS3231 1-PPS Calibration */}
                <View style={styles.panel}>
                  <View style={styles.panelHeader}>
                    <View style={styles.titleRow}>
                      <Radio size={14} color={COLORS.secondary} />
                      <Text style={styles.panelTitle}>
                        {tr('DS3231 1-PPS Time Calibration', 'Hiệu chuẩn đồng hồ 1-PPS DS3231')}
                      </Text>
                    </View>
                    <TouchableOpacity style={styles.miniBtn} onPress={handleQueryPpsStatus}>
                      <RefreshCw size={12} color={COLORS.secondary} />
                      <Text style={styles.miniBtnText}>{tr('Check', 'Kiểm tra')}</Text>
                    </TouchableOpacity>
                  </View>

                  <View style={styles.switchRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.switchTitle}>
                        {tr('Enable 1-PPS on GPIO 26', 'Bật 1-PPS trên GPIO 26')}
                      </Text>
                      <Text style={[styles.switchSub, MONO_TEXT]}>
                        {ppsActive
                          ? tr('LOCKED (1-PPS Active)', 'ĐÃ KHÓA XUNG (LOCKED)')
                          : ppsEnabled
                            ? tr('Scanning / waiting for pulse...', 'Đang dò xung 1-PPS...')
                            : tr('Disabled (ESP32 XO)', 'Đã tắt (Dùng thạch anh ESP32)')}
                      </Text>
                    </View>
                    <Switch
                      value={ppsEnabled}
                      onValueChange={handleTogglePps}
                      trackColor={{ false: COLORS.borderStrong, true: COLORS.primaryBorder }}
                      thumbColor={ppsEnabled ? COLORS.primary : COLORS.textMuted}
                    />
                  </View>
                </View>
              </View>
            )}

            {/* TAB 3: POWER MANAGER (IP5306 + RAILS + UNBIND) */}
            {activeTab === 'power' && (
              <View style={{ gap: 10 }}>
                <View style={styles.panel}>
                  <View style={styles.panelHeader}>
                    <View style={styles.titleRow}>
                      <Zap size={14} color={COLORS.secondary} />
                      <Text style={styles.panelTitle}>
                        {tr('Switched Peripheral Power Rails', 'Đóng/ngắt đường nguồn ngoại vi')}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.switchRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.switchTitle}>+3.3V Sensor Rail (GPIO 27)</Text>
                      <Text style={styles.switchSub}>BME280, SHT30, AHT10, I2C</Text>
                    </View>
                    <Switch
                      value={rail3v3}
                      onValueChange={(v) => handleToggleRail('3v3', v)}
                      trackColor={{ false: COLORS.borderStrong, true: COLORS.successBorder }}
                      thumbColor={rail3v3 ? COLORS.success : COLORS.textMuted}
                    />
                  </View>

                  <View style={[styles.switchRow, styles.dividerTop]}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.switchTitle}>+5.0V Peripheral Rail (GPIO 14)</Text>
                      <Text style={styles.switchSub}>PMS7003, MH-Z14A, RS485</Text>
                    </View>
                    <Switch
                      value={rail5v}
                      onValueChange={(v) => handleToggleRail('5v', v)}
                      trackColor={{ false: COLORS.borderStrong, true: COLORS.successBorder }}
                      thumbColor={rail5v ? COLORS.success : COLORS.textMuted}
                    />
                  </View>
                </View>

                {/* IP5306 PMIC Controls */}
                <View style={styles.panel}>
                  <View style={styles.panelHeader}>
                    <View style={styles.titleRow}>
                      <Battery size={14} color={COLORS.secondary} />
                      <Text style={styles.panelTitle}>
                        {tr('IP5306 PMIC Settings', 'Cấu hình IC nguồn IP5306')}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.switchRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.switchTitle}>
                        {tr('Boost Converter Output', 'Bật mạch tăng áp Boost 5V')}
                      </Text>
                      <Text style={styles.switchSub}>
                        {tr('Keep 5V boost rail active on battery', 'Duy trì nguồn 5V khi chạy pin')}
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
                        {tr('Turn off when load < 45 mA (recommend OFF)', 'Tắt khi dòng < 45 mA (nên tắt)')}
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
                    <Text style={styles.smallCap}>{tr('POWER KEY MODE', 'CHẾ ĐỘ NÚT NGUỒN')}</Text>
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

                {/* Unbind Node */}
                <TouchableOpacity
                  style={styles.dangerFullBtn}
                  activeOpacity={0.75}
                  onPress={handleUnbindNode}
                >
                  <Unlink size={15} color={COLORS.error} />
                  <Text style={styles.dangerFullBtnText}>
                    {tr('Unbind Node from Gateway', 'Gỡ khóa Node khỏi Gateway')}
                  </Text>
                </TouchableOpacity>
              </View>
            )}

            {/* TAB 4: ACTUATORS (3 CHANNELS + PULSE + EMERGENCY OFF) */}
            {activeTab === 'actuators' && (
              <View style={{ gap: 10 }}>
                {[1, 2, 3].map((ch) => {
                  const isOn = Boolean(actuators[ch]);
                  return (
                    <View key={ch} style={styles.panel}>
                      <View style={styles.switchRow}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.switchTitle}>
                            Actuator {ch} (Relay {ch})
                          </Text>
                          <Text style={[styles.switchSub, MONO_TEXT]}>
                            Port {ch} · {isOn ? 'ON' : 'OFF'}
                          </Text>
                        </View>
                        <Switch
                          value={isOn}
                          onValueChange={(v) => handleToggleActuator(ch, v)}
                          trackColor={{ false: COLORS.borderStrong, true: COLORS.successBorder }}
                          thumbColor={isOn ? COLORS.success : COLORS.textMuted}
                        />
                      </View>
                      <View style={[styles.presetRow, { marginTop: 10 }]}>
                        <Text style={[styles.smallCap, { alignSelf: 'center', marginRight: 4 }]}>
                          PULSE:
                        </Text>
                        {PULSE_PRESETS.map((sec) => (
                          <TouchableOpacity
                            key={sec}
                            style={styles.presetPill}
                            onPress={() => handlePulseActuator(ch, sec)}
                          >
                            <Text style={[styles.presetText, MONO_TEXT]}>{sec}s</Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    </View>
                  );
                })}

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
              <SdCardManagerPanel
                targetType="node"
                targetId={targetMac}
              />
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
  scrollContent: { padding: 16, paddingBottom: 36, gap: 12 },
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
  kpiGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: 8,
  },
  kpiCell: {
    width: '48.8%',
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.wellRadius,
    padding: 10,
  },
  kpiLabel: {
    fontSize: 9.5,
    fontWeight: '600',
    color: COLORS.textMuted,
    letterSpacing: 0.5,
    marginBottom: 3,
  },
  kpiVal: { fontSize: 12.5, fontWeight: '700', color: COLORS.textMain },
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
    marginBottom: 10,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 7, flex: 1 },
  panelTitle: { fontSize: 13.5, fontWeight: '600', color: COLORS.textMain },
  monoSub: { fontSize: 11, color: COLORS.textMuted },
  descText: { fontSize: 12, color: COLORS.textMuted },
  readingGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  readingCell: {
    width: '48.2%',
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    padding: 10,
  },
  readingLabel: { fontSize: 10.5, color: COLORS.textMuted, marginBottom: 4 },
  readingValRow: { flexDirection: 'row', alignItems: 'baseline', gap: 4 },
  readingVal: { fontSize: 17, fontWeight: '700', color: COLORS.textMain },
  readingUnit: { fontSize: 11, color: COLORS.textMuted },
  faultRow: {
    backgroundColor: COLORS.errorDark,
    borderWidth: 1,
    borderColor: COLORS.errorBorder,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginTop: 6,
  },
  faultCode: { fontSize: 12, fontWeight: '600', color: COLORS.error },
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
  applyBtnText: { fontSize: 12.5, fontWeight: '700', color: '#0B0F17' },
  portFreqCard: {
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    padding: 10,
    marginTop: 8,
  },
  portFreqTitle: { fontSize: 12, fontWeight: '600', color: COLORS.textMain, marginBottom: 8 },
  smallCap: { fontSize: 9.5, fontWeight: '700', color: COLORS.textMuted, marginBottom: 4 },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingVertical: 4,
  },
  switchTitle: { fontSize: 13, fontWeight: '600', color: COLORS.textMain },
  switchSub: { fontSize: 11.5, color: COLORS.textMuted, marginTop: 2 },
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
    paddingVertical: 12,
  },
  dangerFullBtnText: { fontSize: 12.5, fontWeight: '700', color: COLORS.error },
});
