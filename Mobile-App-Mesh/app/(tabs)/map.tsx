import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Dimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Line, Circle, Rect, Text as SvgText } from 'react-native-svg';
import { useRouter } from 'expo-router';
import { Wifi, GitBranch, Battery, Radio, Settings } from 'lucide-react-native';
import AppHeader from '../../src/components/AppHeader';
import { COLORS, MONO_TEXT, SIZES, TOKENS } from '../../src/constants/theme';
import { useTr } from '../../src/store/useLanguageStore';
import { nodeMatchesSelectedGateway, useMeshStore } from '../../src/store/useMeshStore';
import type { MeshNode } from '../../src/types/mesh';

export default function MeshMapScreen() {
  const router = useRouter();
  const { tr } = useTr();
  const gateway = useMeshStore((s) => s.gateway);
  const rootStatus = useMeshStore((s) => s.rootStatus);
  const isGatewayOnline = useMeshStore((s) => s.isGatewayOnline());
  const nodesRecord = useMeshStore((s) => s.nodes);
  const selectedGatewayId = useMeshStore((s) => s.selectedGatewayId);
  const [selectedMac, setSelectedMac] = useState<string | null>(null);

  const nodes = useMemo(
    () =>
      Object.values(nodesRecord).filter((n) => nodeMatchesSelectedGateway(n, selectedGatewayId)),
    [nodesRecord, selectedGatewayId]
  );
  const onlineCount = nodes.filter((n) => n.status === 'Online').length;

  const groupedByLayer = useMemo(() => {
    const layers = new Map<number, MeshNode[]>();
    nodes.forEach((n) => {
      const lvl = Math.max(1, n.meshLevel || 1);
      const list = layers.get(lvl) || [];
      list.push(n);
      layers.set(lvl, list);
    });
    return Array.from(layers.entries()).sort((a, b) => a[0] - b[0]);
  }, [nodes]);

  const selectedNode = selectedMac ? nodesRecord[selectedMac] || null : null;

  const svgWidth = Math.max(300, Dimensions.get('window').width - 48);
  const cx = svgWidth / 2;
  const layerCount = Math.max(1, groupedByLayer.length);
  const svgHeight = 140 + layerCount * 86;

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <AppHeader
        title={tr('Mesh Map', 'Bản đồ Mesh')}
        subtitle={`${onlineCount}/${nodes.length} ${tr('nodes online', 'node online')}`}
        right={
          <TouchableOpacity
            style={styles.iconBtn}
            onPress={() => router.push('/settings/gateway' as any)}
          >
            <Settings size={16} color={COLORS.secondary} />
          </TouchableOpacity>
        }
      />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* Compact Summary Strip */}
        <View style={styles.summaryRow}>
          <View style={styles.summaryCell}>
            <Text style={styles.summaryLabel}>GATEWAY</Text>
            <View style={styles.summaryValRow}>
              <View
                style={[
                  styles.dot,
                  { backgroundColor: isGatewayOnline ? COLORS.success : COLORS.error },
                ]}
              />
              <Text style={styles.summaryVal} numberOfLines={1}>
                {gateway?.gw_id || (isGatewayOnline ? 'Online' : 'Offline')}
              </Text>
            </View>
          </View>
          <View style={styles.summaryCell}>
            <Text style={styles.summaryLabel}>ROOT CHANNEL</Text>
            <Text style={[styles.summaryVal, MONO_TEXT]}>
              {rootStatus?.wifi_channel ? `CH ${rootStatus.wifi_channel}` : '--'}
            </Text>
          </View>
          <View style={styles.summaryCell}>
            <Text style={styles.summaryLabel}>ACTIVE NODES</Text>
            <Text style={[styles.summaryVal, MONO_TEXT]}>
              {onlineCount}/{nodes.length}
            </Text>
          </View>
        </View>

        {/* Flat Topology Canvas */}
        <View style={styles.panel}>
          <View style={styles.panelHeader}>
            <Text style={styles.sectionTitle}>Mesh Topology</Text>
            <Text style={styles.sectionHint}>Tap a node to inspect</Text>
          </View>

          <View style={styles.canvasWell}>
            <Svg width={svgWidth} height={svgHeight}>
              {/* Gateway -> Root link */}
              <Line
                x1={cx}
                y1={42}
                x2={cx}
                y2={94}
                stroke={isGatewayOnline ? COLORS.primary : COLORS.borderStrong}
                strokeWidth={1.5}
                strokeDasharray="4,3"
              />

              {/* Gateway Box */}
              <Rect
                x={cx - 72}
                y={12}
                width={144}
                height={32}
                rx={6}
                fill={COLORS.surface}
                stroke={isGatewayOnline ? COLORS.success : COLORS.borderStrong}
                strokeWidth={1}
              />
              <Circle
                cx={cx - 56}
                cy={28}
                r={3.5}
                fill={isGatewayOnline ? COLORS.success : COLORS.error}
              />
              <SvgText
                x={cx + 4}
                y={32}
                fill={COLORS.textMain}
                fontSize={11}
                fontWeight="600"
                textAnchor="middle"
              >
                {gateway?.gw_id || 'Gateway'}
              </SvgText>

              {/* Root Box */}
              <Rect
                x={cx - 64}
                y={94}
                width={128}
                height={30}
                rx={6}
                fill={COLORS.surface}
                stroke={rootStatus ? COLORS.primary : COLORS.border}
                strokeWidth={1}
              />
              <SvgText
                x={cx}
                y={113}
                fill={COLORS.textMain}
                fontSize={11}
                fontWeight="600"
                textAnchor="middle"
              >
                {rootStatus?.mac ? `Root · ${rootStatus.mac.slice(-5)}` : 'Mesh Root (L0)'}
              </SvgText>

              {/* Layer Nodes */}
              {groupedByLayer.map(([lvl, layerNodes], layerIdx) => {
                const y = 178 + layerIdx * 86;
                const parentY = layerIdx === 0 ? 124 : 178 + (layerIdx - 1) * 86 + 16;
                const spacingX = svgWidth / (layerNodes.length + 1);
                return layerNodes.map((n, idx) => {
                  const nx = spacingX * (idx + 1);
                  const online = n.status === 'Online';
                  const isSel = selectedMac === n.ip;
                  return (
                    <React.Fragment key={n.ip}>
                      <Line
                        x1={cx}
                        y1={parentY}
                        x2={nx}
                        y2={y - 16}
                        stroke={online ? COLORS.borderStrong : COLORS.borderSubtle}
                        strokeWidth={1.2}
                      />
                      <Circle
                        cx={nx}
                        cy={y}
                        r={16}
                        fill={isSel ? COLORS.surfaceLight : COLORS.surface}
                        stroke={isSel ? COLORS.primary : online ? COLORS.success : COLORS.error}
                        strokeWidth={isSel ? 1.8 : 1.2}
                        onPress={() => setSelectedMac(n.ip)}
                      />
                      <SvgText
                        x={nx}
                        y={y + 4}
                        fill={COLORS.textMain}
                        fontSize={10}
                        fontWeight="700"
                        textAnchor="middle"
                        onPress={() => setSelectedMac(n.ip)}
                      >
                        L{lvl}
                      </SvgText>
                      <SvgText
                        x={nx}
                        y={y + 30}
                        fill={COLORS.secondary}
                        fontSize={9.5}
                        textAnchor="middle"
                        onPress={() => setSelectedMac(n.ip)}
                      >
                        {n.ip.slice(-8)}
                      </SvgText>
                    </React.Fragment>
                  );
                });
              })}
            </Svg>

            {nodes.length === 0 && (
              <Text style={styles.emptyHint}>Waiting for Mesh Nodes telemetry...</Text>
            )}
          </View>
        </View>

        {/* Selected Node Details or Node List */}
        {selectedNode ? (
          <View style={styles.panel}>
            <View style={styles.panelHeader}>
              <Text style={styles.sectionTitle}>{selectedNode.name || selectedNode.ip}</Text>
              <View
                style={[
                  styles.badge,
                  {
                    backgroundColor:
                      selectedNode.status === 'Online' ? COLORS.successDark : COLORS.errorDark,
                    borderColor:
                      selectedNode.status === 'Online'
                        ? COLORS.successBorder
                        : COLORS.errorBorder,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.badgeText,
                    {
                      color:
                        selectedNode.status === 'Online' ? COLORS.success : COLORS.error,
                    },
                  ]}
                >
                  {selectedNode.status}
                </Text>
              </View>
            </View>
            <View style={styles.detailGrid}>
              <View style={styles.detailCell}>
                <Text style={styles.summaryLabel}>MAC / ID</Text>
                <Text style={[styles.detailVal, MONO_TEXT]}>{selectedNode.ip}</Text>
              </View>
              <View style={styles.detailCell}>
                <Text style={styles.summaryLabel}>HOP LEVEL</Text>
                <Text style={[styles.detailVal, MONO_TEXT]}>Layer {selectedNode.meshLevel}</Text>
              </View>
              <View style={styles.detailCell}>
                <Text style={styles.summaryLabel}>PARENT RSSI</Text>
                <Text style={[styles.detailVal, MONO_TEXT]}>
                  {selectedNode.parentRssi !== undefined ? `${selectedNode.parentRssi} dBm` : '--'}
                </Text>
              </View>
              <View style={styles.detailCell}>
                <Text style={styles.summaryLabel}>BATTERY</Text>
                <Text style={[styles.detailVal, MONO_TEXT]}>
                  {selectedNode.batteryPercent !== undefined
                    ? `${selectedNode.batteryPercent}%`
                    : '--'}
                </Text>
              </View>
            </View>
            <TouchableOpacity
              style={{
                marginTop: 10,
                backgroundColor: COLORS.primaryTint,
                borderWidth: 1,
                borderColor: COLORS.primaryBorder,
                borderRadius: 8,
                paddingVertical: 9,
                alignItems: 'center',
              }}
              onPress={() =>
                router.push({ pathname: '/node-detail', params: { mac: selectedNode.ip } } as any)
              }
            >
              <Text style={{ fontSize: 12.5, fontWeight: '600', color: COLORS.primary }}>
                Open Node Detail →
              </Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {/* Node Directory List */}
        <View style={styles.panel}>
          <Text style={[styles.sectionTitle, { marginBottom: 10 }]}>Mesh Node Layers</Text>
          {nodes.length === 0 ? (
            <Text style={styles.emptyText}>No nodes discovered on the network yet.</Text>
          ) : (
            nodes.map((n) => {
              const online = n.status === 'Online';
              const active = selectedMac === n.ip;
              return (
                <TouchableOpacity
                  key={n.ip}
                  style={[styles.nodeRow, active && styles.nodeRowActive]}
                  activeOpacity={0.7}
                  onPress={() => setSelectedMac(n.ip)}
                >
                  <View style={styles.nodeRowLeft}>
                    <View
                      style={[
                        styles.dot,
                        { backgroundColor: online ? COLORS.success : COLORS.error },
                      ]}
                    />
                    <View>
                      <Text style={styles.nodeName}>{n.name || n.ip}</Text>
                      <Text style={[styles.nodeSub, MONO_TEXT]}>
                        {n.ip} · L{n.meshLevel || 1}
                      </Text>
                    </View>
                  </View>
                  <View style={styles.nodeRowRight}>
                    {n.parentRssi !== undefined && (
                      <View style={styles.miniStat}>
                        <Radio size={12} color={COLORS.textMuted} />
                        <Text style={[styles.miniStatText, MONO_TEXT]}>{n.parentRssi}dBm</Text>
                      </View>
                    )}
                    {n.batteryPercent !== undefined && (
                      <View style={styles.miniStat}>
                        <Battery size={12} color={COLORS.textMuted} />
                        <Text style={[styles.miniStatText, MONO_TEXT]}>{n.batteryPercent}%</Text>
                      </View>
                    )}
                  </View>
                </TouchableOpacity>
              );
            })
          )}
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
    gap: 12,
  },
  summaryRow: {
    flexDirection: 'row',
    gap: 8,
  },
  summaryCell: {
    flex: 1,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    padding: 12,
  },
  summaryLabel: {
    fontSize: 10,
    fontWeight: '600',
    color: COLORS.textMuted,
    letterSpacing: 0.6,
    marginBottom: 4,
  },
  summaryValRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  summaryVal: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textMain,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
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
  sectionTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textMain,
  },
  sectionHint: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  canvasWell: {
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    alignItems: 'center',
    paddingVertical: 8,
  },
  emptyHint: {
    fontSize: 12,
    color: COLORS.textMuted,
    paddingBottom: 12,
  },
  emptyText: {
    fontSize: 13,
    color: COLORS.textMuted,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '600',
  },
  detailGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  detailCell: {
    width: '48%',
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    padding: 10,
  },
  detailVal: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textMain,
  },
  nodeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    backgroundColor: COLORS.surfaceWell,
    marginBottom: 8,
  },
  nodeRowActive: {
    borderColor: COLORS.primaryBorder,
    backgroundColor: COLORS.surfaceLight,
  },
  nodeRowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  nodeName: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textMain,
  },
  nodeSub: {
    fontSize: 11,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  nodeRowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  miniStat: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  miniStatText: {
    fontSize: 11,
    color: COLORS.secondary,
  },
});
