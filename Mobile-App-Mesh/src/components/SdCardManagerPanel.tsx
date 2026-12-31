import React, { useEffect, useMemo, useRef } from 'react';
import { Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { HardDrive, RefreshCw, Trash2, LogOut, FolderOpen } from 'lucide-react-native';
import { COLORS, MONO_TEXT, SIZES } from '../constants/theme';
import { useTr } from '../store/useLanguageStore';
import { useMeshStore } from '../store/useMeshStore';
import { useToastStore } from '../store/useToastStore';

interface SdCardManagerPanelProps {
  targetType: 'gateway' | 'node';
  targetId: string;
  sdReady?: boolean;
  sdState?: string;
  totalMb?: number;
  freeMb?: number;
  usedPct?: number;
  replaying?: boolean;
  outageCount?: number;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function SdCardManagerPanel({
  targetType,
  targetId,
  sdReady,
  sdState,
  totalMb = 0,
  freeMb = 0,
  usedPct = 0,
  replaying = false,
  outageCount = 0,
}: SdCardManagerPanelProps) {
  const { tr } = useTr();
  const sendWsMessage = useMeshStore((s) => s.sendWsMessage);
  const wsStatus = useMeshStore((s) => s.wsStatus);
  const sdStatusByKey = useMeshStore((s) => s.sdStatusByKey);
  const sdFilesByKey = useMeshStore((s) => s.sdFilesByKey);
  const seqRef = useRef(0);

  const normalizedId = String(targetId || 'DEFAULT').trim().toUpperCase();
  const storeKey = `${targetType}:${normalizedId}`;
  const liveResp = sdStatusByKey[storeKey];
  const files = sdFilesByKey[storeKey] || [];

  const sendSdAction = (action: 'status' | 'list' | 'mount' | 'eject' | 'reset', silent = false) => {
    seqRef.current += 1;
    const reqId = `sd_app_${Date.now().toString(36)}_${seqRef.current}`;
    const payload: Record<string, unknown> = {
      type: 'sd_cmd',
      scope: targetType,
      req_id: reqId,
      action,
    };
    if (targetType === 'gateway' && targetId && targetId !== 'all') {
      payload.gw_id = targetId;
    }
    if (targetType === 'node' && targetId) {
      payload.target = targetId;
    }
    if (action === 'list') {
      payload.page = 0;
    }

    const ok = sendWsMessage(payload);
    if (!silent) {
      useToastStore
        .getState()
        .showToast(
          ok ? tr('SD Command Sent', 'Đã gửi lệnh thẻ SD') : tr('Send Failed', 'Gửi thất bại'),
          ok
            ? `${targetId || targetType} · ${action}`
            : tr('WebSocket is not connected.', 'Chưa kết nối WebSocket.'),
          ok ? 'info' : 'error'
        );
    }
  };

  useEffect(() => {
    if (wsStatus !== 'Connected') return;
    if (targetType === 'node' && !targetId) return;
    sendSdAction('status', true);
    sendSdAction('list', true);
  }, [wsStatus, targetType, targetId]);

  const effective = useMemo(() => {
    const mounted = liveResp?.mounted !== undefined ? Boolean(liveResp.mounted) : Boolean(sdReady);
    const total =
      liveResp?.total_kb != null ? Math.round(Number(liveResp.total_kb) / 1024) : totalMb;
    const free =
      liveResp?.free_kb != null ? Math.round(Number(liveResp.free_kb) / 1024) : freeMb;
    const pct = liveResp?.used_pct != null ? Number(liveResp.used_pct) : usedPct;
    const outages =
      liveResp?.outage_count != null ? Number(liveResp.outage_count) : outageCount;
    const state = String(
      liveResp?.state || sdState || (mounted ? 'mounted' : 'error')
    ).toLowerCase();
    return { mounted, total, free, pct, outages, state };
  }, [liveResp, sdReady, totalMb, freeMb, usedPct, outageCount, sdState]);

  const confirmEject = () => {
    Alert.alert(
      tr('Safely Unmount SD Card?', 'Tháo thẻ nhớ an toàn?'),
      tr(
        'Flush RAM buffers, close SESSION.JSONL, and unmount SD card safely.',
        'Xả toàn bộ bộ đệm RAM, chốt file SESSION.JSONL và tháo thẻ an toàn.'
      ),
      [
        { text: tr('Cancel', 'Hủy'), style: 'cancel' },
        { text: tr('Safe Eject', 'Tháo an toàn'), onPress: () => sendSdAction('eject') },
      ]
    );
  };

  const confirmReset = () => {
    Alert.alert(
      tr('Reset SD Card Data?', 'Xóa toàn bộ dữ liệu thẻ SD?'),
      tr(
        `Delete all logged data files on ${targetId || targetType}?`,
        `Xóa toàn bộ file log trên thẻ SD của ${targetId || targetType}?`
      ),
      [
        { text: tr('Cancel', 'Hủy'), style: 'cancel' },
        {
          text: tr('Reset Card', 'Xóa thẻ'),
          style: 'destructive',
          onPress: () => sendSdAction('reset'),
        },
      ]
    );
  };

  const stateColor =
    effective.state === 'mounted'
      ? COLORS.success
      : effective.state === 'ejected'
        ? COLORS.primary
        : COLORS.error;
  const stateBg =
    effective.state === 'mounted'
      ? COLORS.successDark
      : effective.state === 'ejected'
        ? COLORS.primaryTint
        : COLORS.errorDark;
  const stateBorder =
    effective.state === 'mounted'
      ? COLORS.successBorder
      : effective.state === 'ejected'
        ? COLORS.primaryBorder
        : COLORS.errorBorder;

  return (
    <View style={styles.panel}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <HardDrive size={15} color={COLORS.secondary} />
          <Text style={styles.title}>
            {targetType === 'gateway'
              ? tr('Gateway SD Storage', 'Thẻ nhớ SD Gateway')
              : tr('Node SD Storage', 'Thẻ nhớ SD Node')}
          </Text>
        </View>
        <View style={[styles.badge, { backgroundColor: stateBg, borderColor: stateBorder }]}>
          <Text style={[styles.badgeText, MONO_TEXT, { color: stateColor }]}>
            {effective.state.toUpperCase()}
          </Text>
        </View>
      </View>

      <View style={styles.kvRow}>
        <View style={styles.kvCell}>
          <Text style={styles.kvLabel}>{tr('FREE / TOTAL', 'TRỐNG / TỔNG')}</Text>
          <Text style={[styles.kvVal, MONO_TEXT]}>
            {effective.mounted ? `${effective.free}/${effective.total} MB` : '--'}
          </Text>
        </View>
        <View style={styles.kvCell}>
          <Text style={styles.kvLabel}>{tr('USAGE', 'ĐÃ DÙNG')}</Text>
          <Text style={[styles.kvVal, MONO_TEXT]}>
            {effective.mounted ? `${effective.pct}%` : '--'}
          </Text>
        </View>
        <View style={styles.kvCell}>
          <Text style={styles.kvLabel}>{tr('OUTAGES', 'MẤT MẠNG')}</Text>
          <Text style={[styles.kvVal, MONO_TEXT]}>
            {effective.outages}
            {replaying ? ' · RPL' : ''}
          </Text>
        </View>
      </View>

      <View style={styles.progressTrack}>
        <View
          style={[
            styles.progressFill,
            {
              width: `${Math.min(100, effective.mounted ? effective.pct : 0)}%`,
              backgroundColor: effective.pct >= 80 ? COLORS.warning : COLORS.primary,
            },
          ]}
        />
      </View>

      <View style={styles.actionsRow}>
        <TouchableOpacity
          style={styles.actionBtn}
          activeOpacity={0.7}
          onPress={() => {
            sendSdAction('status');
            sendSdAction('list', true);
          }}
        >
          <RefreshCw size={13} color={COLORS.secondary} />
          <Text style={[styles.actionText, { color: COLORS.textMain }]}>
            {tr('Refresh', 'Làm mới')}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.actionBtn}
          activeOpacity={0.7}
          onPress={() => sendSdAction('mount')}
        >
          <HardDrive size={13} color={COLORS.primary} />
          <Text style={[styles.actionText, { color: COLORS.primary }]}>
            {tr('Remount', 'Gắn lại')}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.actionBtn} activeOpacity={0.7} onPress={confirmEject}>
          <LogOut size={13} color={COLORS.warning} />
          <Text style={[styles.actionText, { color: COLORS.warning }]}>
            {tr('Eject', 'Tháo thẻ')}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.actionBtn, styles.dangerBtn]}
          activeOpacity={0.7}
          onPress={confirmReset}
        >
          <Trash2 size={13} color={COLORS.error} />
          <Text style={[styles.actionText, { color: COLORS.error }]}>
            {tr('Reset', 'Xóa')}
          </Text>
        </TouchableOpacity>
      </View>

      {files.length > 0 && (
        <View style={styles.filesWell}>
          <View style={styles.filesHeader}>
            <FolderOpen size={13} color={COLORS.textMuted} />
            <Text style={styles.filesTitle}>
              {tr(`SD Files (${files.length})`, `File trên thẻ SD (${files.length})`)}
            </Text>
          </View>
          {files.slice(0, 6).map((f, idx) => (
            <View key={`${f.p}-${idx}`} style={styles.fileRow}>
              <Text style={[styles.fileName, MONO_TEXT]} numberOfLines={1}>
                {f.p}
              </Text>
              <Text style={[styles.fileSize, MONO_TEXT]}>
                {formatBytes(Number(f.s || 0))}
              </Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    padding: 14,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  title: { fontSize: 13.5, fontWeight: '600', color: COLORS.textMain },
  badge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 5,
    borderWidth: 1,
  },
  badgeText: { fontSize: 10, fontWeight: '700' },
  kvRow: { flexDirection: 'row', gap: 8, marginBottom: 10 },
  kvCell: {
    flex: 1,
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    padding: 9,
  },
  kvLabel: {
    fontSize: 9.5,
    fontWeight: '600',
    color: COLORS.textMuted,
    letterSpacing: 0.5,
    marginBottom: 3,
  },
  kvVal: { fontSize: 11.5, fontWeight: '600', color: COLORS.textMain },
  progressTrack: {
    height: 4,
    backgroundColor: COLORS.surfaceWell,
    borderRadius: 2,
    overflow: 'hidden',
    marginBottom: 12,
  },
  progressFill: { height: '100%', borderRadius: 2 },
  actionsRow: { flexDirection: 'row', gap: 6 },
  actionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 8,
    borderRadius: 7,
    backgroundColor: COLORS.surfaceLight,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
  },
  dangerBtn: {
    backgroundColor: COLORS.errorDark,
    borderColor: COLORS.errorBorder,
  },
  actionText: { fontSize: 11, fontWeight: '600' },
  filesWell: {
    marginTop: 10,
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    padding: 10,
    gap: 5,
  },
  filesHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 2,
  },
  filesTitle: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textMuted,
  },
  fileRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  fileName: { flex: 1, fontSize: 11, color: COLORS.textMain },
  fileSize: { fontSize: 10.5, color: COLORS.textMuted },
});
