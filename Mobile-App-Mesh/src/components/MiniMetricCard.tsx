import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { COLORS, MONO_TEXT, SIZES } from '../constants/theme';

interface MiniMetricCardProps {
  icon: React.ReactNode;
  title: string;
  value: string | number;
  unit: string;
  colorHex?: string;
  mockPoints: number[];
}

export default function MiniMetricCard({
  icon,
  title,
  value,
  unit,
  colorHex = COLORS.primary,
  mockPoints,
}: MiniMetricCardProps) {
  const CHART_WIDTH = 140;
  const CHART_HEIGHT = 22;

  const generatePath = () => {
    if (!mockPoints || mockPoints.length < 2) return '';
    const stepX = CHART_WIDTH / (mockPoints.length - 1);
    return mockPoints.reduce((acc, point, index) => {
      const y = CHART_HEIGHT - (Math.max(0, Math.min(100, point)) / 100) * CHART_HEIGHT;
      const x = index * stepX;
      return index === 0 ? `M ${x} ${y}` : `${acc} L ${x} ${y}`;
    }, '');
  };

  const d = generatePath();

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        {icon}
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
      </View>

      <View style={styles.valueRow}>
        <Text style={[styles.value, MONO_TEXT]} numberOfLines={1}>
          {value}
        </Text>
        <Text style={styles.unit}>{unit}</Text>
      </View>

      <View style={styles.chartContainer}>
        <Svg
          width="100%"
          height={CHART_HEIGHT}
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
          preserveAspectRatio="none"
        >
          <Path
            d={d}
            stroke={colorHex}
            strokeOpacity={0.75}
            strokeWidth={1.5}
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Svg>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.surfaceWell,
    borderRadius: SIZES.wellRadius,
    padding: 10,
    width: '48.5%',
    marginBottom: 8,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginBottom: 6,
  },
  title: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '500',
    flex: 1,
  },
  valueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 4,
    marginBottom: 6,
  },
  value: {
    color: COLORS.textMain,
    fontSize: 17,
    fontWeight: '700',
  },
  unit: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
  chartContainer: {
    width: '100%',
    height: 22,
  },
});
