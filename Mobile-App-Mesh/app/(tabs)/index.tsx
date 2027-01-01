import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  Wifi,
  Bell,
  Server,
  Activity,
  Clock,
  AlertTriangle,
  History,
  Settings,
  ShieldCheck,
  ShieldAlert,
  ChevronRight,
  Map,
  CloudUpload,
} from 'lucide-react-native';
import { useRouter } from 'expo-router';
import AppHeader from '../../src/components/AppHeader';
import MetricTile from '../../src/components/MetricTile';
import QuickActionButton from '../../src/components/QuickActionButton';
import SystemChart from '../../src/components/SystemChart';
import { COLORS, MONO_TEXT, SIZES } from '../../src/constants/theme';
import { useTr } from '../../src/store/useLanguageStore';
import { nodeMatchesSelectedGateway, useMeshStore } from '../../src/store/useMeshStore';
import { getModeLabel } from '../../src/services/connectionConfig';

export default function DashboardScreen() {
  const router = useRouter();
  const { tr } = useTr();
  const [uptimeMs, setUptimeMs] = useState(0);

  useEffect(() => {
    const start = Date.now();
    const interval = setInterval(() => setUptimeMs(Date.now() - start), 1000);
    return () => clearInterval(interval);
  }, []);

  const nodesRecord = useMeshStore((s) => s.nodes);
  const selectedGatewayId = useMeshStore((s) => s.selectedGatewayId);
  const wsStatus = useMeshStore((s) => s.wsStatus);
  const connectionMode = useMeshStore((s) => s.connectionMode);
  const wsUrl = useMeshStore((s) => s.wsUrl);
  const allNodes = Object.values(nodesRecord).filter((n) =>
    nodeMatchesSelectedGateway(n, selectedGatewayId)
  );
  const onlineCount = allNodes.filter((n) => n.status === 'Online').length;
  const totalCount = allNodes.length;

  let activeSensorsCount = 0;
  allNodes
    .filter((n) => n.status === 'Online')
    .forEach((n) => {
      const names = new Set<string>();
      n.sensorEntries?.forEach((e) => {
        if (e.sensorName) names.add(e.sensorName);
      });
      activeSensorsCount += names.size;
    });

  let lastSeenMax = 0;
  allNodes.forEach((n) => {
    if (n.lastSeen && n.lastSeen > lastSeenMax) lastSeenMax = n.lastSeen;
  });
  const lastSeenStr = lastSeenMax > 0 ? new Date(lastSeenMax).toLocaleTimeString() : '--:--:--';

  const errorsCount = allNodes.reduce((acc, n) => acc + (n.runtimeErrors?.length || 0), 0);

  const formatUptime = (ms: number) => {
    const totalSeconds = Math.floor(ms / 1000);
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;
    return `${h > 0 ? h + 'h ' : ''}${m}m ${s}s`;
  };

  const isHealthy = errorsCount === 0 && wsStatus === 'Connected';
  const HealthIcon = isHealthy ? ShieldCheck : ShieldAlert;
  const healthColor = isHealthy ? COLORS.success : COLORS.warning;

  const statusColor =
    wsStatus === 'Connected'
      ? COLORS.success
      : wsStatus === 'Connecting'
        ? COLORS.warning
        : COLORS.error;
  const statusBg =
    wsStatus === 'Connected'
      ? COLORS.successDark
      : wsStatus === 'Connecting'
        ? COLORS.warningDark
        : COLORS.errorDark;
  const statusBorder =
    wsStatus === 'Connected'
      ? COLORS.successBorder
      : wsStatus === 'Connecting'
        ? COLORS.warningBorder
        : COLORS.errorBorder;

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <AppHeader
        title={tr('Dashboard', 'Tổng quan')}
        subtitle={tr('Operations overview', 'Giám sát vận hành')}
        right={
          <TouchableOpacity
            style={styles.iconBtn}
            onPress={() => router.push('/(tabs)/alerts' as any)}
          >
            <Bell size={16} color={errorsCount > 0 ? COLORS.warning : COLORS.secondary} />
          </TouchableOpacity>
        }
      />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* Connection Status Panel (flat, zero gradient, tap to switch 3 modes) */}
        <TouchableOpacity
          style={styles.linkPanel}
          activeOpacity={0.75}
          onPress={() => router.push('/settings/gateway' as any)}
        >
          <View style={styles.linkTop}>
            <View style={styles.linkTitleRow}>
              <Wifi size={15} color={COLORS.secondary} />
              <Text style={styles.linkModeLabel}>{getModeLabel(connectionMode)}</Text>
            </View>
            <View style={[styles.badge, { backgroundColor: statusBg, borderColor: statusBorder }]}>
              <View style={[styles.dot, { backgroundColor: statusColor }]} />
              <Text style={[styles.badgeText, { color: statusColor }]}>{wsStatus}</Text>
            </View>
          </View>

          <View style={styles.linkBottom}>
            <Text style={[styles.linkUrl, MONO_TEXT]} numberOfLines={1}>
              {wsUrl}
            </Text>
            <View style={styles.linkAction}>
              <Text style={styles.linkActionText}>
                {connectionMode === 'gateway_ap'
                  ? 'AP Direct'
                  : connectionMode === 'local'
                    ? 'Local LAN'
                    : 'Cloud'}
              </Text>
              <ChevronRight size={14} color={COLORS.textMuted} />
            </View>
          </View>
        </TouchableOpacity>

        {/* KPI Metrics Grid */}
        <View style={styles.grid}>
          <MetricTile
            title={tr('Nodes', 'Các Node')}
            value={`${onlineCount}/${totalCount}`}
            detail={
              totalCount > 0
                ? tr('Mesh active', 'Mesh đang chạy')
                : tr('Waiting for nodes', 'Đang chờ node')
            }
            icon={<Server size={14} color={COLORS.secondary} />}
            onPress={() => router.push('/(tabs)/nodes')}
          />
          <MetricTile
            title={tr('Sensors', 'Cảm biến')}
            value={activeSensorsCount}
            detail={tr('Active readers', 'Đang hoạt động')}
            icon={<Activity size={14} color={COLORS.secondary} />}
            onPress={() => router.push('/(tabs)/sensors')}
          />
          <MetricTile
            title={tr('Last Seen', 'Gói gần nhất')}
            value={lastSeenStr}
            detail={tr('Latest telemetry', 'Cập nhật mới nhất')}
            icon={<Clock size={14} color={COLORS.secondary} />}
          />
          <MetricTile
            title={tr('Alerts', 'Cảnh báo')}
            value={errorsCount}
            detail={errorsCount === 0 ? tr('All clear', 'Bình thường') : tr('Faults detected', 'Có lỗi hệ thống')}
            icon={
              <AlertTriangle
                size={14}
                color={errorsCount > 0 ? COLORS.error : COLORS.secondary}
              />
            }
            onPress={() => router.push('/(tabs)/alerts' as any)}
          />
        </View>

        {/* Throughput Chart */}
        <SystemChart />

        {/* Quick Navigation */}
        <View style={styles.sectionBlock}>
          <Text style={styles.sectionLabel}>{tr('QUICK ACCESS', 'TRUY CẬP NHANH')}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <QuickActionButton
              icon={<Map size={16} color={COLORS.secondary} />}
              title={tr('Mesh Map', 'Bản đồ Mesh')}
              subtitle={tr('Topology view', 'Sơ đồ mạng')}
              onPress={() => router.push('/(tabs)/map' as any)}
            />
            <QuickActionButton
              icon={<History size={16} color={COLORS.secondary} />}
              title={tr('History', 'Lịch sử')}
              subtitle={tr('Charts & CSV', 'Biểu đồ & CSV')}
              onPress={() => router.push('/(tabs)/history')}
            />
            <QuickActionButton
              icon={<CloudUpload size={16} color={COLORS.secondary} />}
              title={tr('Gateway OTA', 'OTA Gateway')}
              subtitle={tr('Firmware rollout', 'Cập nhật FW')}
              onPress={() => router.push('/(tabs)/ota-gateway' as any)}
            />
            <QuickActionButton
              icon={<Settings size={16} color={COLORS.secondary} />}
              title={tr('Settings', 'Cài đặt')}
              subtitle={tr('System config', 'Cấu hình hệ thống')}
              onPress={() => router.push('/(tabs)/system-settings' as any)}
            />
          </ScrollView>
        </View>

        {/* System Health Strip */}
        <View style={styles.footerBanner}>
          <View style={styles.footerLeft}>
            <HealthIcon size={18} color={healthColor} />
            <View>
              <Text style={[styles.footerTitle, { color: healthColor }]}>
                {isHealthy ? tr('System Healthy', 'Hệ thống ổn định') : tr('Attention Needed', 'Cần kiểm tra')}
              </Text>
              <Text style={styles.footerSubtitle}>
                {isHealthy
                  ? tr('All services nominal', 'Mọi dịch vụ hoạt động bình thường')
                  : `${errorsCount} ${tr('runtime fault(s)', 'lỗi thiết bị')} · ${wsStatus}`}
              </Text>
            </View>
          </View>
          <View style={styles.footerRight}>
            <Text style={styles.footerUptimeLabel}>UPTIME</Text>
            <Text style={[styles.footerUptime, MONO_TEXT]}>{formatUptime(uptimeMs)}</Text>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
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
  scrollContent: {
    padding: 16,
    paddingBottom: 32,
  },
  linkPanel: {
    backgroundColor: COLORS.surface,
    borderRadius: SIZES.radius,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    marginBottom: 12,
    gap: 10,
  },
  linkTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  linkTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  linkModeLabel: {
    color: COLORS.textMain,
    fontSize: 13.5,
    fontWeight: '600',
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '600',
  },
  linkBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 8,
  },
  linkUrl: {
    flex: 1,
    color: COLORS.secondary,
    fontSize: 11.5,
  },
  linkAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  linkActionText: {
    color: COLORS.primary,
    fontSize: 11.5,
    fontWeight: '600',
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  sectionBlock: {
    marginBottom: 12,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textMuted,
    letterSpacing: 0.7,
    marginBottom: 8,
  },
  footerBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    padding: 14,
  },
  footerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  footerTitle: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  footerSubtitle: {
    fontSize: 11.5,
    color: COLORS.textMuted,
    marginTop: 1,
  },
  footerRight: {
    alignItems: 'flex-end',
  },
  footerUptimeLabel: {
    fontSize: 10,
    fontWeight: '600',
    color: COLORS.textMuted,
    letterSpacing: 0.6,
  },
  footerUptime: {
    fontSize: 12.5,
    fontWeight: '600',
    color: COLORS.textMain,
    marginTop: 2,
  },
});
