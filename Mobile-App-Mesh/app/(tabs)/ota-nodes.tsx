import React from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useQuery } from '@tanstack/react-query';
import { Cpu, RefreshCw, CloudUpload, CheckCircle2 } from 'lucide-react-native';
import AppHeader from '../../src/components/AppHeader';
import { COLORS, MONO_TEXT, SIZES } from '../../src/constants/theme';
import { listFirmware } from '../../src/services/modules/firmware';
import { useTr } from '../../src/store/useLanguageStore';
import { nodeMatchesSelectedGateway, useMeshStore } from '../../src/store/useMeshStore';
import { useToastStore } from '../../src/store/useToastStore';

export default function OtaNodesScreen() {
  const { tr } = useTr();
  const nodesByIp = useMeshStore((s) => s.nodes);
  const selectedGatewayId = useMeshStore((s) => s.selectedGatewayId);
  const hasHttpBackend = useMeshStore((s) => s.hasHttpBackend);
  const apiBaseUrl = useMeshStore((s) => s.apiBaseUrl);
  const sendWsMessage = useMeshStore((s) => s.sendWsMessage);
  const nodes = Object.values(nodesByIp).filter((n) =>
    nodeMatchesSelectedGateway(n, selectedGatewayId)
  );

  const firmwareQuery = useQuery({
    queryKey: ['firmware', apiBaseUrl],
    queryFn: listFirmware,
    enabled: hasHttpBackend,
  });

  const nodePackages = (firmwareQuery.data || []).filter((f) => f.object === 'Node');

  const triggerNodesOta = (version: string) => {
    Alert.alert(
      'Broadcast Mesh Node OTA',
      `Deploy Node firmware v${version.replace(/^v/i, '')} to all online Mesh Nodes?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Deploy',
          onPress: () => {
            const ok = sendWsMessage({
              type: 'ota_update',
              target: 'node',
              version,
              ...(selectedGatewayId && selectedGatewayId !== 'all'
                ? { gw_id: selectedGatewayId }
                : {}),
            });
            useToastStore
              .getState()
              .showToast(
                ok ? 'Node OTA Dispatched' : 'Send Failed',
                ok
                  ? `Broadcast OTA v${version.replace(/^v/i, '')} sent to Mesh Root.`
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
        title={tr('Mesh Node OTA', 'OTA Node Mesh')}
        subtitle={`${nodes.length} ${tr('nodes tracked', 'node đang theo dõi')}`}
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
        {/* Node Versions Table */}
        <View style={styles.panel}>
          <View style={styles.panelHeader}>
            <View style={styles.titleRow}>
              <Cpu size={16} color={COLORS.secondary} />
              <Text style={styles.sectionTitle}>Mesh Node Versions</Text>
            </View>
            <Text style={[styles.countText, MONO_TEXT]}>{nodes.length}</Text>
          </View>

          {nodes.length === 0 ? (
            <Text style={styles.emptyText}>No Mesh Nodes connected yet.</Text>
          ) : (
            nodes.map((node) => {
              const online = node.status === 'Online';
              return (
                <View key={node.ip} style={styles.nodeRow}>
                  <View style={styles.nodeLeft}>
                    <View
                      style={[
                        styles.dot,
                        { backgroundColor: online ? COLORS.success : COLORS.error },
                      ]}
                    />
                    <View>
                      <Text style={styles.nodeName}>{node.name || node.ip}</Text>
                      <Text style={[styles.nodeSub, MONO_TEXT]}>
                        {node.ip} · L{node.meshLevel || 1}
                      </Text>
                    </View>
                  </View>
                  <View style={styles.verPill}>
                    <Text style={[styles.verText, MONO_TEXT]}>
                      {node.firmwareVersion ? `v${node.firmwareVersion.replace(/^v/i, '')}` : '--'}
                    </Text>
                  </View>
                </View>
              );
            })
          )}
        </View>

        {/* Available Node Firmware Images */}
        <View style={styles.panel}>
          <View style={styles.panelHeader}>
            <Text style={styles.sectionTitle}>Node Firmware Packages</Text>
            <Text style={[styles.countText, MONO_TEXT]}>{nodePackages.length}</Text>
          </View>

          {!hasHttpBackend ? (
            <Text style={styles.emptyText}>
              Direct Gateway AP mode active. Connect to Server or Local LAN backend to list and deploy Node OTA images.
            </Text>
          ) : firmwareQuery.isLoading ? (
            <ActivityIndicator color={COLORS.primary} style={{ paddingVertical: 20 }} />
          ) : nodePackages.length === 0 ? (
            <Text style={styles.emptyText}>
              No Node firmware binaries found on server. Upload `.bin` from Web Dashboard → Mesh Node OTA.
            </Text>
          ) : (
            nodePackages.map((fw, idx) => (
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
                  onPress={() => triggerNodesOta(fw.version)}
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
  emptyText: { fontSize: 13, color: COLORS.textMuted, lineHeight: 19 },
  nodeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 10,
    borderRadius: 8,
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    marginBottom: 8,
  },
  nodeLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  nodeName: { fontSize: 13, fontWeight: '600', color: COLORS.textMain },
  nodeSub: { fontSize: 11, color: COLORS.textMuted, marginTop: 2 },
  verPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: COLORS.primaryTint,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
  },
  verText: { fontSize: 11.5, fontWeight: '600', color: COLORS.primary },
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
