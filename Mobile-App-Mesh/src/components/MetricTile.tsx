import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import { COLORS, MONO_TEXT, SIZES } from '../constants/theme';

interface MetricTileProps {
  title: string;
  value: string | number;
  detail: string;
  accentColor?: string;
  icon: React.ReactNode;
  onPress?: () => void;
}

export default function MetricTile({ title, value, detail, icon, onPress }: MetricTileProps) {
  return (
    <TouchableOpacity
      style={styles.card}
      activeOpacity={onPress ? 0.75 : 1}
      onPress={onPress}
      disabled={!onPress}
    >
      <View style={styles.topRow}>
        <View style={styles.titleContainer}>
          {icon}
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
        </View>
        {onPress ? <ChevronRight size={14} color={COLORS.textMuted} /> : null}
      </View>

      <Text style={[styles.value, MONO_TEXT]} numberOfLines={1}>
        {value}
      </Text>
      <Text style={styles.detail} numberOfLines={1}>
        {detail}
      </Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: SIZES.radius,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    marginBottom: 10,
    width: '48.5%',
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  titleContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
  },
  title: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  value: {
    color: COLORS.textMain,
    fontSize: 22,
    fontWeight: '700',
    marginBottom: 4,
  },
  detail: {
    color: COLORS.secondary,
    fontSize: 11.5,
  },
});
