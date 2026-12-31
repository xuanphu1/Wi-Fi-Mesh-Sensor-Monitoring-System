import React, { useEffect, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as SecureStore from 'expo-secure-store';
import {
  Activity,
  Bell,
  Share2,
  Cpu,
  Database,
  Router,
  Monitor,
  Briefcase,
  Globe,
  Server,
  Save,
  RotateCcw,
} from 'lucide-react-native';
import { useRouter } from 'expo-router';
import AppHeader from '../../src/components/AppHeader';
import SettingMenuCard from '../../src/components/SettingMenuCard';
import { COLORS, MONO_TEXT, SIZES } from '../../src/constants/theme';
import { useTr } from '../../src/store/useLanguageStore';
import { useMeshStore } from '../../src/store/useMeshStore';
import { useToastStore } from '../../src/store/useToastStore';

const PREFS_KEY = 'msms_console_prefs_v1';

export default function SettingsScreen() {
  const router = useRouter();
  const { lang, setLang, tr } = useTr();
  const serverMetrics = useMeshStore((s) => s.serverMetrics);
  const connectionMode = useMeshStore((s) => s.connectionMode);

  const [staleTimeoutSec, setStaleTimeoutSec] = useState('60');
  const [refreshMs, setRefreshMs] = useState('1000');

  useEffect(() => {
    SecureStore.getItemAsync(PREFS_KEY)
      .then((raw) => {
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (parsed?.staleTimeoutSec) setStaleTimeoutSec(String(parsed.staleTimeoutSec));
        if (parsed?.refreshMs) setRefreshMs(String(parsed.refreshMs));
      })
      .catch(() => {});
  }, []);

  const handleSavePrefs = async () => {
    const t = Math.max(10, Math.min(3600, Math.round(Number(staleTimeoutSec) || 60)));
    const r = Math.max(250, Math.min(10000, Math.round(Number(refreshMs) || 1000)));
    setStaleTimeoutSec(String(t));
    setRefreshMs(String(r));
    try {
      await SecureStore.setItemAsync(
        PREFS_KEY,
        JSON.stringify({ staleTimeoutSec: t, refreshMs: r })
      );
      useToastStore
        .getState()
        .showToast(
          tr('Preferences Saved', 'Đã lưu cấu hình'),
          `Timeout ${t}s · Refresh ${r}ms`,
          'success'
        );
    } catch {
      useToastStore
        .getState()
        .showToast(tr('Save Failed', 'Lưu thất bại'), 'SecureStore error', 'error');
    }
  };

  const handleResetPrefs = async () => {
    setStaleTimeoutSec('60');
    setRefreshMs('1000');
    try {
      await SecureStore.deleteItemAsync(PREFS_KEY);
    } catch {}
    useToastStore
      .getState()
      .showToast(
        tr('Defaults Restored', 'Đã khôi phục mặc định'),
        'Timeout 60s · Refresh 1000ms',
        'info'
      );
  };

  const sections = [
    {
      label: tr('CONNECTION & DEVICES', 'KẾT NỐI & THIẾT BỊ'),
      items: [
        {
          title: tr('Gateway & Connection', 'Gateway & Chế độ kết nối'),
          subtitle: tr(
            'Cloud Server · Local LAN · Direct Gateway Wi-Fi AP',
            'Cloud Server · Mạng LAN · Wi-Fi AP Gateway trực tiếp'
          ),
          icon: <Router size={16} color={COLORS.secondary} />,
          route: '/settings/gateway',
        },
        {
          title: tr('Nodes Management', 'Quản lý các Node'),
          subtitle: tr(
            'Manage node names, locations and status',
            'Đổi tên, vị trí và trạng thái các Node'
          ),
          icon: <Share2 size={16} color={COLORS.secondary} />,
          route: '/settings/nodes',
        },
        {
          title: tr('Ports & Sensors', 'Cổng & Cảm biến'),
          subtitle: tr(
            'Map sensor types to node ports and fields',
            'Ánh xạ loại cảm biến với cổng và trường dữ liệu'
          ),
          icon: <Cpu size={16} color={COLORS.secondary} />,
          route: '/settings/ports',
        },
      ],
    },
    {
      label: tr('ALERTS & DATA', 'CẢNH BÁO & DỮ LIỆU'),
      items: [
        {
          title: tr('Sensor Thresholds', 'Ngưỡng cảnh báo cảm biến'),
          subtitle: tr(
            'Min/max limits for each sensor field',
            'Giới hạn tối thiểu / tối đa từng thông số đo'
          ),
          icon: <Activity size={16} color={COLORS.secondary} />,
          route: '/settings/thresholds',
        },
        {
          title: tr('Alert Preferences', 'Cài đặt thông báo'),
          subtitle: tr(
            'Warning, fault and offline notification rules',
            'Quy tắc cảnh báo lỗi thiết bị và mất kết nối'
          ),
          icon: <Bell size={16} color={COLORS.secondary} />,
          route: '/settings/alerts',
        },
        {
          title: tr('Data & History', 'Dữ liệu & Lịch sử'),
          subtitle: tr(
            'Refresh rate, retention and export options',
            'Tần suất cập nhật, lưu trữ và xuất CSV'
          ),
          icon: <Database size={16} color={COLORS.secondary} />,
          route: '/settings/data-history',
        },
      ],
    },
    {
      label: tr('PREFERENCES', 'TÙY CHỈNH KHÁC'),
      items: [
        {
          title: tr('Display', 'Hiển thị'),
          subtitle: tr(
            'Compact mode and visible telemetry fields',
            'Chế độ gọn và các trường hiển thị'
          ),
          icon: <Monitor size={16} color={COLORS.secondary} />,
          route: '/settings/display',
        },
        {
          title: tr('Backup & Reset', 'Sao lưu & Đặt lại'),
          subtitle: tr(
            'Export/import configuration and reset',
            'Xuất/nhập cấu hình và khôi phục gốc'
          ),
          icon: <Briefcase size={16} color={COLORS.secondary} />,
          route: '/settings/backup',
        },
      ],
    },
  ];

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <AppHeader
        title={tr('Settings', 'Cài đặt hệ thống')}
        subtitle={tr('Language, connection & console config', 'Ngôn ngữ, kết nối & cấu hình hệ thống')}
      />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* Interface Language (Parity with Web SystemSettings) */}
        <View style={styles.panel}>
          <View style={styles.panelHead}>
            <Globe size={15} color={COLORS.secondary} />
            <Text style={styles.panelTitle}>
              {tr('Interface Language', 'Ngôn ngữ giao diện')}
            </Text>
          </View>
          <Text style={styles.panelSub}>
            {tr(
              'Applies immediately across all menus, charts, pinouts and controls.',
              'Áp dụng ngay cho toàn bộ menu, biểu đồ, sơ đồ chân và bảng điều khiển.'
            )}
          </Text>
          <View style={styles.langRow}>
            {(
              [
                { code: 'vi', label: 'Tiếng Việt (VI)' },
                { code: 'en', label: 'English (EN)' },
              ] as const
            ).map((opt) => {
              const active = lang === opt.code;
              return (
                <TouchableOpacity
                  key={opt.code}
                  style={[styles.langBtn, active && styles.langBtnActive]}
                  activeOpacity={0.75}
                  onPress={() => void setLang(opt.code)}
                >
                  <Text style={[styles.langBtnText, active && styles.langBtnTextActive]}>
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

        {/* Console Preferences (Parity with Web SystemSettings) */}
        <View style={styles.panel}>
          <View style={styles.panelHead}>
            <Monitor size={15} color={COLORS.secondary} />
            <Text style={styles.panelTitle}>
              {tr('Console Preferences', 'Tùy chọn bảng điều khiển')}
            </Text>
          </View>
          <View style={styles.inputRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.inputLabel}>
                {tr('NODE STALE TIMEOUT (s)', 'THỜI GIAN MẤT NODE (giây)')}
              </Text>
              <TextInput
                style={[styles.input, MONO_TEXT]}
                keyboardType="numeric"
                value={staleTimeoutSec}
                onChangeText={setStaleTimeoutSec}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.inputLabel}>
                {tr('UI REFRESH (ms)', 'CHU KỲ LÀM MỚI (ms)')}
              </Text>
              <TextInput
                style={[styles.input, MONO_TEXT]}
                keyboardType="numeric"
                value={refreshMs}
                onChangeText={setRefreshMs}
              />
            </View>
          </View>
          <View style={styles.prefBtns}>
            <TouchableOpacity style={styles.primaryBtn} activeOpacity={0.75} onPress={handleSavePrefs}>
              <Save size={14} color="#0B0F17" />
              <Text style={styles.primaryBtnText}>{tr('Save', 'Lưu cài đặt')}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.secondaryBtn} activeOpacity={0.75} onPress={handleResetPrefs}>
              <RotateCcw size={14} color={COLORS.secondary} />
              <Text style={styles.secondaryBtnText}>{tr('Reset', 'Mặc định')}</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Server Host Metrics Summary (Parity with Web SystemSettings) */}
        <TouchableOpacity
          style={styles.panel}
          activeOpacity={0.75}
          onPress={() => router.push('/(tabs)/server' as any)}
        >
          <View style={styles.panelHead}>
            <Server size={15} color={COLORS.secondary} />
            <Text style={styles.panelTitle}>
              {tr('Backend Server Telemetry', 'Tài nguyên Server Backend')}
            </Text>
          </View>
          {connectionMode === 'gateway_ap' ? (
            <Text style={styles.panelSub}>
              {tr(
                'Running in Direct Gateway AP mode (no backend server required).',
                'Đang chạy chế độ Gateway AP trực tiếp (không cần máy chủ backend).'
              )}
            </Text>
          ) : serverMetrics ? (
            <View style={styles.metricsRow}>
              <View style={styles.metricCell}>
                <Text style={styles.metricCap}>CPU</Text>
                <Text style={[styles.metricVal, MONO_TEXT]}>
                  {serverMetrics.cpuLoadPercent?.toFixed(1)}%
                </Text>
              </View>
              <View style={styles.metricCell}>
                <Text style={styles.metricCap}>RAM</Text>
                <Text style={[styles.metricVal, MONO_TEXT]}>
                  {serverMetrics.ramUsedPercent?.toFixed(1)}%
                </Text>
              </View>
              <View style={styles.metricCell}>
                <Text style={styles.metricCap}>{tr('TEMP', 'NHIỆT')}</Text>
                <Text style={[styles.metricVal, MONO_TEXT]}>
                  {serverMetrics.chipTempC?.toFixed(1)}°C
                </Text>
              </View>
            </View>
          ) : (
            <Text style={styles.panelSub}>
              {tr(
                'Tap to open full Server Monitor chart & hardware details.',
                'Chạm để mở biểu đồ chi tiết CPU/RAM của Server.'
              )}
            </Text>
          )}
        </TouchableOpacity>

        {/* Sub-Settings Menu Sections */}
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
  scrollContent: { padding: 16, paddingBottom: 32, gap: 12 },
  panel: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    padding: 14,
  },
  panelHead: { flexDirection: 'row', alignItems: 'center', gap: 7, marginBottom: 6 },
  panelTitle: { fontSize: 13.5, fontWeight: '600', color: COLORS.textMain },
  panelSub: { fontSize: 12, color: COLORS.textMuted, lineHeight: 17, marginBottom: 10 },
  langRow: { flexDirection: 'row', gap: 8 },
  langBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    alignItems: 'center',
  },
  langBtnActive: {
    backgroundColor: COLORS.primaryTint,
    borderColor: COLORS.primaryBorder,
  },
  langBtnText: { fontSize: 12.5, fontWeight: '600', color: COLORS.secondary },
  langBtnTextActive: { color: COLORS.primary },
  inputRow: { flexDirection: 'row', gap: 10, marginTop: 6, marginBottom: 10 },
  inputLabel: {
    fontSize: 10,
    fontWeight: '600',
    color: COLORS.textMuted,
    letterSpacing: 0.5,
    marginBottom: 5,
  },
  input: {
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderInput,
    borderRadius: SIZES.wellRadius,
    paddingHorizontal: 10,
    height: 38,
    color: COLORS.textMain,
    fontSize: 13,
  },
  prefBtns: { flexDirection: 'row', gap: 8 },
  primaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: COLORS.primary,
    paddingVertical: 9,
    borderRadius: 8,
  },
  primaryBtnText: { fontSize: 12.5, fontWeight: '700', color: '#0B0F17' },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: COLORS.surfaceLight,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 8,
  },
  secondaryBtnText: { fontSize: 12.5, fontWeight: '600', color: COLORS.secondary },
  metricsRow: { flexDirection: 'row', gap: 8, marginTop: 6 },
  metricCell: {
    flex: 1,
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    padding: 9,
  },
  metricCap: { fontSize: 10, color: COLORS.textMuted, fontWeight: '600', marginBottom: 2 },
  metricVal: { fontSize: 14, fontWeight: '700', color: COLORS.textMain },
  section: { marginTop: 4 },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textMuted,
    letterSpacing: 0.7,
    marginBottom: 8,
  },
});
