import React, { useMemo, useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  Modal,
  TouchableWithoutFeedback,
  Dimensions,
  Platform,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  Cpu,
  Clock,
  Download,
  HardDrive,
  BarChart2,
} from 'lucide-react-native';
import { useQuery } from '@tanstack/react-query';
import { LineChart as GiftedLineChart } from 'react-native-gifted-charts';
import DateTimePicker from '@react-native-community/datetimepicker';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

import AppHeader from '../../src/components/AppHeader';
import SelectorCard from '../../src/components/SelectorCard';
import { COLORS, MONO_TEXT, SIZES } from '../../src/constants/theme';
import { getHistoryMeta, getHistorySeries } from '../../src/services/modules/history';
import { getSensorTypeByName, getFieldsForSensorType } from '../../src/constants/mesh';
import { useMeshStore } from '../../src/store/useMeshStore';
import { useHistoryFilterStore } from '../../src/store/useHistoryFilterStore';
import type { HistoryMacRow } from '../../src/types/mesh';

const formatDuration = (ms: number) => {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
};

export default function HistoryScreen() {
  const {
    selectedMac,
    selectedSensorName,
    selectedField,
    timeRange,
    customStartTime,
    setSelectedMac,
    setSelectedSensorName,
    setSelectedField,
    setTimeRange,
    setCustomStartTime,
  } = useHistoryFilterStore();

  const [modalVisible, setModalVisible] = useState(false);
  const [modalType, setModalType] = useState<'mac' | 'sensor' | 'field' | 'time' | null>(null);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [tempDate, setTempDate] = useState(new Date());

  const hasHttpBackend = useMeshStore((s) => s.hasHttpBackend);
  const apiBaseUrl = useMeshStore((s) => s.apiBaseUrl);
  const localHistory = useMeshStore((s) => s.localHistory);

  const metaQuery = useQuery({
    queryKey: ['history-meta', apiBaseUrl],
    queryFn: () => getHistoryMeta(200),
    enabled: hasHttpBackend,
  });

  const localMacs: HistoryMacRow[] = useMemo(() => {
    const map = new Map<string, Set<string>>();
    localHistory.forEach((item) => {
      if (!item.mac) return;
      if (!map.has(item.mac)) map.set(item.mac, new Set());
      if (item.sensorName) map.get(item.mac)!.add(item.sensorName);
    });
    return Array.from(map.entries()).map(([mac, sensors]) => ({
      mac,
      sensors: Array.from(sensors),
    }));
  }, [localHistory]);

  const macs = hasHttpBackend ? metaQuery.data || [] : localMacs;

  const availableSensors = useMemo(() => {
    const selectedMacObj = macs.find((m) => m.mac === selectedMac);
    return selectedMacObj?.sensors || [];
  }, [macs, selectedMac]);

  const availableFields = useMemo(() => {
    if (!selectedSensorName) return [];
    const typeId = getSensorTypeByName(selectedSensorName);
    return getFieldsForSensorType(typeId);
  }, [selectedSensorName]);

  useEffect(() => {
    if (macs.length > 0 && !selectedMac) setSelectedMac(macs[0].mac);
  }, [macs, selectedMac, setSelectedMac]);

  useEffect(() => {
    if (
      availableSensors.length > 0 &&
      (!selectedSensorName || !availableSensors.includes(selectedSensorName))
    ) {
      setSelectedSensorName(availableSensors[0]);
    }
  }, [availableSensors, selectedSensorName, setSelectedSensorName]);

  useEffect(() => {
    if (
      availableFields.length > 0 &&
      (!selectedField || !availableFields.find((f) => f.key === selectedField))
    ) {
      setSelectedField(availableFields[0].key);
    }
  }, [availableFields, selectedField, setSelectedField]);

  const { from, to } = useMemo(() => {
    const end = new Date();
    let start = new Date();
    if (timeRange === '1h') start.setHours(end.getHours() - 1);
    else if (timeRange === '24h') start.setDate(end.getDate() - 1);
    else if (timeRange === '7d') start.setDate(end.getDate() - 7);
    else if (timeRange === 'custom' && customStartTime) start = new Date(customStartTime);
    else start.setDate(end.getDate() - 1);
    return { from: start.toISOString(), to: end.toISOString() };
  }, [timeRange, customStartTime]);

  const seriesQuery = useQuery({
    queryKey: ['history-series', apiBaseUrl, selectedMac, selectedSensorName, selectedField, from, to],
    queryFn: () =>
      getHistorySeries({
        mac: selectedMac,
        sensorName: selectedSensorName,
        field: selectedField,
        from,
        to,
        limit: 2000,
      }),
    enabled: hasHttpBackend && Boolean(selectedMac && selectedSensorName && selectedField),
  });

  const items = useMemo(() => {
    if (hasHttpBackend) return seriesQuery.data || [];
    const fromMs = new Date(from).getTime();
    const toMs = new Date(to).getTime();
    return localHistory.filter((it) => {
      if (selectedMac && it.mac !== selectedMac) return false;
      if (selectedSensorName && it.sensorName !== selectedSensorName) return false;
      if (selectedField && it.field !== selectedField) return false;
      const tMs = new Date(it.time).getTime();
      if (Number.isFinite(fromMs) && tMs < fromMs) return false;
      if (Number.isFinite(toMs) && tMs > toMs) return false;
      return true;
    });
  }, [hasHttpBackend, seriesQuery.data, localHistory, selectedMac, selectedSensorName, selectedField, from, to]);

  const stats = useMemo(() => {
    if (items.length === 0) return { min: 0, max: 0, avg: 0, total: 0, spanMs: 0 };
    let min = items[0].value;
    let max = items[0].value;
    let sum = 0;
    let minTime = new Date(items[0].time).getTime();
    let maxTime = minTime;
    items.forEach((it) => {
      if (it.value < min) min = it.value;
      if (it.value > max) max = it.value;
      sum += it.value;
      const t = new Date(it.time).getTime();
      if (t < minTime) minTime = t;
      if (t > maxTime) maxTime = t;
    });
    return { min, max, avg: sum / items.length, total: items.length, spanMs: maxTime - minTime };
  }, [items]);

  const chartData = useMemo(() => {
    if (items.length === 0) return [{ value: 0 }, { value: 0 }];
    const step = Math.max(1, Math.floor(items.length / 100));
    const pts = [];
    for (let i = 0; i < items.length; i += step) {
      pts.push({ value: items[i].value });
    }
    return pts.length > 1 ? pts : [...pts, pts[0]];
  }, [items]);

  const openModal = (type: 'mac' | 'sensor' | 'field' | 'time') => {
    setModalType(type);
    setModalVisible(true);
  };

  const activeFieldMeta = availableFields.find((f) => f.key === selectedField);
  const chartWidth = Math.max(220, Dimensions.get('window').width - 96);

  const handleExportCsv = async () => {
    if (selectedMac && items.length > 0) {
      try {
        let csv = 'Time,Value\n';
        items.forEach((it) => {
          csv += `${it.time},${it.value}\n`;
        });
        const fileUri =
          FileSystem.documentDirectory +
          `${selectedMac.replace(/:/g, '')}_${selectedField}.csv`;
        await FileSystem.writeAsStringAsync(fileUri, csv, { encoding: 'utf8' });
        if (await Sharing.isAvailableAsync()) {
          await Sharing.shareAsync(fileUri);
        } else {
          Alert.alert('Export', 'File sharing is not available on this device.');
        }
      } catch (e) {
        Alert.alert('Export Error', 'Failed to create CSV file.');
        console.error(e);
      }
    } else {
      Alert.alert('No Data', 'No records available to export.');
    }
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <AppHeader
        title="History & Charts"
        subtitle={`${stats.total} points`}
        right={
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            {seriesQuery.isFetching && <ActivityIndicator size="small" color={COLORS.primary} />}
            <TouchableOpacity style={styles.iconBtn} onPress={handleExportCsv}>
              <Download size={15} color={COLORS.secondary} />
            </TouchableOpacity>
          </View>
        }
      />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* Quick Time Range Pills */}
        <View style={styles.rangeRow}>
          {(['1h', '24h', '7d'] as const).map((r) => {
            const active = timeRange === r;
            return (
              <TouchableOpacity
                key={r}
                style={[styles.rangePill, active && styles.rangePillActive]}
                onPress={() => setTimeRange(r)}
              >
                <Text style={[styles.rangeText, MONO_TEXT, active && styles.rangeTextActive]}>
                  {r.toUpperCase()}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {/* Filters Grid */}
        <View style={styles.filterGrid}>
          <View style={styles.filterCol}>
            <SelectorCard
              title="Node MAC"
              value={selectedMac || 'Select...'}
              icon={<HardDrive size={15} color={COLORS.secondary} />}
              onPress={() => openModal('mac')}
            />
          </View>
          <View style={styles.filterCol}>
            <SelectorCard
              title="Sensor"
              value={selectedSensorName ? selectedSensorName.replace('SENSOR_', '') : 'Select...'}
              icon={<Cpu size={15} color={COLORS.secondary} />}
              onPress={() => openModal('sensor')}
            />
          </View>
          <View style={styles.filterCol}>
            <SelectorCard
              title="Field"
              value={activeFieldMeta ? `${activeFieldMeta.label} (${activeFieldMeta.unit})` : 'Select...'}
              icon={<BarChart2 size={15} color={COLORS.secondary} />}
              onPress={() => openModal('field')}
            />
          </View>
          <View style={styles.filterCol}>
            <SelectorCard
              title="Start Time"
              value={customStartTime ? new Date(customStartTime).toLocaleDateString() : timeRange.toUpperCase()}
              icon={<Clock size={15} color={COLORS.secondary} />}
              onPress={() => {
                if (Platform.OS === 'ios') {
                  setTempDate(customStartTime ? new Date(customStartTime) : new Date());
                  setModalType('time');
                  setModalVisible(true);
                } else {
                  setShowDatePicker(true);
                }
              }}
            />
          </View>
        </View>

        {/* Chart Panel */}
        <View style={styles.chartCard}>
          <Text style={[styles.chartMetaText, MONO_TEXT]} numberOfLines={1}>
            {selectedMac || '--'} · {selectedSensorName ? selectedSensorName.replace('SENSOR_', '') : '--'} ·{' '}
            {activeFieldMeta?.label || '--'} ({stats.total} pts)
          </Text>

          <View style={styles.chartWell}>
            {items.length === 0 ? (
              <View style={styles.chartEmpty}>
                <Text style={styles.chartEmptyText}>No data available for this selection.</Text>
              </View>
            ) : (
              <GiftedLineChart
                data={chartData}
                width={chartWidth}
                height={155}
                thickness={2}
                color={COLORS.primary}
                hideDataPoints
                startFillColor={COLORS.primary}
                endFillColor={COLORS.primary}
                startOpacity={0.14}
                endOpacity={0.0}
                yAxisColor={COLORS.borderSubtle}
                xAxisColor={COLORS.borderSubtle}
                yAxisTextStyle={{ color: COLORS.textMuted, fontSize: 10 }}
                rulesColor={COLORS.borderSubtle}
                rulesType="dashed"
                areaChart
                initialSpacing={0}
                spacing={chartWidth / Math.max(1, chartData.length - 1)}
                yAxisLabelWidth={38}
              />
            )}
          </View>
        </View>

        {/* Stats Strip */}
        <View style={styles.statsGrid}>
          <View style={styles.statCell}>
            <Text style={styles.statLabel}>AVERAGE</Text>
            <Text style={[styles.statValue, MONO_TEXT]}>
              {stats.avg.toFixed(2)} {activeFieldMeta?.unit || ''}
            </Text>
          </View>
          <View style={styles.statCell}>
            <Text style={styles.statLabel}>MIN</Text>
            <Text style={[styles.statValue, MONO_TEXT]}>
              {stats.min.toFixed(2)} {activeFieldMeta?.unit || ''}
            </Text>
          </View>
          <View style={styles.statCell}>
            <Text style={styles.statLabel}>MAX</Text>
            <Text style={[styles.statValue, MONO_TEXT]}>
              {stats.max.toFixed(2)} {activeFieldMeta?.unit || ''}
            </Text>
          </View>
          <View style={styles.statCell}>
            <Text style={styles.statLabel}>TIMESPAN</Text>
            <Text style={[styles.statValue, MONO_TEXT]}>{formatDuration(stats.spanMs)}</Text>
          </View>
        </View>
      </ScrollView>

      {/* Modal Picker */}
      <Modal visible={modalVisible} transparent animationType="fade">
        <TouchableWithoutFeedback onPress={() => setModalVisible(false)}>
          <View style={styles.modalOverlay}>
            <TouchableWithoutFeedback>
              <View style={styles.modalContent}>
                <Text style={styles.modalTitle}>
                  {modalType === 'mac' && 'Select MAC Address'}
                  {modalType === 'sensor' && 'Select Sensor'}
                  {modalType === 'field' && 'Select Field'}
                  {modalType === 'time' && 'Select Start Time'}
                </Text>

                <ScrollView style={styles.modalList} showsVerticalScrollIndicator={false}>
                  {modalType === 'mac' &&
                    macs.map((m) => (
                      <TouchableOpacity
                        key={m.mac}
                        style={[styles.modalItem, selectedMac === m.mac && styles.modalItemSelected]}
                        onPress={() => {
                          setSelectedMac(m.mac);
                          setModalVisible(false);
                        }}
                      >
                        <Text
                          style={[
                            styles.modalItemText,
                            MONO_TEXT,
                            selectedMac === m.mac && styles.modalItemTextSelected,
                          ]}
                        >
                          {m.mac}
                        </Text>
                      </TouchableOpacity>
                    ))}

                  {modalType === 'sensor' &&
                    availableSensors.map((s) => (
                      <TouchableOpacity
                        key={s}
                        style={[
                          styles.modalItem,
                          selectedSensorName === s && styles.modalItemSelected,
                        ]}
                        onPress={() => {
                          setSelectedSensorName(s);
                          setModalVisible(false);
                        }}
                      >
                        <Text
                          style={[
                            styles.modalItemText,
                            selectedSensorName === s && styles.modalItemTextSelected,
                          ]}
                        >
                          {s.replace('SENSOR_', '')}
                        </Text>
                      </TouchableOpacity>
                    ))}

                  {modalType === 'field' &&
                    availableFields.map((f) => (
                      <TouchableOpacity
                        key={f.key}
                        style={[
                          styles.modalItem,
                          selectedField === f.key && styles.modalItemSelected,
                        ]}
                        onPress={() => {
                          setSelectedField(f.key);
                          setModalVisible(false);
                        }}
                      >
                        <Text
                          style={[
                            styles.modalItemText,
                            selectedField === f.key && styles.modalItemTextSelected,
                          ]}
                        >
                          {f.label} ({f.unit})
                        </Text>
                      </TouchableOpacity>
                    ))}

                  {modalType === 'time' && Platform.OS === 'ios' && (
                    <View style={{ alignItems: 'center', paddingVertical: 16 }}>
                      <DateTimePicker
                        value={tempDate}
                        mode="datetime"
                        display="spinner"
                        themeVariant="dark"
                        textColor={COLORS.text}
                        onChange={(_event, selectedDate) => {
                          if (selectedDate) setTempDate(selectedDate);
                        }}
                      />
                      <TouchableOpacity
                        style={styles.confirmBtn}
                        onPress={() => {
                          setCustomStartTime(tempDate.getTime());
                          setTimeRange('custom');
                          setModalVisible(false);
                        }}
                      >
                        <Text style={styles.confirmBtnText}>Confirm</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </ScrollView>
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </Modal>

      {showDatePicker && Platform.OS === 'android' && (
        <DateTimePicker
          value={customStartTime ? new Date(customStartTime) : new Date()}
          mode="datetime"
          is24Hour
          display="default"
          onChange={(event, selectedDate) => {
            setShowDatePicker(false);
            if (event.type === 'set' && selectedDate) {
              setCustomStartTime(selectedDate.getTime());
              setTimeRange('custom');
            }
          }}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    justifyContent: 'center',
    alignItems: 'center',
  },
  scrollContent: { padding: 16, paddingBottom: 32 },
  rangeRow: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  rangePill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  rangePillActive: {
    backgroundColor: COLORS.primaryTint,
    borderColor: COLORS.primaryBorder,
  },
  rangeText: { fontSize: 11.5, fontWeight: '600', color: COLORS.secondary },
  rangeTextActive: { color: COLORS.primary },
  filterGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' },
  filterCol: { width: '48.5%', marginBottom: 10 },
  chartCard: {
    backgroundColor: COLORS.surface,
    borderRadius: SIZES.radius,
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginBottom: 12,
  },
  chartMetaText: { fontSize: 11.5, color: COLORS.textMuted, marginBottom: 10 },
  chartWell: {
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    paddingVertical: 10,
    paddingHorizontal: 6,
    minHeight: 165,
    justifyContent: 'center',
    overflow: 'hidden',
  },
  chartEmpty: { alignItems: 'center', justifyContent: 'center', paddingVertical: 40 },
  chartEmptyText: { color: COLORS.textMuted, fontSize: 13 },
  statsGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 8 },
  statCell: {
    width: '48.5%',
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    padding: 12,
  },
  statLabel: {
    color: COLORS.textMuted,
    fontSize: 10,
    fontWeight: '600',
    letterSpacing: 0.6,
    marginBottom: 4,
  },
  statValue: { color: COLORS.textMain, fontSize: 15, fontWeight: '700' },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(5, 8, 15, 0.72)',
    justifyContent: 'flex-end',
  },
  modalContent: {
    backgroundColor: COLORS.surface,
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
    borderTopWidth: 1,
    borderColor: COLORS.borderStrong,
    padding: 16,
    maxHeight: Dimensions.get('window').height * 0.65,
  },
  modalTitle: { fontSize: 15, fontWeight: '600', color: COLORS.textMain, marginBottom: 12 },
  modalList: { paddingBottom: 20 },
  modalItem: {
    paddingVertical: 12,
    paddingHorizontal: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderSubtle,
    borderRadius: 6,
  },
  modalItemSelected: {
    backgroundColor: COLORS.primaryTint,
    borderBottomColor: 'transparent',
  },
  modalItemText: { fontSize: 13.5, color: COLORS.textMain },
  modalItemTextSelected: { color: COLORS.primary, fontWeight: '600' },
  confirmBtn: {
    marginTop: 14,
    backgroundColor: COLORS.primary,
    paddingHorizontal: 28,
    paddingVertical: 10,
    borderRadius: 8,
  },
  confirmBtnText: { color: '#082032', fontSize: 13.5, fontWeight: '700' },
});
