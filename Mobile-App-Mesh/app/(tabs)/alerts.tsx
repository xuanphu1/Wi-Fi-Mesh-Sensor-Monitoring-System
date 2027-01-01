import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { AlertTriangle, CheckCircle2, Info, Sliders, XCircle } from 'lucide-react-native';
import AppHeader from '../../src/components/AppHeader';
import { COLORS, MONO_TEXT, SIZES } from '../../src/constants/theme';
import { useTr } from '../../src/store/useLanguageStore';
import { nodeMatchesSelectedGateway, useMeshStore } from '../../src/store/useMeshStore';

type AlertSeverity = 'all' | 'error' | 'warning' | 'info';

type AlertEntry = {
  id: string;
  severity: 'error' | 'warning' | 'info';
  source: string;
  message: string;
  timeStr: string;
};

export default function AlertsScreen() {
  const router = useRouter();
  const { tr } = useTr();
  const [filter, setFilter] = useState<AlertSeverity>('all');

  const gateway = useMeshStore((s) => s.gateway);
  const isGatewayOnline = useMeshStore((s) => s.isGatewayOnline());
  const wsStatus = useMeshStore((s) => s.wsStatus);
  const nodesRecord = useMeshStore((s) => s.nodes);
  const selectedGatewayId = useMeshStore((s) => s.selectedGatewayId);
  const eventLog = useMeshStore((s) => s.eventLog);

  const alerts = useMemo<AlertEntry[]>(() => {
    const items: AlertEntry[] = [];
    const nowStr = new Date().toLocaleTimeString();

    if (wsStatus !== 'Connected') {
      items.push({
        id: 'ws-link',
        severity: 'error',
        source: 'WebSocket',
        message: `Link ${wsStatus.toLowerCase()} — check server or Gateway AP connection.`,
        timeStr: nowStr,
      });
    }

    if (gateway && !isGatewayOnline) {
      items.push({
        id: 'gw-offline',
        severity: 'error',
        source: gateway.gw_id || 'Gateway',
        message: 'Gateway heartbeat timed out (offline).',
        timeStr: nowStr,
      });
    }

    if (gateway && gateway.sd_ready === false) {
      items.push({
        id: 'gw-sd',
        severity: 'warning',
        source: gateway.gw_id || 'Gateway SD',
        message: `SD card unavailable (state: ${gateway.sd_state || 'error'}).`,
        timeStr: nowStr,
      });
    }

    Object.values(nodesRecord)
      .filter((node) => nodeMatchesSelectedGateway(node, selectedGatewayId))
      .forEach((node) => {
      if (node.status === 'Offline') {
        items.push({
          id: `node-off-${node.ip}`,
          severity: 'warning',
          source: node.name || node.ip,
          message: `Node offline (MAC ${node.ip}).`,
          timeStr: node.lastSeen ? new Date(node.lastSeen).toLocaleTimeString() : '--:--:--',
        });
      }
      (node.runtimeErrors || []).forEach((errCode, idx) => {
        items.push({
          id: `node-err-${node.ip}-${idx}`,
          severity: 'error',
          source: node.name || node.ip,
          message: `Runtime fault code: ${errCode}`,
          timeStr: node.lastSeen ? new Date(node.lastSeen).toLocaleTimeString() : nowStr,
        });
      });
    });

    eventLog.slice(0, 40).forEach((ev, idx) => {
      items.push({
        id: `ev-${ev.t}-${idx}`,
        severity: ev.level === 'warn' ? 'warning' : 'info',
        source: 'Event Log',
        message: ev.message,
        timeStr: new Date(ev.t).toLocaleTimeString(),
      });
    });

    return items;
  }, [gateway, isGatewayOnline, wsStatus, nodesRecord, selectedGatewayId, eventLog]);

  const filtered = useMemo(
    () => (filter === 'all' ? alerts : alerts.filter((a) => a.severity === filter)),
    [alerts, filter]
  );

  const errorCount = alerts.filter((a) => a.severity === 'error').length;
  const warnCount = alerts.filter((a) => a.severity === 'warning').length;

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <AppHeader
        title={tr('Alerts', 'Cảnh báo')}
        subtitle={`${errorCount} ${tr('fault', 'lỗi')} · ${warnCount} ${tr('warning', 'cảnh báo')}`}
        right={
          <TouchableOpacity
            style={styles.iconBtn}
            onPress={() => router.push('/settings/thresholds' as any)}
          >
            <Sliders size={16} color={COLORS.secondary} />
          </TouchableOpacity>
        }
      />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* Filter Pills */}
        <View style={styles.filterRow}>
          {(['all', 'error', 'warning', 'info'] as AlertSeverity[]).map((sev) => {
            const active = filter === sev;
            return (
              <TouchableOpacity
                key={sev}
                style={[styles.filterPill, active && styles.filterPillActive]}
                onPress={() => setFilter(sev)}
                activeOpacity={0.7}
              >
                <Text style={[styles.filterText, active && styles.filterTextActive]}>
                  {sev === 'all'
                    ? `All (${alerts.length})`
                    : sev === 'error'
                      ? `Fault (${errorCount})`
                      : sev === 'warning'
                        ? `Warn (${warnCount})`
                        : 'Info'}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {/* Alert List */}
        {filtered.length === 0 ? (
          <View style={styles.emptyPanel}>
            <CheckCircle2 size={24} color={COLORS.success} />
            <Text style={styles.emptyTitle}>System Healthy</Text>
            <Text style={styles.emptySub}>No active alerts matching the selected filter.</Text>
          </View>
        ) : (
          <View style={styles.listPanel}>
            {filtered.map((item) => {
              const color =
                item.severity === 'error'
                  ? COLORS.error
                  : item.severity === 'warning'
                    ? COLORS.warning
                    : COLORS.primary;
              const IconComp =
                item.severity === 'error'
                  ? XCircle
                  : item.severity === 'warning'
                    ? AlertTriangle
                    : Info;
              return (
                <View key={item.id} style={styles.alertRow}>
                  <IconComp size={16} color={color} style={{ marginTop: 2 }} />
                  <View style={styles.alertBody}>
                    <View style={styles.alertTop}>
                      <Text style={styles.alertSource}>{item.source}</Text>
                      <Text style={[styles.alertTime, MONO_TEXT]}>{item.timeStr}</Text>
                    </View>
                    <Text style={styles.alertMsg}>{item.message}</Text>
                  </View>
                </View>
              );
            })}
          </View>
        )}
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
    gap: 12,
  },
  filterRow: {
    flexDirection: 'row',
    gap: 8,
    flexWrap: 'wrap',
  },
  filterPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  filterPillActive: {
    backgroundColor: COLORS.primaryTint,
    borderColor: COLORS.primaryBorder,
  },
  filterText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.secondary,
  },
  filterTextActive: {
    color: COLORS.primary,
  },
  emptyPanel: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    padding: 28,
    alignItems: 'center',
    gap: 6,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textMain,
    marginTop: 4,
  },
  emptySub: {
    fontSize: 13,
    color: COLORS.textMuted,
    textAlign: 'center',
  },
  listPanel: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    overflow: 'hidden',
  },
  alertRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 13,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderSubtle,
  },
  alertBody: {
    flex: 1,
  },
  alertTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 3,
  },
  alertSource: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textMain,
  },
  alertTime: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  alertMsg: {
    fontSize: 12.5,
    color: COLORS.secondary,
    lineHeight: 18,
  },
});
