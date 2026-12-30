import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TextInput } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Search, Activity, Thermometer, Droplet, Gauge, Wind } from 'lucide-react-native';
import AppHeader from '../../src/components/AppHeader';
import SensorCard, { MetricData } from '../../src/components/SensorCard';
import { COLORS, SIZES } from '../../src/constants/theme';
import { useMeshStore } from '../../src/store/useMeshStore';

const makeSpark = (val: number) => {
  const base = Number.isFinite(val) ? Math.max(15, Math.min(85, (Math.abs(val) % 70) + 15)) : 50;
  return Array.from({ length: 12 }, (_, i) => Math.max(5, Math.min(95, base + Math.sin(i * 0.7) * 8)));
};

export default function SensorsScreen() {
  const nodesRecord = useMeshStore((s) => s.nodes);
  const allNodes = Object.values(nodesRecord);
  const [searchQuery, setSearchQuery] = useState('');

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
        title="Live Sensors"
        subtitle={`${filteredData.length} active sensor group(s)`}
      />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        <View style={styles.searchContainer}>
          <Search size={15} color={COLORS.textMuted} />
          <TextInput
            style={styles.searchInput}
            placeholder="Filter by sensor, node, or MAC..."
            placeholderTextColor={COLORS.textMuted}
            value={searchQuery}
            onChangeText={setSearchQuery}
          />
        </View>

        {filteredData.length === 0 ? (
          <View style={styles.emptyPanel}>
            <Activity size={24} color={COLORS.textMuted} />
            <Text style={styles.emptyTitle}>No Live Sensor Data</Text>
            <Text style={styles.emptySub}>
              Connect to Gateway or Server and ensure at least one Mesh Node is streaming sensors.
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
