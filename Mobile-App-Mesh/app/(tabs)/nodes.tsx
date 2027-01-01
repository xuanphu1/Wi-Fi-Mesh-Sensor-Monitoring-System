import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, TextInput } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Search, Filter } from 'lucide-react-native';
import AppHeader from '../../src/components/AppHeader';
import NodeCard from '../../src/components/NodeCard';
import { COLORS, MONO_TEXT, SIZES } from '../../src/constants/theme';
import { useTr } from '../../src/store/useLanguageStore';
import { nodeMatchesSelectedGateway, useMeshStore } from '../../src/store/useMeshStore';

export default function NodesScreen() {
  const router = useRouter();
  const { tr } = useTr();
  const nodesRecord = useMeshStore((s) => s.nodes);
  const selectedGatewayId = useMeshStore((s) => s.selectedGatewayId);
  const allNodes = Object.values(nodesRecord).filter((n) =>
    nodeMatchesSelectedGateway(n, selectedGatewayId)
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'All' | 'Online' | 'Offline'>('All');

  const handleFilterToggle = () => {
    if (statusFilter === 'All') setStatusFilter('Online');
    else if (statusFilter === 'Online') setStatusFilter('Offline');
    else setStatusFilter('All');
  };

  const displayNodes = allNodes.filter((node) => {
    const q = searchQuery.trim().toLowerCase();
    const matchSearch =
      !q ||
      (node.name && node.name.toLowerCase().includes(q)) ||
      (node.ip && node.ip.toLowerCase().includes(q));
    if (statusFilter === 'Online') return matchSearch && node.status === 'Online';
    if (statusFilter === 'Offline') return matchSearch && node.status === 'Offline';
    return matchSearch;
  });

  const onlineCount = allNodes.filter((n) => n.status === 'Online').length;

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <AppHeader
        title={tr('Mesh Nodes', 'Các Node Mesh')}
        subtitle={`${onlineCount}/${allNodes.length} online`}
      />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* Search & Filter */}
        <View style={styles.searchSection}>
          <View style={styles.searchContainer}>
            <Search size={15} color={COLORS.textMuted} />
            <TextInput
              style={styles.searchInput}
              placeholder={tr('Search node name or MAC...', 'Tìm tên node hoặc địa chỉ MAC...')}
              placeholderTextColor={COLORS.textMuted}
              value={searchQuery}
              onChangeText={setSearchQuery}
            />
          </View>
          <TouchableOpacity
            style={[
              styles.filterButton,
              statusFilter !== 'All' && styles.filterButtonActive,
            ]}
            onPress={handleFilterToggle}
            activeOpacity={0.7}
          >
            <Filter
              size={15}
              color={statusFilter !== 'All' ? COLORS.primary : COLORS.secondary}
            />
          </TouchableOpacity>
        </View>

        {/* Section Header */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>
            {statusFilter === 'All'
              ? 'ALL NODES'
              : statusFilter === 'Online'
                ? 'ONLINE NODES'
                : 'OFFLINE NODES'}{' '}
            ({displayNodes.length})
          </Text>
          <Text style={[styles.filterTag, MONO_TEXT]}>{statusFilter.toUpperCase()}</Text>
        </View>

        {/* Node List */}
        {displayNodes.length === 0 ? (
          <View style={styles.emptyPanel}>
            <Text style={styles.emptyTitle}>No Mesh Nodes</Text>
            <Text style={styles.emptySub}>
              {allNodes.length === 0
                ? 'Waiting for live Mesh Node telemetry packets...'
                : 'No nodes match your current search/filter.'}
            </Text>
          </View>
        ) : (
          displayNodes.map((node) => (
            <NodeCard
              key={node.ip}
              name={node.name || node.ip}
              ip={node.ip}
              status={node.status}
              boardType={`${node.meshLevel === 255 ? 'Wi-Fi' : `L${node.meshLevel || 1}`}${node.gwId ? ` · ${node.gwId}` : ''}${node.firmwareVersion ? ` · v${node.firmwareVersion.replace(/^v/i, '')}` : ''}`}
              rssi={
                node.parentRssi !== undefined ? `${node.parentRssi} dBm` : '--'
              }
              isMain={node.meshLevel === 0}
              onPress={() =>
                router.push({ pathname: '/node-detail', params: { mac: node.ip } } as any)
              }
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
  searchSection: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 14,
  },
  searchContainer: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderInput,
    borderRadius: SIZES.wellRadius,
    paddingHorizontal: 12,
    height: 40,
  },
  searchInput: {
    flex: 1,
    color: COLORS.textMain,
    fontSize: 13.5,
  },
  filterButton: {
    width: 40,
    height: 40,
    borderRadius: SIZES.wellRadius,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    justifyContent: 'center',
    alignItems: 'center',
  },
  filterButtonActive: {
    backgroundColor: COLORS.primaryTint,
    borderColor: COLORS.primaryBorder,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  sectionTitle: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textMuted,
    letterSpacing: 0.7,
  },
  filterTag: {
    fontSize: 10.5,
    color: COLORS.secondary,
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
  emptyTitle: { fontSize: 14.5, fontWeight: '600', color: COLORS.textMain },
  emptySub: { fontSize: 12.5, color: COLORS.textMuted, textAlign: 'center' },
});
