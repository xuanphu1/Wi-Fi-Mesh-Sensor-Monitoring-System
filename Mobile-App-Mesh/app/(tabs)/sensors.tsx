import React, { useMemo, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Droplet,
  Gauge,
  Play,
  Radio,
  Search,
  Square,
  Thermometer,
  Wind,
} from 'lucide-react-native';
import AppHeader from '../../src/components/AppHeader';
import SensorCard, { MetricData } from '../../src/components/SensorCard';
import { COLORS, MONO_TEXT, SIZES } from '../../src/constants/theme';
import { useTr } from '../../src/store/useLanguageStore';
import { nodeMatchesSelectedGateway, useMeshStore } from '../../src/store/useMeshStore';
import { useToastStore } from '../../src/store/useToastStore';

const STRESS_FREQ_PRESETS = [1, 10, 100, 500, 1000, 2000, 5000, 10000];

const makeSpark = (val: number) => {
  const base = Number.isFinite(val) ? Math.max(15, Math.min(85, (Math.abs(val) % 70) + 15)) : 50;
  return Array.from({ length: 12 }, (_, i) =>
    Math.max(5, Math.min(95, base + Math.sin(i * 0.7) * 8))
  );
};

export default function SensorsScreen() {
  const { tr } = useTr();
  const nodesRecord = useMeshStore((s) => s.nodes);
  const selectedGatewayId = useMeshStore((s) => s.selectedGatewayId);
  const sendWsMessage = useMeshStore((s) => s.sendWsMessage);
  const allNodes = useMemo(
    () =>
      Object.values(nodesRecord).filter((n) => nodeMatchesSelectedGateway(n, selectedGatewayId)),
    [nodesRecord, selectedGatewayId]
  );

  const [searchQuery, setSearchQuery] = useState('');
  const [stressOpen, setStressOpen] = useState(false);
  const [selectedMac, setSelectedMac] = useState('');
  const [stressFreq, setStressFreq] = useState('1000');
  const [stressWave, setStressWave] = useState<'sine' | 'triangle' | 'off'>('sine');
  const [stressEncoding, setStressEncoding] = useState<'binary' | 'base64' | 'json'>('binary');

  const activeTargetMac = selectedMac || allNodes[0]?.ip || '';
  const targetNode = activeTargetMac ? nodesRecord[activeTargetMac] : null;

  const handleStartStress = () => {
    if (!activeTargetMac) {
      useToastStore
        .getState()
        .showToast(tr('No Target Node', 'Chưa chọn Node'), tr('Wait for a node to connect.', 'Chờ có Node kết nối.'), 'error');
      return;
    }
    const freqHz = Math.max(1, Math.min(10000, Math.round(Number(stressFreq) || 1000)));
    setStressFreq(String(freqHz));
    const ok = sendWsMessage({
      type: 'set_mode',
      target: activeTargetMac,
      freq_hz: freqHz,
      stress_test: stressWave !== 'off',
      wave: stressWave,
      encoding: stressEncoding,
      port: stressWave === 'off' ? 1 : 0,
      timestamp: Math.floor(Date.now() / 1000),
    });
    useToastStore
      .getState()
      .showToast(
        ok ? tr('Stress Test Started', 'Đã bắt đầu Stress Test') : tr('Send Failed', 'Gửi thất bại'),
        ok ? `${activeTargetMac} · ${freqHz} Hz · ${stressWave}` : tr('WebSocket disconnected.', 'Mất kết nối WebSocket.'),
        ok ? 'success' : 'error'
      );
  };

  const handleStopStress = () => {
    if (!activeTargetMac) return;
    const ok = sendWsMessage({
      type: 'set_mode',
      target: activeTargetMac,
      freq_hz: 1,
      stress_test: false,
      wave: 'off',
      encoding: 'binary',
      timestamp: Math.floor(Date.now() / 1000),
    });
    useToastStore
      .getState()
      .showToast(
        ok ? tr('Stress Test Stopped', 'Đã dừng Stress Test') : tr('Send Failed', 'Gửi thất bại'),
        ok ? `${activeTargetMac} → 1 Hz` : tr('WebSocket disconnected.', 'Mất kết nối WebSocket.'),
        ok ? 'info' : 'error'
      );
  };

  const displayData: Array<{
    sensorName: string;
    ip: string;
    location: string;
    lastUpdate: string;
    status: 'Online' | 'Warning' | 'Offline';
    metrics: MetricData[];
  }> = [];

  allNodes
    .filter((n) => n.sensorEntries && n.sensorEntries.length > 0)
    .forEach((n) => {
      const grouped: Record<string, typeof n.sensorEntries> = {};
      n.sensorEntries.forEach((entry) => {
        const name = entry.sensorName || 'Sensor';
        if (!grouped[name]) grouped[name] = [];
        grouped[name].push(entry);
      });

      Object.entries(grouped).forEach(([sensorName, entries]) => {
        const metrics: MetricData[] = entries.map((entry) => {
          let icon = <Activity size={13} color={COLORS.secondary} />;
          if (entry.key === 'temp_c') icon = <Thermometer size={13} color={COLORS.secondary} />;
          else if (entry.key === 'hum_rh') icon = <Droplet size={13} color={COLORS.secondary} />;
          else if (entry.key === 'press_hpa') icon = <Gauge size={13} color={COLORS.secondary} />;
          else if (entry.key === 'gas_res_ohm') icon = <Wind size={13} color={COLORS.secondary} />;

          return {
            title: entry.label || entry.key,
            value:
              typeof entry.value === 'number'
                ? Number.isInteger(entry.value)
                  ? String(entry.value)
                  : entry.value.toFixed(2)
                : String(entry.value ?? '--'),
            unit: entry.unit || '',
            icon,
            colorHex: COLORS.primary,
            mockPoints: makeSpark(Number(entry.value)),
          };
        });

        displayData.push({
          sensorName: sensorName.replace(/^SENSOR_/, ''),
          ip: n.ip,
          location: n.name || n.ip,
          lastUpdate: n.lastSeen ? new Date(n.lastSeen).toLocaleTimeString() : '--:--:--',
          status: n.status,
          metrics,
        });
      });
    });

  const q = searchQuery.trim().toLowerCase();
  const filteredData = q
    ? displayData.filter(
        (s) =>
          s.sensorName.toLowerCase().includes(q) ||
          s.ip.toLowerCase().includes(q) ||
          s.location.toLowerCase().includes(q)
      )
    : displayData;

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <AppHeader
        title={tr('Live Sensors', 'Cảm biến trực tiếp')}
        subtitle={`${filteredData.length} ${tr('active group(s)', 'nhóm cảm biến')}`}
      />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* High-Rate Stress Test Panel (Parity with Web StressTestSection) */}
        <View style={styles.stressPanel}>
          <TouchableOpacity
            style={styles.stressHead}
            activeOpacity={0.75}
            onPress={() => setStressOpen((v) => !v)}
          >
            <View style={styles.stressHeadLeft}>
              <Radio size={15} color={COLORS.primary} />
              <View>
                <Text style={styles.stressTitle}>
                  {tr('High-Rate Stress Test (1–10 kHz)', 'Kiểm tải tốc độ cao (1–10 kHz)')}
                </Text>
                <Text style={styles.stressSub}>
                  {targetNode?.highRate?.rateHz
                    ? `${targetNode.ip} · ${targetNode.highRate.rateHz} Hz (${targetNode.highRate.waveType})`
                    : tr('Synthetic waveform & MSBIN throughput test', 'Phát sóng kiểm thử băng thông MSBIN')}
                </Text>
              </View>
            </View>
            {stressOpen ? (
              <ChevronUp size={16} color={COLORS.textMuted} />
            ) : (
              <ChevronDown size={16} color={COLORS.textMuted} />
            )}
          </TouchableOpacity>

          {stressOpen && (
            <View style={styles.stressBody}>
              {/* Target Node Pills */}
              <Text style={styles.capLabel}>{tr('TARGET NODE', 'NODE MỤC TIÊU')}</Text>
              {allNodes.length === 0 ? (
                <Text style={styles.mutedLine}>
                  {tr('No nodes online yet.', 'Chưa có Node nào online.')}
                </Text>
              ) : (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 10 }}>
                  <View style={styles.chipRow}>
                    {allNodes.map((n) => {
                      const active = n.ip === activeTargetMac;
                      return (
                        <TouchableOpacity
                          key={n.ip}
                          style={[styles.chip, active && styles.chipActive]}
                          onPress={() => setSelectedMac(n.ip)}
                        >
                          <Text style={[styles.chipText, MONO_TEXT, active && styles.chipTextActive]}>
                            {n.ip}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </ScrollView>
              )}

              {/* Frequency Presets */}
              <Text style={styles.capLabel}>{tr('FREQUENCY (Hz)', 'TẦN SỐ (Hz)')}</Text>
              <View style={[styles.chipRow, { flexWrap: 'wrap', marginBottom: 8 }]}>
                {STRESS_FREQ_PRESETS.map((hz) => {
                  const active = String(hz) === stressFreq;
                  return (
                    <TouchableOpacity
                      key={hz}
                      style={[styles.chip, active && styles.chipActive]}
                      onPress={() => setStressFreq(String(hz))}
                    >
                      <Text style={[styles.chipText, MONO_TEXT, active && styles.chipTextActive]}>
                        {hz >= 1000 ? `${hz / 1000}k` : hz}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
              <TextInput
                style={[styles.input, MONO_TEXT]}
                keyboardType="numeric"
                value={stressFreq}
                onChangeText={setStressFreq}
                placeholder="1 - 10000"
                placeholderTextColor={COLORS.textMuted}
              />

              {/* Waveform & Encoding */}
              <View style={styles.twoCol}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.capLabel}>{tr('WAVEFORM', 'DẠNG SÓNG')}</Text>
                  <View style={styles.chipRow}>
                    {(['sine', 'triangle', 'off'] as const).map((w) => (
                      <TouchableOpacity
                        key={w}
                        style={[styles.chip, { flex: 1, alignItems: 'center' }, stressWave === w && styles.chipActive]}
                        onPress={() => setStressWave(w)}
                      >
                        <Text style={[styles.chipText, stressWave === w && styles.chipTextActive]}>
                          {w === 'off' ? 'Sensor' : w}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>
              </View>

              <Text style={[styles.capLabel, { marginTop: 8 }]}>{tr('ENCODING', 'MÃ HÓA')}</Text>
              <View style={[styles.chipRow, { marginBottom: 12 }]}>
                {(['binary', 'base64', 'json'] as const).map((enc) => (
                  <TouchableOpacity
                    key={enc}
                    style={[styles.chip, { flex: 1, alignItems: 'center' }, stressEncoding === enc && styles.chipActive]}
                    onPress={() => setStressEncoding(enc)}
                  >
                    <Text style={[styles.chipText, MONO_TEXT, stressEncoding === enc && styles.chipTextActive]}>
                      {enc}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              {/* Start / Stop */}
              <View style={styles.actionRow}>
                <TouchableOpacity style={styles.startBtn} onPress={handleStartStress} activeOpacity={0.75}>
                  <Play size={13} color="#0B0F17" />
                  <Text style={styles.startBtnText}>{tr('Start Stress', 'Bắt đầu')}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.stopBtn} onPress={handleStopStress} activeOpacity={0.75}>
                  <Square size={13} color={COLORS.error} />
                  <Text style={styles.stopBtnText}>{tr('Stop (1 Hz)', 'Dừng (1 Hz)')}</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>

        {/* Search Input */}
        <View style={styles.searchContainer}>
          <Search size={15} color={COLORS.textMuted} />
          <TextInput
            style={styles.searchInput}
            placeholder={tr('Filter by sensor, node, or MAC...', 'Lọc theo cảm biến, tên node hoặc MAC...')}
            placeholderTextColor={COLORS.textMuted}
            value={searchQuery}
            onChangeText={setSearchQuery}
          />
        </View>

        {filteredData.length === 0 ? (
          <View style={styles.emptyPanel}>
            <Activity size={24} color={COLORS.textMuted} />
            <Text style={styles.emptyTitle}>
              {tr('No Live Sensor Data', 'Chưa có dữ liệu cảm biến')}
            </Text>
            <Text style={styles.emptySub}>
              {tr(
                'Connect to Gateway or Server and ensure at least one Mesh Node is streaming sensors.',
                'Kết nối tới Gateway hoặc Server và đảm bảo có ít nhất 1 Node đang gửi dữ liệu.'
              )}
            </Text>
          </View>
        ) : (
          filteredData.map((sensor, idx) => (
            <SensorCard
              key={`${sensor.ip}-${sensor.sensorName}-${idx}`}
              sensorName={sensor.sensorName}
              ip={sensor.ip}
              location={sensor.location}
              lastUpdate={sensor.lastUpdate}
              status={sensor.status}
              metrics={sensor.metrics}
            />
          ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  scrollContent: { padding: 16, paddingBottom: 32 },
  stressPanel: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    marginBottom: 12,
    overflow: 'hidden',
  },
  stressHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 13,
  },
  stressHeadLeft: { flexDirection: 'row', alignItems: 'center', gap: 9, flex: 1 },
  stressTitle: { fontSize: 13.5, fontWeight: '600', color: COLORS.textMain },
  stressSub: { fontSize: 11, color: COLORS.textMuted, marginTop: 1 },
  stressBody: {
    borderTopWidth: 1,
    borderTopColor: COLORS.borderSubtle,
    padding: 13,
  },
  capLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.textMuted,
    letterSpacing: 0.6,
    marginBottom: 6,
  },
  mutedLine: { fontSize: 12, color: COLORS.textMuted, marginBottom: 10 },
  chipRow: { flexDirection: 'row', gap: 6 },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
  },
  chipActive: {
    backgroundColor: COLORS.primaryTint,
    borderColor: COLORS.primaryBorder,
  },
  chipText: { fontSize: 11.5, fontWeight: '600', color: COLORS.secondary },
  chipTextActive: { color: COLORS.primary },
  input: {
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderInput,
    borderRadius: SIZES.wellRadius,
    paddingHorizontal: 10,
    height: 36,
    color: COLORS.textMain,
    fontSize: 12.5,
    marginBottom: 10,
  },
  twoCol: { flexDirection: 'row', gap: 8 },
  actionRow: { flexDirection: 'row', gap: 8 },
  startBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: COLORS.primary,
    paddingVertical: 9,
    borderRadius: 8,
  },
  startBtnText: { fontSize: 12.5, fontWeight: '700', color: '#0B0F17' },
  stopBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: COLORS.errorDark,
    borderWidth: 1,
    borderColor: COLORS.errorBorder,
    paddingVertical: 9,
    borderRadius: 8,
  },
  stopBtnText: { fontSize: 12.5, fontWeight: '700', color: COLORS.error },
  searchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderInput,
    borderRadius: SIZES.wellRadius,
    paddingHorizontal: 12,
    height: 40,
    marginBottom: 14,
  },
  searchInput: {
    flex: 1,
    color: COLORS.textMain,
    fontSize: 13.5,
  },
  emptyPanel: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    padding: 32,
    alignItems: 'center',
    gap: 6,
  },
  emptyTitle: { fontSize: 14.5, fontWeight: '600', color: COLORS.textMain, marginTop: 4 },
  emptySub: { fontSize: 12.5, color: COLORS.textMuted, textAlign: 'center', lineHeight: 18 },
});
