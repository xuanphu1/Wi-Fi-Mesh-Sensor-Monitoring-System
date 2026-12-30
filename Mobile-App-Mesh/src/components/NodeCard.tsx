import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { Wifi, ChevronRight } from 'lucide-react-native';
import { COLORS, MONO_TEXT, SIZES } from '../constants/theme';

interface NodeCardProps {
  name: string;
  boardType: string;
  ip: string;
  rssi: string;
  status: 'Online' | 'Offline';
  isMain?: boolean;
  colorHex?: string;
  onPress?: () => void;
}

export default function NodeCard({
  name,
  boardType,
  ip,
  rssi,
  status,
  isMain,
  onPress,
}: NodeCardProps) {
  const isOnline = status === 'Online';
  const statusColor = isOnline ? COLORS.success : COLORS.error;
  const statusBg = isOnline ? COLORS.successDark : COLORS.errorDark;
  const statusBorder = isOnline ? COLORS.successBorder : COLORS.errorBorder;

  return (
    <TouchableOpacity
      style={styles.card}
      activeOpacity={onPress ? 0.75 : 1}
      onPress={onPress}
      disabled={!onPress}
    >
      <View style={styles.content}>
        <View style={[styles.statusDot, { backgroundColor: statusColor }]} />

        <View style={styles.detailsContainer}>
          <View style={styles.nameRow}>
            <Text style={styles.name} numberOfLines={1}>
              {name}
            </Text>
            {isMain && (
              <View style={styles.mainBadge}>
                <Text style={styles.mainBadgeText}>ROOT</Text>
              </View>
            )}
          </View>
          <Text style={styles.boardType}>{boardType}</Text>
          <View style={styles.networkRow}>
            <Wifi size={11} color={COLORS.textMuted} />
            <Text style={[styles.ipText, MONO_TEXT]}>{ip}</Text>
          </View>
        </View>

        <View style={styles.rightContainer}>
          <View
            style={[
              styles.statusBadge,
              { borderColor: statusBorder, backgroundColor: statusBg },
            ]}
          >
            <Text style={[styles.statusText, { color: statusColor }]}>{status}</Text>
          </View>
          <Text style={[styles.rssiText, MONO_TEXT]}>{isOnline ? rssi : '--'}</Text>
        </View>

        {onPress ? <ChevronRight size={16} color={COLORS.textMuted} /> : null}
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: SIZES.radius,
    marginBottom: 10,
    padding: 13,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  detailsContainer: {
    flex: 1,
    minWidth: 0,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 2,
  },
  name: {
    color: COLORS.textMain,
    fontSize: 14,
    fontWeight: '600',
  },
  mainBadge: {
    backgroundColor: COLORS.primaryTint,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
  },
  mainBadgeText: {
    color: COLORS.primary,
    fontSize: 9.5,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  boardType: {
    color: COLORS.textMuted,
    fontSize: 11.5,
    marginBottom: 4,
  },
  networkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  ipText: {
    color: COLORS.secondary,
    fontSize: 11.5,
  },
  rightContainer: {
    alignItems: 'flex-end',
    gap: 6,
  },
  statusBadge: {
    borderWidth: 1,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  statusText: {
    fontSize: 10.5,
    fontWeight: '600',
  },
  rssiText: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
});
