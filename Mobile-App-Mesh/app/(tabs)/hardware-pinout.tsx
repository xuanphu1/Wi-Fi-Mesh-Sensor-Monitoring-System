import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AppHeader from '../../src/components/AppHeader';
import { COLORS, MONO_TEXT, SIZES } from '../../src/constants/theme';

type PinType = 'POWER' | 'GND' | 'BUS' | 'GPIO';

type PinEntry = {
  pin: string;
  signal: string;
  gpio: string;
  type: PinType;
  note: string;
};

type BoardSection = {
  id: string;
  label: string;
  subtitle: string;
  pins: PinEntry[];
};

const TYPE_COLOR: Record<PinType, { text: string; bg: string; border: string }> = {
  POWER: { text: COLORS.error, bg: COLORS.errorDark, border: COLORS.errorBorder },
  GND: { text: COLORS.secondary, bg: 'rgba(148,163,184,0.10)', border: COLORS.border },
  BUS: { text: COLORS.primary, bg: COLORS.primaryTint, border: COLORS.primaryBorder },
  GPIO: { text: COLORS.success, bg: COLORS.successDark, border: COLORS.successBorder },
};

const PINOUT_SECTIONS: BoardSection[] = [
  {
    id: 'node-sd',
    label: 'MSEMS-Node · SD & Bus',
    subtitle: 'ESP32 WROOM · SPI3_HOST (SD) · I2C0 · UART2',
    pins: [
      { pin: 'SD_MISO', signal: 'SDO / DAT0', gpio: 'GPIO 34', type: 'BUS', note: 'Input-only + 10k pull-up R15' },
      { pin: 'SD_MOSI', signal: 'SDI / CMD', gpio: 'GPIO 18', type: 'BUS', note: '10k pull-up R13' },
      { pin: 'SD_SCK', signal: 'CLK', gpio: 'GPIO 19', type: 'BUS', note: '10k pull-up R12' },
      { pin: 'SD_CS', signal: 'CS / DAT3', gpio: 'GPIO 23', type: 'BUS', note: '10k pull-up R14' },
      { pin: 'I2C_SDA', signal: 'OLED + DS3231 + Sensors', gpio: 'GPIO 21', type: 'BUS', note: '400 kHz I2C bus' },
      { pin: 'I2C_SCL', signal: 'OLED + DS3231 + Sensors', gpio: 'GPIO 22', type: 'BUS', note: '400 kHz I2C bus' },
      { pin: 'UART2_TX', signal: 'Gateway / Sensor TX', gpio: 'GPIO 16', type: 'BUS', note: '921600 bps (Root) / 9600 bps' },
      { pin: 'UART2_RX', signal: 'Gateway / Sensor RX', gpio: 'GPIO 17', type: 'BUS', note: '3.3V TTL logic max' },
      { pin: 'PWR_3V3', signal: '3.3V Switched Rail', gpio: 'GPIO 12', type: 'POWER', note: 'MOSFET high-active' },
      { pin: 'PWR_5V', signal: '5.0V Switched Rail', gpio: 'GPIO 14', type: 'POWER', note: 'MOSFET high-active' },
    ],
  },
  {
    id: 'node-ext',
    label: 'MSEMS-Node · Sensor Ports',
    subtitle: 'SPI2 Peripheral · Pulse · Actuators · Buttons',
    pins: [
      { pin: 'SPI_MISO', signal: 'Sensor SPI MISO', gpio: 'GPIO 4', type: 'BUS', note: 'SPI2_HOST peripheral' },
      { pin: 'SPI_MOSI', signal: 'Sensor SPI MOSI', gpio: 'GPIO 13', type: 'BUS', note: 'SPI2_HOST peripheral' },
      { pin: 'SPI_SCK', signal: 'Sensor SPI CLK', gpio: 'GPIO 15', type: 'BUS', note: 'SPI2_HOST peripheral' },
      { pin: 'SPI_CS', signal: 'Sensor SPI CS', gpio: 'GPIO 5', type: 'BUS', note: 'SPI2_HOST peripheral' },
      { pin: 'PULSE_1', signal: 'Pulse / DS3231 1-PPS', gpio: 'GPIO 26', type: 'GPIO', note: 'Auto-detected 1 Hz PPS' },
      { pin: 'PULSE_2', signal: 'Pulse / DHT Input', gpio: 'GPIO 25', type: 'GPIO', note: 'Digital input / interrupt' },
      { pin: 'ACT_1..3', signal: 'Relay / Load Outputs', gpio: 'GPIO 33/27/32', type: 'GPIO', note: '3.3V logic drive' },
      { pin: 'BAT_ADC', signal: 'Battery Divider', gpio: 'GPIO 36', type: 'POWER', note: 'ADC1_CH0' },
    ],
  },
  {
    id: 'gw-pins',
    label: 'Gateway-Mesh · PCB Pinout',
    subtitle: 'ESP32 WROOM · SD (SPI2) · ILI9341 TFT (SPI3) · UART',
    pins: [
      { pin: 'MISO1', signal: 'SD Card MISO', gpio: 'GPIO 18', type: 'BUS', note: 'SPI2_HOST + 10k R22' },
      { pin: 'MOSI1', signal: 'SD Card MOSI', gpio: 'GPIO 5', type: 'BUS', note: 'SPI2_HOST + 10k R20' },
      { pin: 'SCK1', signal: 'SD Card CLK', gpio: 'GPIO 19', type: 'BUS', note: 'SPI2_HOST + 10k R19' },
      { pin: 'CS_SD', signal: 'SD Card CS', gpio: 'GPIO 23', type: 'BUS', note: 'SPI2_HOST + 10k R21' },
      { pin: 'TX2 / RX2', signal: 'UART to Mesh Root', gpio: 'GPIO 17 / 16', type: 'BUS', note: '921600 bps MSBIN' },
      { pin: 'TFT_SPI', signal: 'ILI9341 CLK/MOSI/DC/CS', gpio: '25/26/27/12', type: 'BUS', note: 'SPI3_HOST 26 MHz' },
      { pin: 'TFT_CTL', signal: 'ILI9341 RST / BL / PWR', gpio: '14 / 33 / 2', type: 'POWER', note: 'High-side load switch' },
      { pin: 'I2C', signal: 'DS3231 + PCF8574', gpio: 'GPIO 21 / 22', type: 'BUS', note: '100 kHz I2C0' },
    ],
  },
];

export default function HardwarePinoutScreen() {
  const [selectedId, setSelectedId] = useState(PINOUT_SECTIONS[0].id);
  const section = PINOUT_SECTIONS.find((s) => s.id === selectedId) || PINOUT_SECTIONS[0];

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <AppHeader title="Hardware Pinout" subtitle="ESP32 PCB reference (Node & Gateway)" />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* Board / Port Selector */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabRow}>
          {PINOUT_SECTIONS.map((s) => {
            const active = s.id === selectedId;
            return (
              <TouchableOpacity
                key={s.id}
                style={[styles.tabBtn, active && styles.tabBtnActive]}
                onPress={() => setSelectedId(s.id)}
                activeOpacity={0.7}
              >
                <Text style={[styles.tabText, active && styles.tabTextActive]}>{s.label}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        <View style={styles.panel}>
          <Text style={styles.sectionTitle}>{section.label}</Text>
          <Text style={[styles.sectionSub, MONO_TEXT]}>{section.subtitle}</Text>

          <View style={styles.tableHeader}>
            <Text style={[styles.colHeader, { width: 82 }]}>NET</Text>
            <Text style={[styles.colHeader, { flex: 1 }]}>FUNCTION</Text>
            <Text style={[styles.colHeader, { width: 96, textAlign: 'right' }]}>GPIO</Text>
          </View>

          {section.pins.map((p) => {
            const tc = TYPE_COLOR[p.type];
            return (
              <View key={p.pin} style={styles.pinRow}>
                <View style={{ width: 82 }}>
                  <View style={[styles.pinBadge, { backgroundColor: tc.bg, borderColor: tc.border }]}>
                    <Text style={[styles.pinBadgeText, MONO_TEXT, { color: tc.text }]} numberOfLines={1}>
                      {p.pin}
                    </Text>
                  </View>
                </View>
                <View style={{ flex: 1, paddingHorizontal: 6 }}>
                  <Text style={styles.sigName}>{p.signal}</Text>
                  <Text style={styles.sigNote}>{p.note}</Text>
                </View>
                <Text style={[styles.gpioText, MONO_TEXT]}>{p.gpio}</Text>
              </View>
            );
          })}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  scrollContent: { padding: 16, paddingBottom: 32, gap: 12 },
  tabRow: { gap: 8, paddingBottom: 2 },
  tabBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  tabBtnActive: {
    backgroundColor: COLORS.primaryTint,
    borderColor: COLORS.primaryBorder,
  },
  tabText: { fontSize: 12, fontWeight: '600', color: COLORS.secondary },
  tabTextActive: { color: COLORS.primary },
  panel: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    padding: 14,
  },
  sectionTitle: { fontSize: 15, fontWeight: '600', color: COLORS.textMain, marginBottom: 2 },
  sectionSub: { fontSize: 11, color: COLORS.textMuted, marginBottom: 14 },
  tableHeader: {
    flexDirection: 'row',
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  colHeader: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.textMuted,
    letterSpacing: 0.7,
  },
  pinRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderSubtle,
  },
  pinBadge: {
    alignSelf: 'flex-start',
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 5,
    borderWidth: 1,
  },
  pinBadgeText: { fontSize: 10.5, fontWeight: '700' },
  sigName: { fontSize: 12.5, fontWeight: '600', color: COLORS.textMain },
  sigNote: { fontSize: 11, color: COLORS.textMuted, marginTop: 1 },
  gpioText: {
    width: 96,
    textAlign: 'right',
    fontSize: 11.5,
    fontWeight: '600',
    color: COLORS.textMain,
  },
});
