import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { TrendingUp } from 'lucide-react-native';
import FlatLineChart from './FlatLineChart';
import { COLORS, MONO_TEXT, SIZES } from '../constants/theme';
import { useLanguageStore } from '../store/useLanguageStore';
import { useMeshStore } from '../store/useMeshStore';

export default function SystemChart() {
  const throughputSeries = useMeshStore((s) => s.throughputSeries);
  const lang = useLanguageStore((s) => s.lang);
  const values = throughputSeries.map((pt) => pt.value || 0);
  const latest = values.length > 0 ? values[values.length - 1] : 0;

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <TrendingUp size={15} color={COLORS.secondary} />
          <View style={styles.titleTexts}>
            <Text style={styles.title}>
              {lang === 'vi' ? 'Lưu lượng WebSocket' : 'WebSocket Throughput'}
            </Text>
            <Text style={styles.subtitle}>
              {lang === 'vi' ? 'Byte/giây nhận từ luồng telemetry' : 'Bytes/s telemetry stream'}
            </Text>
          </View>
        </View>
        <Text style={[styles.liveVal, MONO_TEXT]}>{Math.round(latest)} B/s</Text>
      </View>

      <FlatLineChart series1={values} color1={COLORS.primary} height={145} fixedMin={0} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: COLORS.surface,
    borderRadius: SIZES.radius,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    marginBottom: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  titleTexts: {
    flex: 1,
  },
  title: {
    color: COLORS.textMain,
    fontSize: 14,
    fontWeight: '600',
  },
  subtitle: {
    color: COLORS.textMuted,
    fontSize: 11.5,
    marginTop: 1,
  },
  liveVal: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.primary,
  },
});
