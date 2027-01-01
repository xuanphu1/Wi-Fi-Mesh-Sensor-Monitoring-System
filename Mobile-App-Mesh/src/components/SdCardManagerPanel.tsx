import React, { useEffect, useMemo, useRef } from 'react';
import { Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import {
  AlertTriangle,
  FolderOpen,
  HardDrive,
  LogOut,
  RefreshCw,
  Trash2,
} from 'lucide-react-native';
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

function formatMbOrGb(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return '0 MB';
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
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

  const sendSdAction = (
    action: 'status' | 'list' | 'mount' | 'eject' | 'reset',
    silent = false
  ) => {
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
    const mounted =
      liveResp?.mounted !== undefined ? Boolean(liveResp.mounted) : Boolean(sdReady);
    const total =
      liveResp?.total_kb != null ? Number(liveResp.total_kb) / 1024 : totalMb;
    const free =
      liveResp?.free_kb != null ? Number(liveResp.free_kb) / 1024 : freeMb;
    const used = Math.max(0, total - free);
    const pct =
      liveResp?.used_pct != null
        ? Math.max(0, Math.min(100, Number(liveResp.used_pct)))
        : Math.max(0, Math.min(100, Number(usedPct || 0)));
    const outages =
      liveResp?.outage_count != null ? Number(liveResp.outage_count) : outageCount;
    const bootCnt = liveResp?.boot_cnt != null ? Number(liveResp.boot_cnt) : 0;
    const replayed =
      liveResp?.replayed_frames != null ? Number(liveResp.replayed_frames) : 0;
    const ramDrops = liveResp?.ram_drops != null ? Number(liveResp.ram_drops) : 0;
    const curDir = liveResp?.cur_dir ? String(liveResp.cur_dir) : '';
    const curFile = liveResp?.cur_file ? String(liveResp.cur_file) : '';
    const state = String(
      liveResp?.state || sdState || (mounted ? 'mounted' : 'error')
    ).toLowerCase();
    const isAtCap80 = pct >= 80 || state === 'low' || state === 'full';
    return {
      mounted,
      total,
      free,
      used,
      pct,
      outages,
      bootCnt,
      replayed,
      ramDrops,
      curDir,
      curFile,
      state,
      isAtCap80,
    };
  }, [liveResp, sdReady, totalMb, freeMb, usedPct, outageCount, sdState]);

  const confirmEject = () => {
    Alert.alert(
      tr('Safely Unmount SD Card?', 'Tháo thẻ nhớ an toàn?'),
      tr(
        'Flush RAM buffers, close /log/*.jsonl cleanly, fsync FAT32, and unmount SD card.',
        'Xả toàn bộ bộ đệm RAM, chốt nhật ký /log/*.jsonl, fsync FAT32 và tháo thẻ an toàn.'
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
        `Permanently delete /data, /log, and /outbox/pending.idx on ${targetId || targetType}?`,
        `Xóa vĩnh viễn toàn bộ /data, /log và /outbox/pending.idx trên thẻ SD của ${targetId || targetType}?`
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

  const badgeLabel =
    effective.state === 'full'
      ? tr('FULL (<2%)', 'ĐẦY (<2%)')
      : effective.isAtCap80
        ? tr('CAP >=80%', 'NGƯỠNG >=80%')
        : effective.state === 'mounted'
          ? tr('MOUNTED', 'ĐANG GẮN')
          : effective.state === 'ejected'
            ? tr('EJECTED', 'ĐÃ THÁO')
            : tr('NO CARD', 'LỖI / KHÔNG THẺ');

  const stateColor =
    effective.isAtCap80 || effective.state === 'error'
      ? COLORS.error
      : effective.state === 'mounted'
        ? COLORS.success
        : COLORS.primary;
  const stateBg =
    effective.isAtCap80 || effective.state === 'error'
      ? COLORS.errorDark
      : effective.state === 'mounted'
        ? COLORS.successDark
        : COLORS.primaryTint;
  const stateBorder =
    effective.isAtCap80 || effective.state === 'error'
      ? COLORS.errorBorder
      : effective.state === 'mounted'
        ? COLORS.successBorder
        : COLORS.primaryBorder;

  return (
    <View style={styles.panel}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <HardDrive size={15} color={effective.isAtCap80 ? COLORS.error : COLORS.secondary} />
          <Text style={styles.title}>
            {targetType === 'gateway'
              ? tr('Gateway SD Storage', 'Thẻ nhớ SD Gateway')
              : tr('Node SD Storage', 'Thẻ nhớ SD Node')}
          </Text>
        </View>
        <View style={[styles.badge, { backgroundColor: stateBg, borderColor: stateBorder }]}>
          <Text style={[styles.badgeText, MONO_TEXT, { color: stateColor }]}>{badgeLabel}</Text>
        </View>
      </View>

      <Text style={styles.policySub}>
        {tr(
          '80% ring-buffer · 10 MB split · 1 KB / 2 s fsync · /data + /log + /outbox/pending.idx',
          'Xoay vòng 80% · tách 10 MB · flush 1 KB / 2s · /data + /log + /outbox/pending.idx'
        )}
      </Text>

      {effective.isAtCap80 && (
        <View style={styles.alertBanner}>
          <AlertTriangle size={15} color={COLORS.error} />
          <Text style={styles.alertText}>
            {effective.state === 'full'
              ? tr(
                  'SD free space <2% with no older files to prune. Logging paused — download and reset.',
                  'Dung lượng trống <2%, không còn file cũ để xoay vòng. Đã tạm dừng ghi — hãy tải về và Reset thẻ.'
                )
              : tr(
                  `SD usage reached ${effective.pct}% (>=80% ring-buffer ceiling). Oldest .MSB files are overwritten automatically; alerts repeat every 6h.`,
                  `Bộ nhớ thẻ SD đạt ${effective.pct}% (mức trần xoay vòng 80%). Tự động xóa file .MSB cũ nhất và nhắc cảnh báo mỗi 6 tiếng.`
                )}
          </Text>
        </View>
      )}

      <View style={styles.kvRow}>
        <View
          style={[
            styles.kvCell,
            effective.isAtCap80 && {
              borderColor: COLORS.errorBorder,
              backgroundColor: COLORS.errorDark,
            },
          ]}
        >
          <Text
            style={[styles.kvLabel, effective.isAtCap80 && { color: COLORS.error }]}
          >
            {tr('USED / TOTAL', 'ĐÃ DÙNG / TỔNG')}
          </Text>
          <Text
            style={[
              styles.kvVal,
              MONO_TEXT,
              effective.isAtCap80 && { color: COLORS.error, fontWeight: '700' },
            ]}
          >
            {effective.mounted
              ? `${formatMbOrGb(effective.used)} / ${formatMbOrGb(effective.total)}`
              : '--'}
          </Text>
        </View>
        <View
          style={[
            styles.kvCell,
            effective.isAtCap80 && {
              borderColor: COLORS.errorBorder,
              backgroundColor: COLORS.errorDark,
            },
          ]}
        >
          <Text
            style={[styles.kvLabel, effective.isAtCap80 && { color: COLORS.error }]}
          >
            {tr('USAGE', 'ĐÃ DÙNG')}
          </Text>
          <Text
            style={[
              styles.kvVal,
              MONO_TEXT,
              effective.isAtCap80 && { color: COLORS.error, fontWeight: '700' },
            ]}
          >
            {effective.mounted ? `${effective.pct}%` : '--'}
          </Text>
        </View>
        <View style={styles.kvCell}>
          <Text style={styles.kvLabel}>{tr('BOOT / OUTAGE', 'BOOT / MẤT MẠNG')}</Text>
          <Text style={[styles.kvVal, MONO_TEXT]}>
            {effective.bootCnt > 0 ? `#${effective.bootCnt}` : '--'} · {effective.outages}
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
              backgroundColor: effective.isAtCap80
                ? COLORS.error
                : effective.pct >= 65
                  ? COLORS.warning
                  : COLORS.primary,
            },
          ]}
        />
      </View>

      <View style={styles.activeFileWell}>
        <Text style={styles.kvLabel}>{tr('ACTIVE FILE / REPLAY', 'FILE ĐANG GHI / GỬI BÙ')}</Text>
        <Text style={[styles.activePath, MONO_TEXT]} numberOfLines={2}>
          {effective.curDir
            ? `${effective.curDir}/${effective.curFile || ''}`
            : '--'}
        </Text>
        <Text style={[styles.replayMeta, MONO_TEXT]}>
          {tr('Replayed', 'Đã gửi bù')}: {effective.replayed}
          {effective.ramDrops > 0
            ? ` · ${tr('RAM drops', 'Rớt RAM')}: ${effective.ramDrops}`
            : ''}
        </Text>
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
          {files.slice(0, 20).map((f, idx) => (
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
    marginBottom: 6,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  title: { fontSize: 13.5, fontWeight: '600', color: COLORS.textMain },
  policySub: {
    fontSize: 10.5,
    color: COLORS.textMuted,
    marginBottom: 10,
  },
  alertBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: COLORS.errorDark,
    borderWidth: 1,
    borderColor: COLORS.errorBorder,
    borderRadius: SIZES.wellRadius,
    padding: 10,
    marginBottom: 10,
  },
  alertText: {
    flex: 1,
    fontSize: 11.5,
    fontWeight: '600',
    color: COLORS.error,
    lineHeight: 16,
  },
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
    fontSize: 9,
    fontWeight: '600',
    color: COLORS.textMuted,
    letterSpacing: 0.4,
    marginBottom: 3,
  },
  kvVal: { fontSize: 11, fontWeight: '600', color: COLORS.textMain },
  progressTrack: {
    height: 5,
    backgroundColor: COLORS.surfaceWell,
    borderRadius: 3,
    overflow: 'hidden',
    marginBottom: 10,
  },
  progressFill: { height: '100%', borderRadius: 3 },
  activeFileWell: {
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    padding: 9,
    marginBottom: 12,
  },
  activePath: { fontSize: 11, fontWeight: '600', color: COLORS.textMain },
  replayMeta: { fontSize: 10.5, color: COLORS.textMuted, marginTop: 3 },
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
  fileName: { flex: 1, fontSize: 10.5, color: COLORS.textMain },
  fileSize: { fontSize: 10.5, color: COLORS.textMuted },
});
