import React from 'react';
import { View, Text, StyleSheet, Dimensions } from 'react-native';
import { LineChart } from 'react-native-gifted-charts';
import { TrendingUp } from 'lucide-react-native';
import { COLORS, SIZES } from '../constants/theme';
import { useMeshStore } from '../store/useMeshStore';

export default function SystemChart() {
  const throughputSeries = useMeshStore((s) => s.throughputSeries);
  const chartData = throughputSeries.length > 1 ? throughputSeries : [{ value: 0 }, { value: 0 }];

  const screenWidth = Dimensions.get('window').width;
  const chartWidth = Math.max(220, screenWidth - 96);
  const chartSpacing = chartWidth / Math.max(1, chartData.length - 1);

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <TrendingUp size={15} color={COLORS.secondary} />
        <View style={styles.titleTexts}>
          <Text style={styles.title}>WebSocket Throughput</Text>
          <Text style={styles.subtitle}>Bytes/s telemetry stream</Text>
        </View>
      </View>

      <View style={styles.chartWell}>
        <LineChart
          data={chartData}
          width={chartWidth}
          height={150}
          thickness={2}
          color={COLORS.primary}
          hideDataPoints
          startFillColor={COLORS.primary}
          endFillColor={COLORS.primary}
          startOpacity={0.16}
          endOpacity={0.0}
          yAxisColor={COLORS.borderSubtle}
          xAxisColor={COLORS.borderSubtle}
          yAxisTextStyle={{ color: COLORS.textMuted, fontSize: 10 }}
          rulesColor={COLORS.borderSubtle}
          rulesType="dashed"
          noOfSections={4}
          areaChart
          initialSpacing={0}
          spacing={chartSpacing}
          yAxisLabelWidth={36}
        />
      </View>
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
    gap: 8,
    marginBottom: 12,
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
  chartWell: {
    backgroundColor: COLORS.surfaceWell,
    borderRadius: SIZES.wellRadius,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    paddingVertical: 10,
    paddingHorizontal: 6,
    overflow: 'hidden',
  },
});
