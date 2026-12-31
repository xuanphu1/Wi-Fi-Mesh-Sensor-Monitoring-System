import React from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Cpu, Clock, Thermometer, Activity, HardDrive, Wifi } from 'lucide-react-native';
import AppHeader from '../../src/components/AppHeader';
import FlatLineChart from '../../src/components/FlatLineChart';
import { COLORS, MONO_TEXT, SIZES } from '../../src/constants/theme';
import { useTr } from '../../src/store/useLanguageStore';
import { useMeshStore } from '../../src/store/useMeshStore';

const formatUptime = (seconds: number) => {
  if (!seconds) return '0s';
  const d = Math.floor(seconds / (3600 * 24));
  const h = Math.floor((seconds % (3600 * 24)) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
};

export default function ServerScreen() {
  const router = useRouter();
  const { tr } = useTr();
  const serverMetrics = useMeshStore((state) => state.serverMetrics);
  const serverMetricsSeries = useMeshStore((state) => state.serverMetricsSeries);
  const connectionMode = useMeshStore((state) => state.connectionMode);
  const wsUrl = useMeshStore((state) => state.wsUrl);
  const wsStatus = useMeshStore((state) => state.wsStatus);

  const isDirectAp = connectionMode === 'gateway_ap';

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <AppHeader
        title={tr('Server Monitor', 'Giám sát Server')}
        subtitle={tr('Backend host metrics', 'Tài nguyên máy chủ WebSocket')}
      />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {isDirectAp ? (
          <View style={styles.emptyPanel}>
            <Wifi size={24} color={COLORS.success} />
            <Text style={styles.emptyTitle}>
              {tr('Direct Gateway Wi-Fi AP Mode', 'Chế độ Gateway Wi-Fi AP trực tiếp')}
            </Text>
            <Text style={styles.emptySub}>
              {tr(
                `Receiving telemetry directly from ESP32 Gateway (${wsUrl}) — status: ${wsStatus}.`,
                `Ứng dụng đang nhận dữ liệu thẳng từ ESP32 Gateway (${wsUrl}) — trạng thái: ${wsStatus}.`
              )}
            </Text>
            <TouchableOpacity
              onPress={() => router.push('/settings/gateway' as any)}
              style={styles.primaryBtn}
              activeOpacity={0.75}
            >
              <Text style={styles.primaryBtnText}>
                {tr('Switch Connection Mode', 'Đổi chế độ kết nối')}
              </Text>
            </TouchableOpacity>
          </View>
        ) : !serverMetrics ? (
          <View style={styles.emptyPanel}>
            <Activity size={24} color={COLORS.textMuted} />
            <Text style={styles.emptyTitle}>
              {tr('Waiting for Server Metrics', 'Đang chờ thông số Server')}
            </Text>
          </View>
        ) : (
          <View style={{ gap: 12 }}>
            <View style={styles.panel}>
              <View style={styles.panelHeader}>
                <View style={styles.titleRow}>
                  <Cpu size={15} color={COLORS.secondary} />
                  <Text style={styles.panelTitle}>
                    {tr('CPU & RAM History (%)', 'Lịch sử CPU & RAM (%)')}
                  </Text>
                </View>
                <View style={styles.legendRow}>
                  <View style={styles.legendItem}>
                    <View style={[styles.legendDot, { backgroundColor: COLORS.primary }]} />
                    <Text style={styles.legendText}>CPU</Text>
                  </View>
                  <View style={styles.legendItem}>
                    <View style={[styles.legendDot, { backgroundColor: COLORS.warning }]} />
                    <Text style={styles.legendText}>RAM</Text>
                  </View>
                </View>
              </View>

              <FlatLineChart
                series1={serverMetricsSeries.map((s) => s.cpu || 0)}
                series2={serverMetricsSeries.map((s) => s.ram || 0)}
                color1={COLORS.primary}
                color2={COLORS.warning}
                height={130}
                fixedMin={0}
                fixedMax={100}
              />
            </View>

            <View style={styles.grid}>
              <View style={styles.card}>
                <View style={styles.cardHeader}>
                  <Cpu size={14} color={COLORS.secondary} />
                  <Text style={styles.cardTitle}>CPU LOAD</Text>
                </View>
                <Text style={[styles.cardValue, MONO_TEXT]}>
                  {serverMetrics.cpuLoadPercent?.toFixed(1)}%
                </Text>
              </View>

              <View style={styles.card}>
                <View style={styles.cardHeader}>
                  <HardDrive size={14} color={COLORS.secondary} />
                  <Text style={styles.cardTitle}>RAM USAGE</Text>
                </View>
                <Text style={[styles.cardValue, MONO_TEXT]}>
                  {serverMetrics.ramUsedPercent?.toFixed(1)}%
                </Text>
                <Text style={[styles.cardSub, MONO_TEXT]}>
                  {serverMetrics.ramUsedMb?.toFixed(0)} / {serverMetrics.ramTotalMb?.toFixed(0)} MB
                </Text>
              </View>

              <View style={styles.card}>
                <View style={styles.cardHeader}>
                  <Thermometer size={14} color={COLORS.secondary} />
                  <Text style={styles.cardTitle}>{tr('TEMP', 'NHIỆT ĐỘ')}</Text>
                </View>
                <Text style={[styles.cardValue, MONO_TEXT]}>
                  {serverMetrics.chipTempC?.toFixed(1)}°C
                </Text>
              </View>

              <View style={styles.card}>
                <View style={styles.cardHeader}>
                  <Clock size={14} color={COLORS.secondary} />
                  <Text style={styles.cardTitle}>UPTIME</Text>
                </View>
                <Text style={[styles.cardValue, MONO_TEXT]}>
                  {formatUptime(serverMetrics.uptimeS)}
                </Text>
              </View>
            </View>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  scrollContent: { padding: 16, paddingBottom: 32 },
  emptyPanel: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    padding: 28,
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: { fontSize: 15, fontWeight: '600', color: COLORS.textMain, marginTop: 4 },
  emptySub: { fontSize: 12.5, color: COLORS.textMuted, textAlign: 'center', lineHeight: 18 },
  primaryBtn: {
    marginTop: 8,
    backgroundColor: COLORS.primary,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
  },
  primaryBtnText: { color: '#0B0F17', fontWeight: '700', fontSize: 13 },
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
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  panelTitle: { fontSize: 13.5, fontWeight: '600', color: COLORS.textMain },
  legendRow: { flexDirection: 'row', gap: 12 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  legendDot: { width: 7, height: 7, borderRadius: 4 },
  legendText: { fontSize: 11, color: COLORS.textMuted },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: 10,
  },
  card: {
    width: '48.5%',
    backgroundColor: COLORS.surface,
    borderRadius: SIZES.radius,
    padding: 13,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 },
  cardTitle: {
    fontSize: 10.5,
    fontWeight: '600',
    color: COLORS.textMuted,
    letterSpacing: 0.6,
  },
  cardValue: { fontSize: 20, fontWeight: '700', color: COLORS.textMain, marginBottom: 4 },
  cardSub: { fontSize: 11.5, color: COLORS.textMuted },
});
