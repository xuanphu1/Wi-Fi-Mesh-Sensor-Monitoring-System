import React from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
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
} from 'lucide-react-native';
import AppHeader from '../../src/components/AppHeader';
import GlassCard from '../../src/components/GlassCard';
import { COLORS, MONO_TEXT, SIZES } from '../../src/constants/theme';

const MODULES = [
  { Icon: LayoutGrid, title: 'Dashboard', desc: 'Tổng quan trạng thái mạng Mesh, số Node, cảm biến và lưu lượng WebSocket.' },
  { Icon: Wifi, title: 'Gateways', desc: 'Giám sát phần cứng Gateway (CPU, RAM, pin, Wi-Fi RSSI, thẻ SD, uptime).' },
  { Icon: GitBranch, title: 'Mesh Nodes', desc: 'Danh sách các Node ESP32 trong mạng Mesh, tầng hop và trạng thái Online/Offline.' },
  { Icon: Map, title: 'Mesh Map', desc: 'Sơ đồ cấu trúc mạng Gateway → Root → các lớp Node theo thời gian thực.' },
  { Icon: Activity, title: 'Live Sensors', desc: 'Theo dõi thông số cảm biến thời gian thực từng Node/Port.' },
  { Icon: LineChart, title: 'History & Charts', desc: 'Truy vấn dữ liệu lịch sử, biểu đồ thống kê Min/Max/Avg và xuất CSV.' },
  { Icon: AlertTriangle, title: 'Alerts', desc: 'Tổng hợp cảnh báo mất kết nối, lỗi thẻ SD và mã lỗi runtime từ Node.' },
  { Icon: CloudUpload, title: 'Gateway OTA', desc: 'Kiểm tra phiên bản và cập nhật firmware OTA cho ESP32 Gateway.' },
  { Icon: Cpu, title: 'Mesh Node OTA', desc: 'Quản lý phiên bản firmware các Node và phát lệnh cập nhật OTA qua Mesh.' },
  { Icon: Settings, title: 'Settings', desc: 'Cấu hình 3 chế độ kết nối (Cloud / Local LAN / Gateway AP) và ngưỡng cảnh báo.' },
  { Icon: Zap, title: 'Hardware Pinout', desc: 'Tra cứu sơ đồ chân PCB cho MSEMS-Node và Gateway-Mesh.' },
];

export default function AboutScreen() {
  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <AppHeader title="About" subtitle="MSEMS · ESP32 Mesh-Lite v2.1" />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        <GlassCard style={styles.card}>
          <Text style={styles.sectionLabel}>PROJECT INFO</Text>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>Hệ thống</Text>
            <Text style={styles.infoValue}>Wi-Fi Mesh Sensor Monitoring System (MSEMS)</Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>Kiến trúc</Text>
            <Text style={[styles.infoValue, MONO_TEXT]}>ESP32 Mesh-Lite · MSBIN · WebSocket · SQLite</Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>Nhóm</Text>
            <Text style={styles.infoValue}>Hồ Xuân Phú · Hồ Quang Quân</Text>
          </View>
        </GlassCard>

        <GlassCard style={styles.card}>
          <Text style={styles.sectionLabel}>MODULES (SYNCED WITH WEB)</Text>
          {MODULES.map(({ Icon, title, desc }) => (
            <View key={title} style={styles.moduleRow}>
              <Icon size={15} color={COLORS.secondary} style={{ marginTop: 2 }} />
              <View style={{ flex: 1 }}>
                <Text style={styles.moduleTitle}>{title}</Text>
                <Text style={styles.moduleDesc}>{desc}</Text>
              </View>
            </View>
          ))}
        </GlassCard>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  scrollContent: { padding: 16, paddingBottom: 32, gap: 12 },
  card: { padding: 14 },
  sectionLabel: {
    fontSize: 10.5,
    fontWeight: '700',
    color: COLORS.textMuted,
    letterSpacing: 0.7,
    marginBottom: 10,
  },
  infoRow: {
    flexDirection: 'row',
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderSubtle,
  },
  infoLabel: { width: 84, fontSize: 12.5, color: COLORS.textMuted, fontWeight: '600' },
  infoValue: { flex: 1, fontSize: 12.5, color: COLORS.textMain, lineHeight: 18 },
  moduleRow: {
    flexDirection: 'row',
    gap: 10,
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderSubtle,
  },
  moduleTitle: { fontSize: 13.5, fontWeight: '600', color: COLORS.textMain, marginBottom: 2 },
  moduleDesc: { fontSize: 12, color: COLORS.textMuted, lineHeight: 17 },
});
