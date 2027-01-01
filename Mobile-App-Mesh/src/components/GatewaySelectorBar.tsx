import React, { useMemo, useState } from 'react';
import {
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  TouchableWithoutFeedback,
  View,
} from 'react-native';
import { Check, ChevronDown, Globe, Server, X } from 'lucide-react-native';

import { GATEWAY_OFFLINE_MS } from '../constants/mesh';
import { COLORS, MONO_TEXT, SIZES } from '../constants/theme';
import { useTr } from '../store/useLanguageStore';
import {
  isDefaultGatewayId,
  nodeMatchesSelectedGateway,
  useMeshStore,
} from '../store/useMeshStore';

export default function GatewaySelectorBar() {
  const { tr } = useTr();
  const [open, setOpen] = useState(false);

  const gatewaysList = useMeshStore((s) => s.gatewaysList);
  const gatewayById = useMeshStore((s) => s.gatewayById);
  const gatewaySeenAtById = useMeshStore((s) => s.gatewaySeenAtById);
  const selectedGatewayId = useMeshStore((s) => s.selectedGatewayId);
  const setSelectedGatewayId = useMeshStore((s) => s.setSelectedGatewayId);
  const nodesRecord = useMeshStore((s) => s.nodes);

  const allNodes = useMemo(() => Object.values(nodesRecord), [nodesRecord]);

  const isGwOnline = (gwId: string, fallbackStatus?: string) => {
    const seenAt = gatewaySeenAtById[gwId];
    if (seenAt !== undefined) {
      return seenAt > 0 && Date.now() - seenAt <= GATEWAY_OFFLINE_MS;
    }
    return String(fallbackStatus || '').toLowerCase() === 'online';
  };

  if (gatewaysList.length === 0) {
    return null;
  }

  const onlineGwCount = gatewaysList.filter((g) => isGwOnline(g.gw_id, g.status)).length;
  const selectedGw =
    selectedGatewayId !== 'all'
      ? gatewaysList.find((g) => g.gw_id === selectedGatewayId) || null
      : null;
  const selectedGwOnline = selectedGw ? isGwOnline(selectedGw.gw_id, selectedGw.status) : false;

  const selectedLabel =
    selectedGatewayId === 'all'
      ? tr(
          `All Gateways (${onlineGwCount}/${gatewaysList.length} online)`,
          `Tất cả Gateway (${onlineGwCount}/${gatewaysList.length} online)`
        )
      : selectedGw?.name && selectedGw.name !== selectedGw.gw_id
        ? `${selectedGw.name} (${selectedGw.gw_id})`
        : selectedGatewayId;

  const handleSelect = (gwId: string) => {
    setSelectedGatewayId(gwId);
    setOpen(false);
  };

  return (
    <>
      <View style={styles.barWrap}>
        <TouchableOpacity
          style={styles.selectorBtn}
          activeOpacity={0.75}
          onPress={() => setOpen(true)}
          accessibilityLabel="Select Gateway"
        >
          <View style={styles.selectorLeft}>
            {selectedGatewayId === 'all' ? (
              <Globe size={13} color={COLORS.primary} />
            ) : (
              <View
                style={[
                  styles.statusDot,
                  { backgroundColor: selectedGwOnline ? COLORS.success : COLORS.error },
                ]}
              />
            )}
            <Text style={styles.selectorPrefix}>{tr('GW:', 'GW:')}</Text>
            <Text style={[styles.selectorValue, MONO_TEXT]} numberOfLines={1}>
              {selectedLabel}
            </Text>
          </View>
          <View style={styles.selectorRight}>
            {gatewaysList.length > 1 ? (
              <View style={styles.countChip}>
                <Text style={[styles.countChipText, MONO_TEXT]}>{gatewaysList.length}</Text>
              </View>
            ) : null}
            <ChevronDown size={14} color={COLORS.secondary} />
          </View>
        </TouchableOpacity>
      </View>

      <Modal
        visible={open}
        transparent
        animationType="fade"
        onRequestClose={() => setOpen(false)}
      >
        <TouchableWithoutFeedback onPress={() => setOpen(false)}>
          <View style={styles.modalBackdrop}>
            <TouchableWithoutFeedback>
              <View style={styles.modalSheet}>
                <View style={styles.modalHeader}>
                  <View style={styles.modalTitleRow}>
                    <Server size={16} color={COLORS.primary} />
                    <Text style={styles.modalTitle}>
                      {tr('Select Gateway Scope', 'Chọn trạm Gateway')}
                    </Text>
                  </View>
                  <TouchableOpacity
                    style={styles.closeBtn}
                    onPress={() => setOpen(false)}
                    activeOpacity={0.7}
                  >
                    <X size={16} color={COLORS.secondary} />
                  </TouchableOpacity>
                </View>

                <Text style={styles.modalHint}>
                  {tr(
                    'Lock onto a specific Gateway to filter nodes, sensors, map, and avoid switching between Gateways.',
                    'Chọn 1 Gateway cụ thể để lọc Node, cảm biến, bản đồ và khóa cố định thông số trạm.'
                  )}
                </Text>

                <ScrollView
                  style={styles.optionList}
                  contentContainerStyle={{ gap: 8 }}
                  showsVerticalScrollIndicator={false}
                >
                  {/* All Gateways option */}
                  <TouchableOpacity
                    style={[
                      styles.optionRow,
                      selectedGatewayId === 'all' && styles.optionRowActive,
                    ]}
                    activeOpacity={0.75}
                    onPress={() => handleSelect('all')}
                  >
                    <View style={styles.optionLeft}>
                      <Globe size={16} color={COLORS.primary} />
                      <View style={{ flex: 1 }}>
                        <Text style={styles.optionTitle}>
                          {tr('All Gateways (System-wide)', 'Tất cả Gateway (Toàn hệ thống)')}
                        </Text>
                        <Text style={[styles.optionSub, MONO_TEXT]}>
                          {onlineGwCount}/{gatewaysList.length} GW online · {allNodes.length} nodes
                        </Text>
                      </View>
                    </View>
                    {selectedGatewayId === 'all' ? (
                      <Check size={16} color={COLORS.primary} />
                    ) : null}
                  </TouchableOpacity>

                  {/* Individual Gateways */}
                  {gatewaysList.map((gw) => {
                    const online = isGwOnline(gw.gw_id, gw.status);
                    const live = gatewayById[gw.gw_id];
                    const isSelected = selectedGatewayId === gw.gw_id;
                    const isDef = isDefaultGatewayId(gw.gw_id);
                    const gwNodesCount = allNodes.filter((n) =>
                      nodeMatchesSelectedGateway(n, gw.gw_id)
                    ).length;
                    const ipText = live?.sta_ip || gw.sta_ip || gw.ip || '';
                    const fwText = live?.firmware_ver || live?.firmware_version || gw.firmware_ver || '';

                    return (
                      <TouchableOpacity
                        key={gw.gw_id}
                        style={[
                          styles.optionRow,
                          isSelected && styles.optionRowActive,
                        ]}
                        activeOpacity={0.75}
                        onPress={() => handleSelect(gw.gw_id)}
                      >
                        <View style={styles.optionLeft}>
                          <View
                            style={[
                              styles.statusDotLg,
                              { backgroundColor: online ? COLORS.success : COLORS.error },
                            ]}
                          />
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <View style={styles.optionTitleLine}>
                              <Text style={[styles.optionTitle, MONO_TEXT]} numberOfLines={1}>
                                {gw.name && gw.name !== gw.gw_id ? `${gw.name} · ${gw.gw_id}` : gw.gw_id}
                              </Text>
                              {isDef ? (
                                <View style={styles.defaultTag}>
                                  <Text style={styles.defaultTagText}>DEFAULT</Text>
                                </View>
                              ) : null}
                            </View>
                            <Text style={[styles.optionSub, MONO_TEXT]} numberOfLines={1}>
                              {online ? 'Online' : 'Offline'}
                              {ipText && ipText !== '0.0.0.0' ? ` · ${ipText}` : ''}
                              {fwText ? ` · v${fwText.replace(/^v/i, '')}` : ''}
                              {` · ${gwNodesCount} node${gwNodesCount === 1 ? '' : 's'}`}
                            </Text>
                          </View>
                        </View>
                        {isSelected ? <Check size={16} color={COLORS.primary} /> : null}
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  barWrap: {
    backgroundColor: COLORS.shell,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderSubtle,
    paddingHorizontal: 14,
    paddingBottom: 8,
    paddingTop: 2,
  },
  selectorBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: 34,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderInput,
    gap: 8,
  },
  selectorLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  selectorPrefix: {
    fontSize: 10.5,
    fontWeight: '700',
    color: COLORS.textMuted,
    letterSpacing: 0.4,
  },
  selectorValue: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textMain,
    flex: 1,
  },
  selectorRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  countChip: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 4,
    backgroundColor: COLORS.primaryTint,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
  },
  countChipText: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.primary,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  statusDotLg: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(5, 9, 16, 0.72)',
    justifyContent: 'flex-end',
    padding: 12,
  },
  modalSheet: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    padding: 16,
    maxHeight: '75%',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  modalTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  modalTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textMain,
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.border,
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalHint: {
    fontSize: 11.5,
    color: COLORS.textMuted,
    marginBottom: 12,
    lineHeight: 16,
  },
  optionList: {
    maxHeight: 380,
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 12,
    borderRadius: SIZES.wellRadius,
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    gap: 10,
  },
  optionRowActive: {
    backgroundColor: COLORS.primaryTint,
    borderColor: COLORS.primaryBorder,
  },
  optionLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
    minWidth: 0,
  },
  optionTitleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  optionTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textMain,
    flexShrink: 1,
  },
  optionSub: {
    fontSize: 11,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  defaultTag: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    backgroundColor: COLORS.warningDark,
    borderWidth: 1,
    borderColor: COLORS.warningBorder,
  },
  defaultTagText: {
    fontSize: 9,
    fontWeight: '700',
    color: COLORS.warning,
  },
});
