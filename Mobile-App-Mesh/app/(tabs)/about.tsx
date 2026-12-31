import React from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { ChevronRight, Radio } from 'lucide-react-native';
import AppHeader from '../../src/components/AppHeader';
import { COLORS, MONO_TEXT, SIZES } from '../../src/constants/theme';
import { useTr } from '../../src/store/useLanguageStore';

const STACK_SPECS = [
  {
    label: 'Node / Root Firmware',
    value: 'ESP-IDF · ESP-Mesh-Lite · MSBIN v4/v5 Binary Telemetry (up to 10 kHz)',
  },
  {
    label: 'Gateway Bridge',
    value: 'ESP32 + ILI9341 240×320 Live Oscilloscope + 921600 bps UART Bridge',
  },
  {
    label: 'Backend Telemetry Server',
    value: 'Node.js WebSocket Hub + HTTP REST + SQLite Time-Series & OTA BLOB Store',
  },
  {
    label: 'Operations Console',
    value: 'Web (React + MUI v5) & Mobile (React Native / Expo) Dark Industrial Console v2.1',
  },
];

export default function AboutScreen() {
  const router = useRouter();
  const { tr } = useTr();

  const quickLinks = [
    {
      route: '/(tabs)/hardware-pinout',
      title: tr('Hardware Pinout Reference', 'Tra cứu Sơ đồ Pinout'),
      subtitle: tr(
        'Inspect 2×5 IDC headers, power rails, and sensor wiring',
        'Tra cứu chuẩn chân 2×5 IDC, đường nguồn và đấu nối cảm biến'
      ),
    },
    {
      route: '/(tabs)/gateway',
      title: tr('Gateway Station Telemetry', 'Thông số Trạm Gateway'),
      subtitle: tr(
        'Monitor ESP32 Gateway CPU, RAM, RSSI, SD card and RTC sync',
        'Theo dõi CPU, RAM, RSSI, thẻ nhớ SD và đồng bộ RTC Gateway'
      ),
    },
    {
      route: '/(tabs)/ota-gateway',
      title: tr('Gateway & Mesh OTA', 'Cập nhật OTA Gateway & Mesh'),
      subtitle: tr(
        'Distribute ESP-IDF firmware updates over the mesh',
        'Cập nhật firmware ESP-IDF qua mạng Wi-Fi Mesh'
      ),
    },
    {
      route: '/(tabs)/map',
      title: tr('Mesh Topology Map', 'Bản đồ mạng Mesh'),
      subtitle: tr(
        'Inspect gateway, root and child nodes on topology view',
        'Xem sơ đồ kết nối giữa Gateway, Root và các Node con'
      ),
    },
  ];

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <AppHeader
        title={tr('About', 'Giới thiệu')}
        subtitle="MSMS — Mesh Sensor Monitoring System"
      />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* System Overview */}
        <View style={styles.panel}>
          <View style={styles.brandRow}>
            <View style={styles.brandIcon}>
              <Radio size={18} color={COLORS.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.brandTitle}>MSMS — Mesh Sensor Monitoring System</Text>
              <View style={styles.metaRow}>
                <View style={styles.verBadge}>
                  <Text style={[styles.verText, MONO_TEXT]}>Console v2.1</Text>
                </View>
                <Text style={[styles.metaSub, MONO_TEXT]}>ESP32 Wi-Fi Mesh-Lite</Text>
              </View>
            </View>
          </View>

          <Text style={styles.desc}>
            {tr(
              'MSMS is an end-to-end embedded telemetry and fleet management platform built for ESP32 Wi-Fi Mesh-Lite networks. Sensor nodes form a self-healing multi-hop mesh beneath a Root coordinator and forward live environmental telemetry, power status, and runtime diagnostics through an ESP32 Gateway.',
              'MSMS là nền tảng giám sát cảm biến và quản lý mạng ESP32 Wi-Fi Mesh-Lite toàn diện. Các Node cảm biến tự động tạo mạng Mesh nhiều chặng dưới Root và truyền dữ liệu đo trực tiếp, trạng thái nguồn, chẩn đoán lỗi qua ESP32 Gateway.'
            )}
          </Text>

          <View style={styles.signalWell}>
            <Text style={styles.capLabel}>
              {tr('END-TO-END SIGNAL PATH', 'LUỒNG TRUYỀN DỮ LIỆU TOÀN HỆ THỐNG')}
            </Text>
            <Text style={[styles.signalPath, MONO_TEXT]}>
              Sensor Nodes (L1–Ln) → Root Node (L0) → UART / Wi-Fi Gateway → WS/SQLite → Console
            </Text>
          </View>
        </View>

        {/* Operations Shortcuts */}
        <View style={styles.panel}>
          <Text style={styles.sectionTitle}>
            {tr('Operations Shortcuts', 'Truy cập nhanh')}
          </Text>
          <View style={{ gap: 8 }}>
            {quickLinks.map((item) => (
              <TouchableOpacity
                key={item.route}
                style={styles.shortcutCard}
                activeOpacity={0.75}
                onPress={() => router.push(item.route as any)}
              >
                <View style={{ flex: 1 }}>
                  <Text style={styles.shortcutTitle}>{item.title}</Text>
                  <Text style={styles.shortcutSub}>{item.subtitle}</Text>
                </View>
                <ChevronRight size={15} color={COLORS.textMuted} />
              </TouchableOpacity>
            ))}
          </View>
        </View>

        {/* Platform Architecture & Stack */}
        <View style={styles.panel}>
          <Text style={styles.sectionTitle}>
            {tr('Platform Architecture & Stack', 'Kiến trúc hệ thống & Công nghệ')}
          </Text>
          {STACK_SPECS.map((spec, idx) => (
            <View
              key={spec.label}
              style={[styles.specRow, idx > 0 && styles.specDivider]}
            >
              <Text style={styles.specLabel}>{spec.label}</Text>
              <Text style={styles.specValue}>{spec.value}</Text>
            </View>
          ))}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  scrollContent: { padding: 16, paddingBottom: 32, gap: 12 },
  panel: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    padding: 14,
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 12 },
  brandIcon: {
    width: 38,
    height: 38,
    borderRadius: 8,
    backgroundColor: COLORS.primaryTint,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    justifyContent: 'center',
    alignItems: 'center',
  },
  brandTitle: { fontSize: 14.5, fontWeight: '600', color: COLORS.textMain },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 },
  verBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    backgroundColor: COLORS.primaryTint,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
  },
  verText: { fontSize: 10, fontWeight: '700', color: COLORS.primary },
  metaSub: { fontSize: 11, color: COLORS.textMuted },
  desc: { fontSize: 12.5, color: COLORS.secondary, lineHeight: 19, marginBottom: 12 },
  signalWell: {
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    padding: 10,
  },
  capLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.textMuted,
    letterSpacing: 0.6,
    marginBottom: 4,
  },
  signalPath: { fontSize: 11.5, color: COLORS.textMain, lineHeight: 17 },
  sectionTitle: { fontSize: 13.5, fontWeight: '600', color: COLORS.textMain, marginBottom: 10 },
  shortcutCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    padding: 11,
  },
  shortcutTitle: { fontSize: 13, fontWeight: '600', color: COLORS.textMain },
  shortcutSub: { fontSize: 11.5, color: COLORS.textMuted, marginTop: 2 },
  specRow: { paddingVertical: 9 },
  specDivider: { borderTopWidth: 1, borderTopColor: COLORS.borderSubtle },
  specLabel: { fontSize: 11.5, fontWeight: '600', color: COLORS.textMuted, marginBottom: 3 },
  specValue: { fontSize: 12.5, color: COLORS.textMain, lineHeight: 18 },
});
