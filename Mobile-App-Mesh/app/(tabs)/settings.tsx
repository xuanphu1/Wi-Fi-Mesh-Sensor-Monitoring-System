import React from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  Activity,
  Bell,
  Share2,
  Cpu,
  Database,
  Router,
  Monitor,
  Briefcase,
} from 'lucide-react-native';
import { useRouter } from 'expo-router';
import AppHeader from '../../src/components/AppHeader';
import SettingMenuCard from '../../src/components/SettingMenuCard';
import { COLORS } from '../../src/constants/theme';

export default function SettingsScreen() {
  const router = useRouter();

  const sections = [
    {
      label: 'CONNECTION & DEVICES',
      items: [
        {
          title: 'Gateway & Connection',
          subtitle: 'Cloud Server · Local LAN · Direct Gateway Wi-Fi AP',
          icon: <Router size={16} color={COLORS.secondary} />,
          route: '/settings/gateway',
        },
        {
          title: 'Nodes',
          subtitle: 'Manage node names, locations and status',
          icon: <Share2 size={16} color={COLORS.secondary} />,
          route: '/settings/nodes',
        },
        {
          title: 'Ports & Sensors',
          subtitle: 'Map sensor types to node ports and fields',
          icon: <Cpu size={16} color={COLORS.secondary} />,
          route: '/settings/ports',
        },
      ],
    },
    {
      label: 'ALERTS & DATA',
      items: [
        {
          title: 'Sensor Thresholds',
          subtitle: 'Min/max limits for each sensor field',
          icon: <Activity size={16} color={COLORS.secondary} />,
          route: '/settings/thresholds',
        },
        {
          title: 'Alert Preferences',
          subtitle: 'Warning, fault and offline notification rules',
          icon: <Bell size={16} color={COLORS.secondary} />,
          route: '/settings/alerts',
        },
        {
          title: 'Data & History',
          subtitle: 'Refresh rate, retention and export options',
          icon: <Database size={16} color={COLORS.secondary} />,
          route: '/settings/data-history',
        },
      ],
    },
    {
      label: 'PREFERENCES',
      items: [
        {
          title: 'Display',
          subtitle: 'Compact mode and visible telemetry fields',
          icon: <Monitor size={16} color={COLORS.secondary} />,
          route: '/settings/display',
        },
        {
          title: 'Backup & Reset',
          subtitle: 'Export/import configuration and reset',
          icon: <Briefcase size={16} color={COLORS.secondary} />,
          route: '/settings/backup',
        },
      ],
    },
  ];

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <AppHeader title="Settings" subtitle="System & connection configuration" />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {sections.map((section) => (
          <View key={section.label} style={styles.section}>
            <Text style={styles.sectionLabel}>{section.label}</Text>
            {section.items.map((item) => (
              <SettingMenuCard
                key={item.route}
                title={item.title}
                subtitle={item.subtitle}
                icon={item.icon}
                onPress={() => router.push(item.route as any)}
              />
            ))}
          </View>
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  scrollContent: { padding: 16, paddingBottom: 32 },
  section: { marginBottom: 14 },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textMuted,
    letterSpacing: 0.7,
    marginBottom: 8,
  },
});
