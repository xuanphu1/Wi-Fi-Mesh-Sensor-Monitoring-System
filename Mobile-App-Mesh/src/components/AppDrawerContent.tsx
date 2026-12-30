import React from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { usePathname, useRouter } from 'expo-router';
import {
  LayoutGrid,
  Wifi,
  GitBranch,
  Map,
  Activity,
  LineChart,
  AlertTriangle,
  CloudUpload,
  Cpu,
  Settings,
  Zap,
  Info,
  X,
} from 'lucide-react-native';
import { COLORS, TOKENS } from '../constants/theme';
import { useMeshStore } from '../store/useMeshStore';

type DrawerItemDef = {
  key: string;
  label: string;
  route: string;
  matchPaths: string[];
  Icon: React.ComponentType<{ size?: number; color?: string }>;
};

type DrawerSectionDef = {
  title: string;
  items: DrawerItemDef[];
};

/**
 * Exact 4-section / 12-item sidebar menu mirrored from Dashboard-Mesh/src/routes.js
 */
const NAV_SECTIONS: DrawerSectionDef[] = [
  {
    title: 'OPERATIONS',
    items: [
      { key: 'dashboard', label: 'Dashboard', route: '/(tabs)', matchPaths: ['/', '/index'], Icon: LayoutGrid },
      { key: 'gateway', label: 'Gateways', route: '/(tabs)/gateway', matchPaths: ['/gateway'], Icon: Wifi },
      { key: 'nodes', label: 'Mesh Nodes', route: '/(tabs)/nodes', matchPaths: ['/nodes'], Icon: GitBranch },
      { key: 'map', label: 'Mesh Map', route: '/(tabs)/map', matchPaths: ['/map'], Icon: Map },
    ],
  },
  {
    title: 'TELEMETRY',
    items: [
      { key: 'sensors', label: 'Live Sensors', route: '/(tabs)/sensors', matchPaths: ['/sensors'], Icon: Activity },
      { key: 'history', label: 'History & Charts', route: '/(tabs)/history', matchPaths: ['/history'], Icon: LineChart },
      { key: 'alerts', label: 'Alerts', route: '/(tabs)/alerts', matchPaths: ['/alerts'], Icon: AlertTriangle },
    ],
  },
  {
    title: 'FIRMWARE',
    items: [
      { key: 'ota-gateway', label: 'Gateway OTA', route: '/(tabs)/ota-gateway', matchPaths: ['/ota-gateway'], Icon: CloudUpload },
      { key: 'ota-nodes', label: 'Mesh Node OTA', route: '/(tabs)/ota-nodes', matchPaths: ['/ota-nodes', '/firmware'], Icon: Cpu },
    ],
  },
  {
    title: 'SYSTEM',
    items: [
      { key: 'settings', label: 'Settings', route: '/(tabs)/settings', matchPaths: ['/settings'], Icon: Settings },
      { key: 'hardware-pinout', label: 'Hardware Pinout', route: '/(tabs)/hardware-pinout', matchPaths: ['/hardware-pinout'], Icon: Zap },
      { key: 'about', label: 'About', route: '/(tabs)/about', matchPaths: ['/about'], Icon: Info },
    ],
  },
];

interface AppDrawerContentProps {
  navigation: {
    closeDrawer: () => void;
  };
}

export default function AppDrawerContent({ navigation }: AppDrawerContentProps) {
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const router = useRouter();
  const wsStatus = useMeshStore((s) => s.wsStatus);

  const isActive = (item: DrawerItemDef) => {
    if (item.key === 'dashboard') {
      return pathname === '/' || pathname === '/index' || pathname === '/(tabs)';
    }
    return item.matchPaths.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  };

  const handleNavigate = (route: string) => {
    navigation.closeDrawer();
    router.push(route as any);
  };

  const statusColor =
    wsStatus === 'Connected'
      ? COLORS.success
      : wsStatus === 'Connecting'
        ? COLORS.warning
        : COLORS.error;

  return (
    <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      {/* Brand Header (mirrors Web Sidenav) */}
      <View style={styles.brandHeader}>
        <Text style={styles.brandTitle}>MSEMS</Text>
        <TouchableOpacity
          onPress={() => navigation.closeDrawer()}
          style={styles.closeBtn}
          activeOpacity={0.7}
          accessibilityLabel="Close navigation menu"
        >
          <X size={18} color={COLORS.secondary} />
        </TouchableOpacity>
      </View>

      {/* Navigation Sections */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {NAV_SECTIONS.map((section) => (
          <View key={section.title} style={styles.section}>
            <Text style={styles.sectionLabel}>{section.title}</Text>
            {section.items.map((item) => {
              const active = isActive(item);
              const IconComp = item.Icon;
              return (
                <TouchableOpacity
                  key={item.key}
                  style={[styles.navItem, active && styles.navItemActive]}
                  activeOpacity={0.7}
                  onPress={() => handleNavigate(item.route)}
                >
                  <IconComp
                    size={16}
                    color={active ? COLORS.primary : COLORS.secondary}
                  />
                  <Text style={[styles.navText, active && styles.navTextActive]}>
                    {item.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        ))}
      </ScrollView>

      {/* Minimal Version Footer (mirrors Web Sidenav) */}
      <View style={styles.footer}>
        <View style={[styles.footerDot, { backgroundColor: statusColor }]} />
        <Text style={styles.footerText}>ESP32 Mesh-Lite · v2.1</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.shell,
    borderRightWidth: 1,
    borderRightColor: COLORS.borderSubtle,
  },
  brandHeader: {
    height: 56,
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderSubtle,
  },
  brandTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.textMain,
    letterSpacing: 1.4,
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 6,
    justifyContent: 'center',
    alignItems: 'center',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingVertical: 8,
    paddingBottom: 20,
  },
  section: {
    marginBottom: 4,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748B',
    letterSpacing: 0.9,
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 6,
  },
  navItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    marginHorizontal: 10,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  navItemActive: {
    backgroundColor: COLORS.surfaceLight,
    borderColor: COLORS.borderStrong,
  },
  navText: {
    fontSize: 13.5,
    fontWeight: '500',
    color: COLORS.secondary,
  },
  navTextActive: {
    color: COLORS.textMain,
    fontWeight: '600',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 18,
    paddingVertical: 13,
    borderTopWidth: 1,
    borderTopColor: COLORS.borderSubtle,
  },
  footerDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  footerText: {
    fontSize: 11.5,
    color: '#64748B',
    fontFamily: TOKENS.fontMono,
  },
});
