import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  Cloud,
  Radio,
  RefreshCw,
  Router,
  Save,
  Server,
  Wifi,
  Zap,
} from 'lucide-react-native';

import { COLORS, SIZES } from '@/constants/theme';
import { saveConnectionSettings } from '@/services/api';
import {
  DEFAULT_GATEWAY_AP_WS_URL,
  DEFAULT_LOCAL_PORT,
  DEFAULT_SERVER_WS_URL,
  getModeLabel,
  normalizeLocalHost,
  normalizeLocalPort,
  probeConnection,
  resolveConnectionEndpoints,
  validateWebSocketUrl,
} from '@/services/connectionConfig';
import { useMeshStore } from '@/store/useMeshStore';
import { useToastStore } from '@/store/useToastStore';
import type { ConnectionConfig, ConnectionMode } from '@/types/mesh';

const MODE_OPTIONS: Array<{
  mode: ConnectionMode;
  badge: string;
  title: string;
  subtitle: string;
  accent: string;
}> = [
  {
    mode: 'server',
    badge: '1',
    title: 'Server (Cloud)',
    subtitle: 'Kết nối qua Cloud Server có Internet (đầy đủ History, OTA, SQLite)',
    accent: COLORS.primary,
  },
  {
    mode: 'local',
    badge: '2',
    title: 'Mạng Local (LAN)',
    subtitle: 'Kết nối vào Node.js Server chạy trên Laptop/PC cùng mạng nội bộ (:9090)',
    accent: COLORS.primary,
  },
  {
    mode: 'gateway_ap',
    badge: '3',
    title: 'Gateway Wi-Fi AP (Trực tiếp)',
    subtitle: 'Điện thoại nối thẳng Wi-Fi ESP32 Gateway (192.168.4.1) — không cần Internet/PC',
    accent: COLORS.success,
  },
];

export default function GatewayConnectionSettingsScreen() {
  const router = useRouter();
  const storeConfig = useMeshStore((s) => s.connectionConfig);
  const activeMode = useMeshStore((s) => s.connectionMode);
  const activeWsUrl = useMeshStore((s) => s.wsUrl);
  const wsStatus = useMeshStore((s) => s.wsStatus);
  const wsLastError = useMeshStore((s) => s.wsLastError);
  const lastRxAt = useMeshStore((s) => s.lastRxAt);
  const gateway = useMeshStore((s) => s.gateway);
  const triggerReconnect = useMeshStore((s) => s.triggerReconnect);

  const [draftMode, setDraftMode] = useState<ConnectionMode>(storeConfig.mode);
  const [serverWsUrl, setServerWsUrl] = useState(storeConfig.serverWsUrl);
  const [localHost, setLocalHost] = useState(storeConfig.localHost);
  const [localPort, setLocalPort] = useState(storeConfig.localPort);
  const [gatewayApWsUrl, setGatewayApWsUrl] = useState(storeConfig.gatewayApWsUrl);
  const [saving, setSaving] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    setDraftMode(storeConfig.mode);
    setServerWsUrl(storeConfig.serverWsUrl);
    setLocalHost(storeConfig.localHost);
    setLocalPort(storeConfig.localPort);
    setGatewayApWsUrl(storeConfig.gatewayApWsUrl);
  }, [storeConfig]);

  const draftConfig: ConnectionConfig = useMemo(
    () => ({
      mode: draftMode,
      serverWsUrl,
      localHost,
      localPort,
      gatewayApWsUrl,
      recentLocalHosts: storeConfig.recentLocalHosts,
    }),
    [draftMode, serverWsUrl, localHost, localPort, gatewayApWsUrl, storeConfig.recentLocalHosts]
  );

  const previewEndpoints = useMemo(
    () => resolveConnectionEndpoints(draftConfig),
    [draftConfig]
  );

  const validateDraft = (): string | null => {
    if (draftMode === 'server') {
      const check = validateWebSocketUrl(serverWsUrl);
      if (!check.valid) return check.error || 'URL Cloud Server không hợp lệ';
    } else if (draftMode === 'local') {
      const host = normalizeLocalHost(localHost);
      if (!host) return 'Vui lòng nhập địa chỉ IP hoặc hostname của máy chạy Local Server';
      const pNum = Number(localPort);
      if (!Number.isFinite(pNum) || pNum < 1 || pNum > 65535) {
        return 'Cổng Local Server không hợp lệ (1–65535, mặc định 9090)';
      }
    } else if (draftMode === 'gateway_ap') {
      const check = validateWebSocketUrl(gatewayApWsUrl);
      if (!check.valid) return check.error || 'URL Gateway AP WebSocket không hợp lệ';
    }
    return null;
  };

  const handleApply = async () => {
    const errMsg = validateDraft();
    if (errMsg) {
      useToastStore.getState().showToast('Cấu hình chưa hợp lệ', errMsg, 'error');
      return;
    }

    setSaving(true);
    setProbeResult(null);
    try {
      const modeChanged = draftMode !== activeMode;
      const { endpoints } = await saveConnectionSettings(draftConfig, {
        clearData: modeChanged,
      });
      useToastStore.getState().showToast(
        'Đã áp dụng kết nối',
        `${endpoints.label}\n${endpoints.wsUrl}`,
        'success'
      );
    } catch (err: any) {
      useToastStore
        .getState()
        .showToast('Lỗi lưu cấu hình', err?.message || 'Không thể lưu cấu hình', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleProbe = async () => {
    const errMsg = validateDraft();
    if (errMsg) {
      setProbeResult({ ok: false, message: errMsg });
      return;
    }
    setProbing(true);
    setProbeResult(null);
    try {
      const res = await probeConnection(draftConfig, 4500);
      setProbeResult({ ok: res.ok, message: res.message });
    } finally {
      setProbing(false);
    }
  };

  const handleReconnect = () => {
    triggerReconnect();
    useToastStore
      .getState()
      .showToast('Đang kết nối lại', `${getModeLabel(activeMode)} • ${activeWsUrl}`, 'info');
  };

  const statusColor =
    wsStatus === 'Connected'
      ? COLORS.success
      : wsStatus === 'Connecting'
        ? COLORS.warning
        : COLORS.error;

  const statusBg =
    wsStatus === 'Connected'
      ? COLORS.successDark
      : wsStatus === 'Connecting'
        ? COLORS.warningDark
        : COLORS.errorDark;

  const lastRxText = lastRxAt ? new Date(lastRxAt).toLocaleTimeString() : 'Chưa có dữ liệu';

  return (
    <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
      {/* Top Header */}
      <View style={styles.header}>
        <TouchableOpacity style={styles.backBtn} onPress={() => router.back()}>
          <ChevronLeft size={22} color={COLORS.textMain} />
        </TouchableOpacity>
        <View style={styles.headerTextWrap}>
          <Text style={styles.headerTitle}>Kết nối Gateway & Server</Text>
          <Text style={styles.headerSubtitle}>
            Chuyển đổi 3 chế độ: Cloud • Local LAN • Gateway Wi-Fi AP
          </Text>
        </View>
      </View>

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {/* Live Status Summary Card */}
          <View style={styles.statusCard}>
            <View style={styles.statusTopRow}>
              <View style={styles.statusTitleRow}>
                <Router size={18} color={COLORS.primary} />
                <Text style={styles.statusCardTitle}>Trạng thái hiện tại</Text>
              </View>
              <View style={[styles.statusPill, { backgroundColor: statusBg }]}>
                <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
                <Text style={[styles.statusPillText, { color: statusColor }]}>{wsStatus}</Text>
              </View>
            </View>

            <View style={styles.metaGrid}>
              <View style={styles.metaRow}>
                <Text style={styles.metaLabel}>Chế độ đang chạy</Text>
                <Text style={styles.metaValue}>{getModeLabel(activeMode)}</Text>
              </View>
              <View style={styles.metaRow}>
                <Text style={styles.metaLabel}>Đích WebSocket</Text>
                <Text style={[styles.metaValue, styles.monoText]} numberOfLines={1}>
                  {activeWsUrl}
                </Text>
              </View>
              <View style={styles.metaRow}>
                <Text style={styles.metaLabel}>Gói nhận gần nhất</Text>
                <Text style={styles.metaValue}>{lastRxText}</Text>
              </View>
              {gateway?.gw_id ? (
                <View style={styles.metaRow}>
                  <Text style={styles.metaLabel}>Gateway đang kết nối</Text>
                  <Text style={[styles.metaValue, { color: COLORS.success }]}>
                    {gateway.gw_id} {gateway.firmware_version ? `(v${gateway.firmware_version})` : ''}
                  </Text>
                </View>
              ) : null}
            </View>

            {wsLastError && wsStatus !== 'Connected' ? (
              <View style={styles.errorBanner}>
                <AlertCircle size={15} color={COLORS.error} />
                <Text style={styles.errorBannerText}>{wsLastError}</Text>
              </View>
            ) : null}
          </View>

          {/* 3-Mode Selector */}
          <Text style={styles.sectionHeading}>Chọn chế độ kết nối</Text>
          <View style={styles.modeList}>
            {MODE_OPTIONS.map((opt) => {
              const selected = draftMode === opt.mode;
              const Icon =
                opt.mode === 'server' ? Cloud : opt.mode === 'local' ? Server : Wifi;
              return (
                <TouchableOpacity
                  key={opt.mode}
                  activeOpacity={0.8}
                  onPress={() => {
                    setDraftMode(opt.mode);
                    setProbeResult(null);
                  }}
                  style={[
                    styles.modeCard,
                    selected && {
                      borderColor: opt.accent,
                      backgroundColor: 'rgba(0, 117, 255, 0.12)',
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.modeIconBox,
                      { backgroundColor: selected ? `${opt.accent}28` : COLORS.surfaceLight },
                    ]}
                  >
                    <Icon size={20} color={selected ? opt.accent : COLORS.secondary} />
                  </View>
                  <View style={styles.modeCardBody}>
                    <View style={styles.modeTitleRow}>
                      <Text style={styles.modeTitle}>
                        {opt.badge}. {opt.title}
                      </Text>
                      {activeMode === opt.mode ? (
                        <View style={styles.activeTag}>
                          <Text style={styles.activeTagText}>Đang dùng</Text>
                        </View>
                      ) : null}
                    </View>
                    <Text style={styles.modeSubtitle}>{opt.subtitle}</Text>
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>

          {/* Mode-specific Configuration Card */}
          <View style={styles.formCard}>
            {draftMode === 'server' ? (
              <>
                <View style={styles.formHeaderRow}>
                  <Text style={styles.formTitle}>Cấu hình Cloud Server</Text>
                  <TouchableOpacity
                    onPress={() => setServerWsUrl(DEFAULT_SERVER_WS_URL)}
                    style={styles.resetChip}
                  >
                    <Text style={styles.resetChipText}>Mặc định</Text>
                  </TouchableOpacity>
                </View>
                <Text style={styles.inputLabel}>Địa chỉ WebSocket (wss:// hoặc ws://)</Text>
                <TextInput
                  value={serverWsUrl}
                  onChangeText={setServerWsUrl}
                  placeholder={DEFAULT_SERVER_WS_URL}
                  placeholderTextColor={COLORS.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={styles.input}
                />
                <Text style={styles.helperText}>
                  HTTP API tự động suy ra: {previewEndpoints.apiBaseUrl}
                </Text>
              </>
            ) : null}

            {draftMode === 'local' ? (
              <>
                <View style={styles.formHeaderRow}>
                  <Text style={styles.formTitle}>Cấu hình Local Server (LAN)</Text>
                  <TouchableOpacity
                    onPress={() => setLocalPort(DEFAULT_LOCAL_PORT)}
                    style={styles.resetChip}
                  >
                    <Text style={styles.resetChipText}>Port 9090</Text>
                  </TouchableOpacity>
                </View>

                <View style={styles.rowInputs}>
                  <View style={{ flex: 2 }}>
                    <Text style={styles.inputLabel}>IP / Host máy chủ LAN</Text>
                    <TextInput
                      value={localHost}
                      onChangeText={setLocalHost}
                      placeholder="10.42.0.1 hoặc 192.168.1.100"
                      placeholderTextColor={COLORS.textMuted}
                      autoCapitalize="none"
                      autoCorrect={false}
                      style={styles.input}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.inputLabel}>Cổng</Text>
                    <TextInput
                      value={localPort}
                      onChangeText={(t) => setLocalPort(t.replace(/[^\d]/g, ''))}
                      placeholder="9090"
                      placeholderTextColor={COLORS.textMuted}
                      keyboardType="number-pad"
                      style={styles.input}
                    />
                  </View>
                </View>

                {storeConfig.recentLocalHosts.length > 0 ? (
                  <View style={styles.recentWrap}>
                    <Text style={styles.recentLabel}>IP gần đây:</Text>
                    <View style={styles.recentRow}>
                      {storeConfig.recentLocalHosts.map((host) => (
                        <TouchableOpacity
                          key={host}
                          style={styles.recentChip}
                          onPress={() => setLocalHost(host)}
                        >
                          <Text style={styles.recentChipText}>{host}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  </View>
                ) : null}

                <Text style={styles.helperText}>
                  WS: {previewEndpoints.wsUrl} {'\n'}API: {previewEndpoints.apiBaseUrl}
                </Text>
              </>
            ) : null}

            {draftMode === 'gateway_ap' ? (
              <>
                <View style={styles.formHeaderRow}>
                  <Text style={styles.formTitle}>Kết nối trực tiếp Wi-Fi AP Gateway</Text>
                  <TouchableOpacity
                    onPress={() => setGatewayApWsUrl(DEFAULT_GATEWAY_AP_WS_URL)}
                    style={styles.resetChip}
                  >
                    <Text style={styles.resetChipText}>192.168.4.1</Text>
                  </TouchableOpacity>
                </View>

                <Text style={styles.inputLabel}>Địa chỉ WebSocket ESP32 SoftAP</Text>
                <TextInput
                  value={gatewayApWsUrl}
                  onChangeText={setGatewayApWsUrl}
                  placeholder={DEFAULT_GATEWAY_AP_WS_URL}
                  placeholderTextColor={COLORS.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={styles.input}
                />

                <View style={styles.guideBox}>
                  <View style={styles.guideHeader}>
                    <Radio size={15} color={COLORS.success} />
                    <Text style={styles.guideTitle}>Hướng dẫn kết nối nhanh ngoài thực địa</Text>
                  </View>
                  <Text style={styles.guideStep}>
                    1. Vào Cài đặt Wi-Fi điện thoại → nối vào mạng SoftAP do ESP32 Gateway phát (IP
                    cấp 192.168.4.x).
                  </Text>
                  <Text style={styles.guideStep}>
                    2. Nếu Android/iOS báo “Không có Internet”, chọn “Giữ kết nối Wi-Fi” (hoặc tắt
                    tạm 4G/Dữ liệu di động).
                  </Text>
                  <Text style={styles.guideStep}>
                    3. Bấm “Áp dụng & Kết nối”. App sẽ tự giải mã khung nhị phân MSBIN (v2/v3/v4/v5)
                    và tự đồng bộ giờ cho Gateway.
                  </Text>
                  <Text style={styles.guideNote}>
                    Lưu ý: Tắt chế độ nối AP trên Laptop nếu đang mở song song, vì Gateway ưu tiên 1
                    client Local AP chính tại một thời điểm.
                  </Text>
                </View>
              </>
            ) : null}

            {/* Probe feedback */}
            {probeResult ? (
              <View
                style={[
                  styles.probeBox,
                  {
                    backgroundColor: probeResult.ok ? COLORS.successDark : COLORS.errorDark,
                    borderColor: probeResult.ok ? COLORS.success : COLORS.error,
                  },
                ]}
              >
                {probeResult.ok ? (
                  <CheckCircle2 size={16} color={COLORS.success} />
                ) : (
                  <AlertCircle size={16} color={COLORS.error} />
                )}
                <Text
                  style={[
                    styles.probeText,
                    { color: probeResult.ok ? COLORS.success : COLORS.error },
                  ]}
                >
                  {probeResult.message}
                </Text>
              </View>
            ) : null}

            {/* Action buttons */}
            <View style={styles.actionsRow}>
              <TouchableOpacity
                style={[styles.primaryBtn, saving && { opacity: 0.65 }]}
                onPress={handleApply}
                disabled={saving}
              >
                {saving ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <Save size={16} color="#fff" />
                )}
                <Text style={styles.primaryBtnText}>Áp dụng & Kết nối</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.secondaryActionsRow}>
              <TouchableOpacity
                style={[styles.secondaryBtn, probing && { opacity: 0.65 }]}
                onPress={handleProbe}
                disabled={probing}
              >
                {probing ? (
                  <ActivityIndicator size="small" color={COLORS.primary} />
                ) : (
                  <Zap size={15} color={COLORS.primary} />
                )}
                <Text style={styles.secondaryBtnText}>Kiểm tra kết nối</Text>
              </TouchableOpacity>

              <TouchableOpacity style={styles.secondaryBtn} onPress={handleReconnect}>
                <RefreshCw size={15} color={COLORS.success} />
                <Text style={[styles.secondaryBtnText, { color: COLORS.success }]}>
                  Kết nối lại
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: SIZES.large,
    paddingVertical: SIZES.medium,
    gap: 12,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerTextWrap: {
    flex: 1,
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: COLORS.textMain,
  },
  headerSubtitle: {
    fontSize: 12,
    color: COLORS.secondary,
    marginTop: 2,
  },
  scrollContent: {
    paddingHorizontal: SIZES.large,
    paddingBottom: 40,
    gap: 16,
  },
  statusCard: {
    backgroundColor: COLORS.surface,
    borderRadius: SIZES.cardRadius,
    borderWidth: 1,
    borderColor: COLORS.glassBorder,
    padding: 16,
    gap: 12,
  },
  statusTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  statusTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  statusCardTitle: {
    color: COLORS.textMain,
    fontSize: 15,
    fontWeight: '700',
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    gap: 6,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  statusPillText: {
    fontSize: 12,
    fontWeight: '700',
  },
  metaGrid: {
    gap: 6,
  },
  metaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  metaLabel: {
    fontSize: 12,
    color: COLORS.textMuted,
  },
  metaValue: {
    fontSize: 12.5,
    color: COLORS.textMain,
    fontWeight: '600',
    flexShrink: 1,
    textAlign: 'right',
  },
  monoText: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 11.5,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: COLORS.errorDark,
    borderRadius: 10,
    padding: 10,
  },
  errorBannerText: {
    color: COLORS.error,
    fontSize: 12,
    flex: 1,
    lineHeight: 17,
  },
  sectionHeading: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.secondary,
    marginTop: 2,
  },
  modeList: {
    gap: 10,
  },
  modeCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: COLORS.surface,
    borderRadius: SIZES.radius,
    borderWidth: 1.4,
    borderColor: COLORS.border,
    padding: 14,
  },
  modeIconBox: {
    width: 42,
    height: 42,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  modeCardBody: {
    flex: 1,
  },
  modeTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  modeTitle: {
    color: COLORS.textMain,
    fontSize: 14.5,
    fontWeight: '700',
  },
  activeTag: {
    backgroundColor: COLORS.successDark,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  activeTagText: {
    color: COLORS.success,
    fontSize: 10.5,
    fontWeight: '700',
  },
  modeSubtitle: {
    color: COLORS.textMuted,
    fontSize: 12,
    marginTop: 4,
    lineHeight: 16.5,
  },
  formCard: {
    backgroundColor: COLORS.surface,
    borderRadius: SIZES.cardRadius,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    gap: 12,
  },
  formHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  formTitle: {
    color: COLORS.textMain,
    fontSize: 15,
    fontWeight: '700',
  },
  resetChip: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: COLORS.surfaceLight,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  resetChipText: {
    color: COLORS.secondary,
    fontSize: 11.5,
    fontWeight: '600',
  },
  inputLabel: {
    color: COLORS.secondary,
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 4,
  },
  input: {
    backgroundColor: COLORS.background,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    color: COLORS.textMain,
    fontSize: 13.5,
  },
  rowInputs: {
    flexDirection: 'row',
    gap: 10,
  },
  recentWrap: {
    gap: 6,
  },
  recentLabel: {
    fontSize: 11.5,
    color: COLORS.textMuted,
  },
  recentRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  recentChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: COLORS.surfaceLight,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  recentChipText: {
    color: COLORS.textMain,
    fontSize: 12,
    fontWeight: '600',
  },
  helperText: {
    fontSize: 11.5,
    color: COLORS.textMuted,
    lineHeight: 17,
  },
  guideBox: {
    backgroundColor: 'rgba(1, 247, 167, 0.06)',
    borderWidth: 1,
    borderColor: 'rgba(1, 247, 167, 0.25)',
    borderRadius: 12,
    padding: 12,
    gap: 6,
  },
  guideHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 2,
  },
  guideTitle: {
    color: COLORS.success,
    fontSize: 12.5,
    fontWeight: '700',
  },
  guideStep: {
    color: COLORS.textMain,
    fontSize: 12,
    lineHeight: 17,
  },
  guideNote: {
    color: COLORS.warning,
    fontSize: 11.5,
    marginTop: 4,
    lineHeight: 16,
  },
  probeBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
  },
  probeText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '600',
  },
  actionsRow: {
    marginTop: 4,
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: COLORS.primary,
    borderRadius: 12,
    paddingVertical: 13,
  },
  primaryBtnText: {
    color: '#fff',
    fontSize: 14.5,
    fontWeight: '700',
  },
  secondaryActionsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  secondaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: COLORS.surfaceLight,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingVertical: 11,
  },
  secondaryBtnText: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: '700',
  },
});
