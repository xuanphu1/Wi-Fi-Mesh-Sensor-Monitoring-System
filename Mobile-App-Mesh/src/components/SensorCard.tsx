import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Cpu, MapPin, Clock } from 'lucide-react-native';
import { COLORS, MONO_TEXT, SIZES } from '../constants/theme';
import MiniMetricCard from './MiniMetricCard';

export interface MetricData {
  title: string;
  value: string | number;
  unit: string;
  icon: React.ReactNode;
  colorHex: string;
  mockPoints: number[];
}

interface SensorCardProps {
  sensorName: string;
  ip: string;
  location: string;
  lastUpdate: string;
  status: 'Online' | 'Warning' | 'Offline';
  metrics: MetricData[];
}

export default function SensorCard({
  sensorName,
  ip,
  location,
  lastUpdate,
  status,
  metrics,
}: SensorCardProps) {
  let statusColor = COLORS.success;
  let statusBg = COLORS.successDark;
  let statusBorder = COLORS.successBorder;

  if (status === 'Warning') {
    statusColor = COLORS.warning;
    statusBg = COLORS.warningDark;
    statusBorder = COLORS.warningBorder;
  } else if (status === 'Offline') {
    statusColor = COLORS.error;
    statusBg = COLORS.errorDark;
    statusBorder = COLORS.errorBorder;
  }

  return (
    <View style={styles.card}>
      {/* Header Section */}
      <View style={styles.header}>
        <View style={styles.infoContainer}>
          <View style={styles.titleRow}>
            <Cpu size={15} color={COLORS.secondary} />
            <Text style={styles.sensorName} numberOfLines={1}>
              {sensorName}
            </Text>
            <View
              style={[
                styles.statusBadge,
                { backgroundColor: statusBg, borderColor: statusBorder },
              ]}
            >
              <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
              <Text style={[styles.statusText, { color: statusColor }]}>{status}</Text>
            </View>
          </View>

          <View style={styles.metaLine}>
            <Text style={[styles.ipText, MONO_TEXT]}>{ip}</Text>
            <Text style={styles.sep}>·</Text>
            <MapPin size={11} color={COLORS.textMuted} />
            <Text style={styles.metaText}>{location}</Text>
            <Text style={styles.sep}>·</Text>
            <Clock size={11} color={COLORS.textMuted} />
            <Text style={[styles.metaText, MONO_TEXT]}>{lastUpdate}</Text>
          </View>
        </View>
      </View>

      {/* Metrics Grid */}
      <View style={styles.metricsGrid}>
        {metrics.map((m, index) => (
          <MiniMetricCard
            key={index}
            icon={m.icon}
            title={m.title}
            value={m.value}
            unit={m.unit}
            colorHex={COLORS.primary}
            mockPoints={m.mockPoints}
          />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: SIZES.radius,
    marginBottom: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  header: {
    marginBottom: 12,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderSubtle,
  },
  infoContainer: {
    gap: 6,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  sensorName: {
    color: COLORS.textMain,
    fontSize: 14.5,
    fontWeight: '600',
    flex: 1,
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
    gap: 5,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  statusText: {
    fontSize: 10.5,
    fontWeight: '600',
  },
  metaLine: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 5,
  },
  ipText: {
    color: COLORS.secondary,
    fontSize: 11.5,
  },
  sep: {
    color: COLORS.borderStrong,
    fontSize: 11,
  },
  metaText: {
    color: COLORS.textMuted,
    fontSize: 11.5,
  },
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
  },
});
