import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { Cpu, CloudDownload } from 'lucide-react-native';
import { COLORS, MONO_TEXT, SIZES } from '../constants/theme';

interface FirmwareCardProps {
  title: string;
  version: string;
  releaseTime: string;
  size: string;
  iconColor?: string;
  isLatest?: boolean;
  onDownload?: () => void;
}

export default function FirmwareCard({
  title,
  version,
  releaseTime,
  size,
  isLatest,
  onDownload,
}: FirmwareCardProps) {
  return (
    <TouchableOpacity style={styles.card} activeOpacity={0.7} onPress={onDownload}>
      <View style={styles.content}>
        <View style={styles.iconContainer}>
          <Cpu size={16} color={COLORS.secondary} />
        </View>

        <View style={styles.textContainer}>
          <View style={styles.titleRow}>
            <Text style={styles.title}>{title}</Text>
            {isLatest && (
              <View style={styles.latestBadge}>
                <Text style={styles.latestText}>Latest</Text>
              </View>
            )}
          </View>
          <View style={styles.subtitleRow}>
            <Text style={[styles.subtitle, MONO_TEXT]}>{version}</Text>
            <Text style={styles.dot}>·</Text>
            <Text style={styles.subtitle}>{releaseTime}</Text>
          </View>
        </View>

        <View style={styles.rightAction}>
          <CloudDownload size={18} color={COLORS.primary} />
          <Text style={[styles.sizeText, MONO_TEXT]}>{size}</Text>
        </View>
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: SIZES.radius,
    marginBottom: 8,
    padding: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  iconContainer: {
    width: 34,
    height: 34,
    borderRadius: 8,
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  textContainer: {
    flex: 1,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 3,
  },
  title: {
    color: COLORS.textMain,
    fontSize: 13.5,
    fontWeight: '600',
  },
  latestBadge: {
    backgroundColor: COLORS.successDark,
    borderWidth: 1,
    borderColor: COLORS.successBorder,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 5,
  },
  latestText: {
    color: COLORS.success,
    fontSize: 10,
    fontWeight: '600',
  },
  subtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  subtitle: {
    color: COLORS.textMuted,
    fontSize: 11.5,
  },
  dot: {
    color: COLORS.borderStrong,
    fontSize: 11,
  },
  rightAction: {
    alignItems: 'center',
    paddingLeft: 8,
    gap: 3,
  },
  sizeText: {
    color: COLORS.textMuted,
    fontSize: 10,
  },
});
