import React from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useQuery } from '@tanstack/react-query';
import { CloudUpload, RefreshCw, CheckCircle2, Wifi } from 'lucide-react-native';
import AppHeader from '../../src/components/AppHeader';
import { COLORS, MONO_TEXT, SIZES } from '../../src/constants/theme';
import { listFirmware } from '../../src/services/modules/firmware';
import { useTr } from '../../src/store/useLanguageStore';
import { useMeshStore } from '../../src/store/useMeshStore';
import { useToastStore } from '../../src/store/useToastStore';

export default function OtaGatewayScreen() {
  const { tr } = useTr();
  const gateway = useMeshStore((s) => s.gateway);
  const isGatewayOnline = useMeshStore((s) => s.isGatewayOnline());
  const hasHttpBackend = useMeshStore((s) => s.hasHttpBackend);
  const apiBaseUrl = useMeshStore((s) => s.apiBaseUrl);
  const sendWsMessage = useMeshStore((s) => s.sendWsMessage);

  const firmwareQuery = useQuery({
    queryKey: ['firmware', apiBaseUrl],
    queryFn: listFirmware,
    enabled: hasHttpBackend,
  });

  const gwPackages = (firmwareQuery.data || []).filter((f) => f.object === 'Gateway');
  const currentVersion = gateway?.firmware_ver || gateway?.firmware_version || '--';

  const triggerGatewayOta = (version: string) => {
    Alert.alert(
      'Trigger Gateway OTA',
      `Send OTA update command for Gateway (${gateway?.gw_id || 'active'}) to version ${version}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Deploy',
          onPress: () => {
            const ok = sendWsMessage({
              type: 'ota_update',
              target: 'gateway',
              version,
              gw_id: gateway?.gw_id,
            });
            useToastStore
              .getState()
              .showToast(
                ok ? 'OTA Dispatched' : 'Send Failed',
                ok
                  ? `Gateway OTA command (${version}) sent.`
                  : 'WebSocket not connected.',
                ok ? 'success' : 'error'
              );
          },
        },
      ]
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <AppHeader
        title={tr('Gateway OTA', 'OTA Gateway')}
        subtitle={tr('Firmware rollout for Gateway ESP32', 'Cập nhật firmware cho ESP32 Gateway')}
        right={
          <TouchableOpacity
            style={styles.iconBtn}
            onPress={() => void firmwareQuery.refetch()}
          >
            <RefreshCw size={15} color={COLORS.secondary} />
          </TouchableOpacity>
        }
      />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* Current Gateway Card */}
        <View style={styles.panel}>
          <View style={styles.panelHeader}>
            <View style={styles.titleRow}>
              <Wifi size={16} color={COLORS.secondary} />
              <Text style={styles.sectionTitle}>Active Gateway</Text>
            </View>
            <View
              style={[
                styles.badge,
                {
                  backgroundColor: isGatewayOnline ? COLORS.successDark : COLORS.errorDark,
                  borderColor: isGatewayOnline ? COLORS.successBorder : COLORS.errorBorder,
                },
              ]}
            >
              <Text
                style={[
                  styles.badgeText,
                  { color: isGatewayOnline ? COLORS.success : COLORS.error },
                ]}
              >
                {isGatewayOnline ? 'Online' : 'Offline'}
              </Text>
            </View>
          </View>

          <View style={styles.kvGrid}>
            <View style={styles.kvCell}>
              <Text style={styles.kvLabel}>GATEWAY ID</Text>
              <Text style={[styles.kvVal, MONO_TEXT]}>{gateway?.gw_id || '--'}</Text>
            </View>
            <View style={styles.kvCell}>
              <Text style={styles.kvLabel}>RUNNING VERSION</Text>
              <Text style={[styles.kvVal, MONO_TEXT, { color: COLORS.primary }]}>
                v{currentVersion.replace(/^v/i, '')}
              </Text>
            </View>
            <View style={styles.kvCell}>
              <Text style={styles.kvLabel}>STA IP</Text>
              <Text style={[styles.kvVal, MONO_TEXT]}>{gateway?.sta_ip || '--'}</Text>
            </View>
            <View style={styles.kvCell}>
              <Text style={styles.kvLabel}>FREE / USED RAM</Text>
              <Text style={[styles.kvVal, MONO_TEXT]}>
                {gateway ? `${gateway.ram_used_percent}%` : '--'}
              </Text>
            </View>
          </View>
        </View>

        {/* Available Gateway Images */}
        <View style={styles.panel}>
          <View style={styles.panelHeader}>
            <Text style={styles.sectionTitle}>Gateway Firmware Packages</Text>
            <Text style={[styles.countText, MONO_TEXT]}>{gwPackages.length}</Text>
          </View>

          {!hasHttpBackend ? (
            <Text style={styles.emptyText}>
              Direct Gateway AP mode active. Connect to Server or Local LAN backend to list and deploy OTA images.
            </Text>
          ) : firmwareQuery.isLoading ? (
            <ActivityIndicator color={COLORS.primary} style={{ paddingVertical: 20 }} />
          ) : gwPackages.length === 0 ? (
            <Text style={styles.emptyText}>
              No Gateway firmware binaries found on server. Upload `.bin` from Web Dashboard → Gateway OTA.
            </Text>
          ) : (
            gwPackages.map((fw, idx) => (
              <View key={`${fw.version}-${idx}`} style={styles.fwRow}>
                <View style={{ flex: 1 }}>
                  <View style={styles.fwTitleRow}>
                    <Text style={[styles.fwVer, MONO_TEXT]}>v{fw.version.replace(/^v/i, '')}</Text>
                    {idx === 0 && (
                      <View style={styles.latestBadge}>
                        <CheckCircle2 size={11} color={COLORS.success} />
                        <Text style={styles.latestText}>Latest</Text>
                      </View>
                    )}
                  </View>
                  <Text style={[styles.fwMeta, MONO_TEXT]}>
                    {(fw.size / 1024 / 1024).toFixed(2)} MB ·{' '}
                    {fw.uploadedAt ? new Date(fw.uploadedAt).toLocaleDateString() : 'N/A'}
                  </Text>
                </View>
                <TouchableOpacity
                  style={styles.deployBtn}
                  activeOpacity={0.75}
                  onPress={() => triggerGatewayOta(fw.version)}
                >
                  <CloudUpload size={14} color="#082032" />
                  <Text style={styles.deployBtnText}>Deploy</Text>
                </TouchableOpacity>
              </View>
            ))
          )}
        </View>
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
  scrollContent: { padding: 16, paddingBottom: 32, gap: 12 },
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
    marginBottom: 12,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sectionTitle: { fontSize: 14, fontWeight: '600', color: COLORS.textMain },
  countText: { fontSize: 12, color: COLORS.textMuted },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
  },
  badgeText: { fontSize: 11, fontWeight: '600' },
  kvGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  kvCell: {
    width: '48%',
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    padding: 10,
  },
  kvLabel: {
    fontSize: 10,
    fontWeight: '600',
    color: COLORS.textMuted,
    letterSpacing: 0.6,
    marginBottom: 4,
  },
  kvVal: { fontSize: 13.5, fontWeight: '600', color: COLORS.textMain },
  emptyText: { fontSize: 13, color: COLORS.textMuted, lineHeight: 19 },
  fwRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    padding: 12,
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    marginBottom: 8,
  },
  fwTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
  fwVer: { fontSize: 14, fontWeight: '700', color: COLORS.textMain },
  latestBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    backgroundColor: COLORS.successDark,
    borderWidth: 1,
    borderColor: COLORS.successBorder,
  },
  latestText: { fontSize: 10, fontWeight: '600', color: COLORS.success },
  fwMeta: { fontSize: 11.5, color: COLORS.textMuted },
  deployBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: COLORS.primary,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  deployBtnText: { fontSize: 12, fontWeight: '700', color: '#082032' },
});
