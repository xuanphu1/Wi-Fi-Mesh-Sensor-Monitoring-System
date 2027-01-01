import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { useNavigation } from 'expo-router';
import { Menu } from 'lucide-react-native';
import { COLORS, TOKENS } from '../constants/theme';
import { useLanguageStore } from '../store/useLanguageStore';
import { useMeshStore } from '../store/useMeshStore';
import GatewaySelectorBar from './GatewaySelectorBar';

interface AppHeaderProps {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
  showConnectionDot?: boolean;
  showGatewaySelector?: boolean;
}

export default function AppHeader({
  title,
  subtitle,
  right,
  showConnectionDot = true,
  showGatewaySelector = true,
}: AppHeaderProps) {
  const navigation = useNavigation();
  const wsStatus = useMeshStore((s) => s.wsStatus);
  const gatewaysCount = useMeshStore((s) => s.gatewaysList.length);
  const lang = useLanguageStore((s) => s.lang);
  const toggleLang = useLanguageStore((s) => s.toggleLang);

  const dotColor =
    wsStatus === 'Connected'
      ? COLORS.success
      : wsStatus === 'Connecting'
        ? COLORS.warning
        : COLORS.error;

  const openDrawer = () => {
    navigation.dispatch({ type: 'OPEN_DRAWER' } as any);
  };

  const hasGwBar = showGatewaySelector && gatewaysCount > 0;

  return (
    <View>
      <View style={[styles.bar, hasGwBar && styles.barNoBorder]}>
        <View style={styles.left}>
          <TouchableOpacity
            onPress={openDrawer}
            style={styles.menuBtn}
            activeOpacity={0.7}
            accessibilityLabel="Open navigation menu"
          >
            <Menu size={18} color={COLORS.secondary} />
          </TouchableOpacity>
          <View style={styles.titleWrap}>
            <Text style={styles.title} numberOfLines={1}>
              {title}
            </Text>
            {subtitle ? (
              <Text style={styles.subtitle} numberOfLines={1}>
                {subtitle}
              </Text>
            ) : null}
          </View>
        </View>

        <View style={styles.right}>
          <TouchableOpacity
            onPress={() => void toggleLang()}
            style={styles.langBtn}
            activeOpacity={0.7}
            accessibilityLabel="Toggle language"
          >
            <Text style={styles.langText}>{lang === 'vi' ? 'VI' : 'EN'}</Text>
          </TouchableOpacity>
          {showConnectionDot && (
            <View style={styles.connPill}>
              <View style={[styles.dot, { backgroundColor: dotColor }]} />
              <Text style={[styles.connText, { color: dotColor }]}>
                {wsStatus === 'Connected' ? 'LIVE' : wsStatus === 'Connecting' ? 'SYNC' : 'OFF'}
              </Text>
            </View>
          )}
          {right}
        </View>
      </View>
      {hasGwBar ? <GatewaySelectorBar /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: COLORS.shell,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderSubtle,
    paddingHorizontal: 14,
    height: 54,
  },
  barNoBorder: {
    borderBottomWidth: 0,
  },
  left: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    minWidth: 0,
    gap: 10,
  },
  menuBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    justifyContent: 'center',
    alignItems: 'center',
  },
  titleWrap: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    fontSize: 16,
    fontWeight: '600',
    color: COLORS.textMain,
    letterSpacing: -0.2,
  },
  subtitle: {
    fontSize: 11,
    color: COLORS.textMuted,
    marginTop: 1,
  },
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginLeft: 8,
  },
  langBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  langText: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.secondary,
    fontFamily: TOKENS.fontMono,
    letterSpacing: 0.4,
  },
  connPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  connText: {
    fontSize: 10,
    fontWeight: '700',
    fontFamily: TOKENS.fontMono,
    letterSpacing: 0.5,
  },
});
