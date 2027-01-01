import React from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import {
  Cpu,
  Database,
  Battery,
  Wifi,
  Clock,
  Thermometer,
  Activity,
  Settings,
  HardDrive,
} from 'lucide-react-native';
import AppHeader from '../../src/components/AppHeader';
import FlatLineChart from '../../src/components/FlatLineChart';
import SdCardManagerPanel from '../../src/components/SdCardManagerPanel';
import { COLORS, MONO_TEXT, SIZES } from '../../src/constants/theme';
import { GATEWAY_OFFLINE_MS } from '../../src/constants/mesh';
import { useTr } from '../../src/store/useLanguageStore';
import { isDefaultGatewayId, useMeshStore } from '../../src/store/useMeshStore';
import { getModeLabel } from '../../src/services/connectionConfig';

const formatUptime = (seconds: number) => {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
};

export default function GatewayScreen() {
  const router = useRouter();
  const { tr } = useTr();
  const gateway = useMeshStore((state) => state.gateway);
  const activeGatewayId = useMeshStore((state) => state.activeGatewayId);
  const selectedGatewayId = useMeshStore((state) => state.selectedGatewayId);
  const setSelectedGatewayId = useMeshStore((state) => state.setSelectedGatewayId);
  const gatewaysList = useMeshStore((state) => state.gatewaysList);
  const gatewaySeenAtById = useMeshStore((state) => state.gatewaySeenAtById);
  const isOnline = useMeshStore((state) => state.isGatewayOnline());
  const gatewaySeries = useMeshStore((state) => state.gatewaySeries);
  const connectionMode = useMeshStore((state) => state.connectionMode);
  const isLocalApLink = connectionMode === 'gateway_ap' || gateway?.connection_mode === 'local_ap';

  const activeInfo = activeGatewayId
    ? gatewaysList.find((g) => g.gw_id === activeGatewayId) || null
    : null;
  const sdHighUsage = Boolean(gateway?.sd_ready && (gateway?.sd_used_pct ?? 0) >= 80);

  const isChipOnline = (gwId: string, fallbackStatus?: string) => {
    const seen = gatewaySeenAtById[gwId];
    if (seen !== undefined) return seen > 0 && Date.now() - seen <= GATEWAY_OFFLINE_MS;
    return String(fallbackStatus || '').toLowerCase() === 'online';
  };

  const getBatteryColor = (percent: number) => {
    if (percent > 50) return COLORS.success;
    if (percent > 20) return COLORS.warning;
    return COLORS.error;
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <AppHeader
        title={tr('Gateways', 'Trạm Gateway')}
        subtitle={getModeLabel(connectionMode)}
        right={
          <TouchableOpacity
            onPress={() => router.push('/settings/gateway' as any)}
            style={styles.iconBtn}
          >
            <Settings size={16} color={COLORS.secondary} />
          </TouchableOpacity>
        }
      />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* Quick Gateway Switcher Strip when >= 1 gateway is known */}
        {gatewaysList.length > 0 && (
          <View style={styles.gwStripWrap}>
            <View style={styles.gwStripHeader}>
              <Text style={styles.gwStripLabel}>
                {tr('REGISTERED GATEWAYS', 'DANH SÁCH GATEWAY')} ({gatewaysList.length})
              </Text>
              {selectedGatewayId !== 'all' ? (
                <TouchableOpacity onPress={() => setSelectedGatewayId('all')} activeOpacity={0.7}>
                  <Text style={styles.gwStripReset}>{tr('Show All', 'Tất cả')}</Text>
                </TouchableOpacity>
              ) : null}
            </View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 8 }}
            >
              {gatewaysList.map((gw) => {
                const online = isChipOnline(gw.gw_id, gw.status);
                const isActive = activeGatewayId === gw.gw_id;
                const isLocked = selectedGatewayId === gw.gw_id;
                const isDef = isDefaultGatewayId(gw.gw_id);
                return (
                  <TouchableOpacity
                    key={gw.gw_id}
                    style={[
                      styles.gwChip,
                      isActive && styles.gwChipActive,
                      isLocked && styles.gwChipLocked,
                    ]}
                    activeOpacity={0.75}
                    onPress={() => setSelectedGatewayId(gw.gw_id)}
                  >
                    <View
                      style={[
                        styles.statusDot,
                        { backgroundColor: online ? COLORS.success : COLORS.error },
                      ]}
                    />
                    <Text style={[styles.gwChipText, MONO_TEXT]}>
                      {gw.name && gw.name !== gw.gw_id ? gw.name : gw.gw_id}
                    </Text>
                    {isDef ? (
                      <Text style={styles.gwChipDefTag}>DEF</Text>
                    ) : null}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        )}

        {!gateway ? (
          <View style={styles.emptyPanel}>
            <Activity size={24} color={COLORS.textMuted} />
            <Text style={styles.emptyTitle}>
              {activeInfo
                ? `${activeInfo.name || activeInfo.gw_id} (${tr('Offline', 'Ngoại tuyến')})`
                : tr('Waiting for Gateway', 'Đang chờ trạm Gateway')}
            </Text>
            <Text style={styles.emptyText}>
              {activeInfo
                ? tr(
                    'No live gateway_status telemetry received from this Gateway yet.',
                    'Chưa nhận gói tin gateway_status trực tiếp từ trạm Gateway này.'
                  )
                : tr(
                    'No gateway_status telemetry received yet.',
                    'Chưa nhận được gói tin gateway_status.'
                  )}
            </Text>
          </View>
        ) : (
          <View style={{ gap: 12 }}>
            {/* Identity & Status Strip */}
            <View style={styles.identityPanel}>
              <View>
                <Text style={[styles.gwId, MONO_TEXT]}>{gateway.gw_id || 'Gateway'}</Text>
                <Text style={[styles.gwSub, MONO_TEXT]}>
                  FW v{(gateway.firmware_ver || gateway.firmware_version || '--').replace(/^v/i, '')} ·{' '}
                  {gateway.sta_ip && gateway.sta_ip !== '0.0.0.0'
                    ? gateway.sta_ip
                    : isLocalApLink
                      ? '192.168.4.1 (AP)'
                      : 'No IP'}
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
                <View
                  style={[
                    styles.statusDot,
                    { backgroundColor: isOnline ? COLORS.success : COLORS.error },
                  ]}
                />
                <Text
                  style={[
                    styles.statusText,
                    { color: isOnline ? COLORS.success : COLORS.error },
                  ]}
                >
                  {isOnline ? 'Online' : 'Offline'}
                </Text>
              </View>
            </View>

            {/* CPU & RAM Chart Panel */}
            <View style={styles.panel}>
              <View style={styles.panelHeader}>
                <View style={styles.titleRow}>
                  <Cpu size={15} color={COLORS.secondary} />
                  <Text style={styles.panelTitle}>CPU & RAM History (%)</Text>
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
                series1={gatewaySeries.map((s) => s.cpu || 0)}
                series2={gatewaySeries.map((s) => s.ram || 0)}
                color1={COLORS.primary}
                color2={COLORS.warning}
                height={130}
                fixedMin={0}
                fixedMax={100}
              />
            </View>

            {/* Telemetry Cards Grid */}
            <View style={styles.grid}>
              <View style={styles.card}>
                <View style={styles.cardHeader}>
                  <Cpu size={14} color={COLORS.secondary} />
                  <Text style={styles.cardTitle}>CPU LOAD</Text>
                </View>
                <Text style={[styles.cardValue, MONO_TEXT]}>
                  {(gateway.cpu_load_percent ?? 0).toFixed(1)}%
                </Text>
                <View style={styles.progressTrack}>
                  <View
                    style={[
                      styles.progressFill,
                      {
                        width: `${Math.min(100, gateway.cpu_load_percent || 0)}%`,
                        backgroundColor: COLORS.primary,
                      },
                    ]}
                  />
                </View>
              </View>

              <View style={styles.card}>
                <View style={styles.cardHeader}>
                  <Database size={14} color={COLORS.secondary} />
                  <Text style={styles.cardTitle}>RAM USAGE</Text>
                </View>
                <Text style={[styles.cardValue, MONO_TEXT]}>
                  {(gateway.ram_used_percent ?? 0).toFixed(1)}%
                </Text>
                <Text style={[styles.cardSub, MONO_TEXT]}>{gateway.ram_used_kb || 0} KB used</Text>
                <View style={styles.progressTrack}>
                  <View
                    style={[
                      styles.progressFill,
                      {
                        width: `${Math.min(100, gateway.ram_used_percent || 0)}%`,
                        backgroundColor: COLORS.warning,
                      },
                    ]}
                  />
                </View>
              </View>

              <View style={styles.card}>
                <View style={styles.cardHeader}>
                  <Battery size={14} color={COLORS.secondary} />
                  <Text style={styles.cardTitle}>POWER</Text>
                </View>
                <Text style={[styles.cardValue, MONO_TEXT]}>
                  {(gateway.battery_percent ?? 0).toFixed(0)}%
                </Text>
                <Text style={[styles.cardSub, MONO_TEXT]}>
                  {(gateway.battery_voltage_v ?? 0).toFixed(2)}V · {gateway.power_source || '--'}
                </Text>
                <View style={styles.progressTrack}>
                  <View
                    style={[
                      styles.progressFill,
                      {
                        width: `${Math.min(100, gateway.battery_percent || 0)}%`,
                        backgroundColor: getBatteryColor(gateway.battery_percent || 0),
                      },
                    ]}
                  />
                </View>
              </View>

              <View style={styles.card}>
                <View style={styles.cardHeader}>
                  <Wifi size={14} color={COLORS.secondary} />
                  <Text style={styles.cardTitle}>NETWORK</Text>
                </View>
                <Text style={[styles.cardValue, MONO_TEXT]}>
                  {isLocalApLink && !gateway.wifi_rssi
                    ? 'AP Direct'
                    : `${gateway.wifi_rssi || 0} dBm`}
                </Text>
                <Text style={styles.cardSub} numberOfLines={1}>
                  {gateway.wifi_ssid || (isLocalApLink ? 'ESP32 SoftAP' : '--')}
                </Text>
              </View>

              <View style={styles.card}>
                <View style={styles.cardHeader}>
                  <HardDrive size={14} color={COLORS.secondary} />
                  <Text style={styles.cardTitle}>SD STORAGE</Text>
                </View>
                <Text
                  style={[
                    styles.cardValue,
                    MONO_TEXT,
                    {
                      color: !gateway.sd_ready
                        ? COLORS.error
                        : sdHighUsage
                          ? COLORS.error
                          : COLORS.success,
                    },
                  ]}
                >
                  {gateway.sd_ready ? `${gateway.sd_used_pct ?? 0}%` : 'Error'}
                </Text>
                <Text
                  style={[
                    styles.cardSub,
                    MONO_TEXT,
                    sdHighUsage && { color: COLORS.error, fontWeight: '700' },
                  ]}
                >
                  {gateway.sd_ready
                    ? `${gateway.sd_free_mb ?? 0}/${gateway.sd_total_mb ?? 0} MB free`
                    : gateway.sd_state || 'unmounted'}
                </Text>
              </View>

              <View style={styles.card}>
                <View style={styles.cardHeader}>
                  <Clock size={14} color={COLORS.secondary} />
                  <Text style={styles.cardTitle}>UPTIME</Text>
                </View>
                <Text style={[styles.cardValue, MONO_TEXT]}>
                  {formatUptime(gateway.uptime_s || 0)}
                </Text>
                <Text style={styles.cardSub}>
                  {gateway.time_synced ? 'RTC synced' : 'RTC unsynced'}
                </Text>
              </View>

              {gateway.chip_temp_internal_supported && (
                <View style={styles.card}>
                  <View style={styles.cardHeader}>
                    <Thermometer size={14} color={COLORS.secondary} />
                    <Text style={styles.cardTitle}>{tr('CHIP TEMP', 'NHIỆT ĐỘ CHIP')}</Text>
                  </View>
                  <Text style={[styles.cardValue, MONO_TEXT]}>
                    {gateway.chip_temp_c !== null ? `${gateway.chip_temp_c.toFixed(1)}°C` : 'N/A'}
                  </Text>
                </View>
              )}
            </View>

            {/* Gateway SD Storage Management (parity with Web SdCardManagerPanel) */}
            <SdCardManagerPanel
              targetType="gateway"
              targetId={gateway.gw_id || 'gw-default'}
              sdReady={gateway.sd_ready}
              sdState={gateway.sd_state}
              totalMb={gateway.sd_total_mb}
              freeMb={gateway.sd_free_mb}
              usedPct={gateway.sd_used_pct}
              replaying={gateway.sd_replaying}
              outageCount={gateway.outage_count}
            />
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    justifyContent: 'center',
    alignItems: 'center',
  },
  scrollContent: { padding: 16, paddingBottom: 32 },
  gwStripWrap: {
    marginBottom: 12,
  },
  gwStripHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 7,
  },
  gwStripLabel: {
    fontSize: 10.5,
    fontWeight: '700',
    color: COLORS.textMuted,
    letterSpacing: 0.6,
  },
  gwStripReset: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.primary,
  },
  gwChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  gwChipActive: {
    borderColor: COLORS.primaryBorder,
    backgroundColor: COLORS.primaryTint,
  },
  gwChipLocked: {
    borderColor: COLORS.primary,
  },
  gwChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textMain,
  },
  gwChipDefTag: {
    fontSize: 9,
    fontWeight: '700',
    color: COLORS.warning,
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
    backgroundColor: COLORS.warningDark,
  },
  emptyPanel: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    padding: 36,
    alignItems: 'center',
    gap: 6,
  },
  emptyTitle: { fontSize: 15, fontWeight: '600', color: COLORS.textMain, marginTop: 4 },
  emptyText: { fontSize: 12.5, color: COLORS.textMuted },
  identityPanel: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    padding: 14,
  },
  gwId: { fontSize: 15, fontWeight: '700', color: COLORS.textMain },
  gwSub: { fontSize: 11.5, color: COLORS.textMuted, marginTop: 2 },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    gap: 5,
  },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  statusText: { fontSize: 11, fontWeight: '600' },
  panel: {
    backgroundColor: COLORS.surface,
    borderRadius: SIZES.radius,
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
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
  chartWell: {
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    paddingVertical: 8,
    paddingHorizontal: 4,
    overflow: 'hidden',
  },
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
  cardSub: { fontSize: 11.5, color: COLORS.textMuted, marginBottom: 6 },
  progressTrack: {
    height: 4,
    backgroundColor: COLORS.surfaceWell,
    borderRadius: 2,
    overflow: 'hidden',
    marginTop: 4,
  },
  progressFill: { height: '100%', borderRadius: 2 },
});
