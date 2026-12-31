import React, { useMemo, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AlertTriangle, Cpu, Search, Zap, Cable } from 'lucide-react-native';
import AppHeader from '../../src/components/AppHeader';
import { COLORS, MONO_TEXT, SIZES } from '../../src/constants/theme';
import { useTr } from '../../src/store/useLanguageStore';

type PinTypeKey = 'POWER' | 'GND' | 'BUS' | 'ACTUATOR' | 'PULSE';

type PinMeta = {
  pin: number;
  isSquare: boolean;
  name: string;
  type: PinTypeKey;
  voltage: string;
  descEn: string;
  descVi: string;
  warnEn: string;
  warnVi: string;
};

type PortDef = {
  id: 'port1' | 'port2' | 'port3';
  name: string;
  titleEn: string;
  titleVi: string;
  badge: string;
  recommended: string;
  pins: PinMeta[];
};

const PIN_TYPES: Record<
  PinTypeKey,
  { en: string; vi: string; color: string; bg: string; border: string }
> = {
  POWER: {
    en: 'Power Rail',
    vi: 'Đường nguồn',
    color: '#EF4444',
    bg: 'rgba(239, 68, 68, 0.14)',
    border: 'rgba(239, 68, 68, 0.42)',
  },
  GND: {
    en: 'Ground (0V)',
    vi: 'Mass (0V)',
    color: '#94A3B8',
    bg: 'rgba(148, 163, 184, 0.14)',
    border: 'rgba(148, 163, 184, 0.35)',
  },
  BUS: {
    en: 'Serial / I2C / SPI Bus',
    vi: 'Bus UART / I2C / SPI',
    color: '#38BDF8',
    bg: 'rgba(56, 189, 248, 0.14)',
    border: 'rgba(56, 189, 248, 0.42)',
  },
  ACTUATOR: {
    en: 'Actuator Output',
    vi: 'Ngõ ra Actuator',
    color: '#A78BFA',
    bg: 'rgba(167, 139, 250, 0.14)',
    border: 'rgba(167, 139, 250, 0.42)',
  },
  PULSE: {
    en: 'Pulse / Interrupt GPIO',
    vi: 'Đếm xung / Ngắt GPIO',
    color: '#22C55E',
    bg: 'rgba(34, 197, 94, 0.14)',
    border: 'rgba(34, 197, 94, 0.42)',
  },
};

const PORTS_DATA: PortDef[] = [
  {
    id: 'port1',
    name: 'Port 1 (IDC2)',
    titleEn: 'Serial UART, I2C & Actuator 1',
    titleVi: 'UART nối tiếp, I2C & Actuator 1',
    badge: 'UART2 / I2C / Relay 1',
    recommended: 'PMS7003 PM2.5, MH-Z14A CO2, RS485 Modbus, SHT30, BME280, Relay / Valve 1',
    pins: [
      {
        pin: 1,
        isSquare: true,
        name: 'ActivePower',
        type: 'POWER',
        voltage: '3.3V / 5.0V (Switched)',
        descEn: 'MOSFET-switched power rail controlled by ESP32. Allows cutting sensor idle draw during Deep Sleep.',
        descVi: 'Đường nguồn đóng/ngắt qua MOSFET do ESP32 điều khiển. Cho phép cắt nguồn cảm biến khi Deep Sleep.',
        warnEn: 'Do not back-feed external power into this pin. Keep continuous load below 500 mA.',
        warnVi: 'Không cấp ngược nguồn ngoài vào chân này. Giữ dòng tải liên tục dưới 500 mA.',
      },
      {
        pin: 2,
        isSquare: false,
        name: 'RX2',
        type: 'BUS',
        voltage: '3.3V TTL',
        descEn: 'ESP32 UART2 receive input for serial sensors (PMS7003, MH-Z19B, GPS, RS485 transceivers).',
        descVi: 'Ngõ nhận UART2 của ESP32 cho cảm biến nối tiếp (PMS7003, MH-Z14A/19B, GPS, RS485).',
        warnEn: '3.3V logic maximum. Use a level shifter or resistor divider for 5V UART outputs.',
        warnVi: 'Tối đa mức logic 3.3V. Dùng mạch chuyển mức hoặc cầu phân áp với tín hiệu UART 5V.',
      },
      {
        pin: 3,
        isSquare: false,
        name: 'SDA',
        type: 'BUS',
        voltage: '3.3V I2C Data',
        descEn: 'Shared I2C bidirectional data line with onboard pull-up resistors.',
        descVi: 'Đường dữ liệu I2C dùng chung (đã có điện trở kéo lên trên mạch).',
        warnEn: 'Multiple I2C sensors can share this bus provided each has a unique 7-bit address.',
        warnVi: 'Nhiều cảm biến I2C có thể dùng chung bus nếu khác địa chỉ 7-bit.',
      },
      {
        pin: 4,
        isSquare: false,
        name: 'TX2',
        type: 'BUS',
        voltage: '3.3V TTL',
        descEn: 'ESP32 UART2 transmit output for sending sensor commands or Modbus queries.',
        descVi: 'Ngõ phát UART2 của ESP32 để gửi lệnh cấu hình cảm biến hoặc truy vấn Modbus.',
        warnEn: 'Never short directly to VCC or GND.',
        warnVi: 'Tuyệt đối không chập thẳng lên VCC hoặc GND.',
      },
      {
        pin: 5,
        isSquare: false,
        name: 'SCL',
        type: 'BUS',
        voltage: '3.3V I2C Clock',
        descEn: 'Shared I2C clock line supporting 100 kHz standard and 400 kHz fast mode.',
        descVi: 'Đường xung nhịp I2C dùng chung, hỗ trợ 100 kHz chuẩn và 400 kHz nhanh.',
        warnEn: 'Keep cable runs under 50 cm to avoid clock edge degradation.',
        warnVi: 'Giữ dây dẫn dưới 50 cm để tránh méo xung clock.',
      },
      {
        pin: 6,
        isSquare: false,
        name: 'Actuator1',
        type: 'ACTUATOR',
        voltage: '3.3V Logic / PWM',
        descEn: 'Control signal for Relay 1, MOSFET switch, or PWM load driver.',
        descVi: 'Tín hiệu điều khiển cho Relay 1, khóa MOSFET hoặc tải PWM.',
        warnEn: 'Logic-level drive only; always use a transistor/optocoupler stage and flyback diode for inductive coils.',
        warnVi: 'Chỉ xuất tín hiệu logic; luôn dùng opto/transistor và diode chống ngược cho tải cuộn dây.',
      },
      {
        pin: 7,
        isSquare: false,
        name: 'GND',
        type: 'GND',
        voltage: '0V',
        descEn: 'Common system ground reference shared across all sensors and peripherals.',
        descVi: 'Mass chung toàn hệ thống cho mọi cảm biến và ngoại vi.',
        warnEn: 'Ensure low-impedance ground continuity for accurate measurements.',
        warnVi: 'Đảm bảo dây mass tiếp xúc tốt để phép đo chính xác.',
      },
      {
        pin: 8,
        isSquare: false,
        name: '5V_Peri',
        type: 'POWER',
        voltage: '+5.0V DC',
        descEn: 'Primary +5V peripheral power rail for dust sensor fans, CO2 modules, and RS485 drivers.',
        descVi: 'Đường nguồn ngoại vi +5V chính cho quạt cảm biến bụi, CO2 và mạch RS485.',
        warnEn: 'Maximum current depends on upstream USB / solar power supply.',
        warnVi: 'Dòng tải tối đa phụ thuộc nguồn cấp đầu vào (USB / pin / solar).',
      },
      {
        pin: 9,
        isSquare: false,
        name: '+3V3_Peri',
        type: 'POWER',
        voltage: '+3.3V Regulated',
        descEn: 'Regulated +3.3V power supply for digital I2C/SPI sensor ICs (SHT3x, BME280, AHT10).',
        descVi: 'Nguồn ổn áp +3.3V cho các cảm biến số I2C/SPI (SHT3x, BME280, AHT10).',
        warnEn: 'Never bridge +3V3_Peri to 5V_Peri — doing so will permanently damage 3.3V ICs.',
        warnVi: 'Tuyệt đối không chập +3V3_Peri với 5V_Peri — sẽ cháy ngay IC 3.3V.',
      },
      {
        pin: 10,
        isSquare: false,
        name: '5V_Peri',
        type: 'POWER',
        voltage: '+5.0V DC',
        descEn: 'Secondary +5V peripheral pin tied in parallel with Pin 8 to double current capacity.',
        descVi: 'Chân nguồn +5V thứ hai nối song song với chân 8 để tăng khả năng chịu dòng.',
        warnEn: 'Shared rail with Pin 8.',
        warnVi: 'Nối chung rail với chân 8.',
      },
    ],
  },
  {
    id: 'port2',
    name: 'Port 2',
    titleEn: 'Pulse Counter, Interrupt GPIO & Actuator 2',
    titleVi: 'Đếm xung, Ngắt GPIO & Actuator 2',
    badge: 'Pulse / Flow / Rain / Relay 2',
    recommended: 'YF-S201 Hall Flow Sensor, Tipping-Bucket Rain Gauge, Float Switch, SHT30, BME280, Relay / Valve 2',
    pins: [
      {
        pin: 1,
        isSquare: true,
        name: 'ActivePower',
        type: 'POWER',
        voltage: '3.3V / 5.0V (Switched)',
        descEn: 'Switched sensor supply rail for low-power duty cycling.',
        descVi: 'Nguồn cảm biến đóng/ngắt tiết kiệm năng lượng.',
        warnEn: 'Maximum load 500 mA.',
        warnVi: 'Dòng tải tối đa 500 mA.',
      },
      {
        pin: 2,
        isSquare: false,
        name: 'Actuator2',
        type: 'ACTUATOR',
        voltage: '3.3V Logic / PWM',
        descEn: 'Control output for Actuator Channel 2 (solenoid valve, dosing pump, or alarm).',
        descVi: 'Ngõ ra điều khiển kênh Actuator 2 (van điện từ, bơm định lượng, còi báo).',
        warnEn: 'Drive through an isolated relay module or MOSFET driver.',
        warnVi: 'Điều khiển qua module relay cách ly hoặc mạch lái MOSFET.',
      },
      {
        pin: 3,
        isSquare: false,
        name: 'SDA',
        type: 'BUS',
        voltage: '3.3V I2C Data',
        descEn: 'Shared system I2C Data bus.',
        descVi: 'Đường dữ liệu I2C dùng chung của hệ thống.',
        warnEn: 'Supports parallel I2C sensors with distinct addresses.',
        warnVi: 'Hỗ trợ đấu song song nhiều cảm biến I2C khác địa chỉ.',
      },
      {
        pin: 4,
        isSquare: false,
        name: 'Pulse/GPIO_1',
        type: 'PULSE',
        voltage: '3.3V Interrupt',
        descEn: 'Hardware pulse counter / external interrupt input channel 1 (ideal for Hall-effect water flow meters).',
        descVi: 'Ngõ vào đếm xung phần cứng / ngắt ngoài kênh 1 (tối ưu cho cảm biến lưu lượng nước Hall).',
        warnEn: 'Divide 5V pulse outputs down to 3.3V before connecting.',
        warnVi: 'Cần phân áp xung 5V xuống 3.3V trước khi nối vào.',
      },
      {
        pin: 5,
        isSquare: false,
        name: 'SCL',
        type: 'BUS',
        voltage: '3.3V I2C Clock',
        descEn: 'Shared system I2C Clock bus (100–400 kHz).',
        descVi: 'Đường xung nhịp I2C dùng chung (100–400 kHz).',
        warnEn: 'Keep wire length minimal.',
        warnVi: 'Giữ dây dẫn ngắn nhất có thể.',
      },
      {
        pin: 6,
        isSquare: false,
        name: 'Pulse/GPIO_2',
        type: 'PULSE',
        voltage: '3.3V Interrupt',
        descEn: 'Hardware pulse counter / GPIO channel 2 (ideal for tipping-bucket rain gauges or level switches).',
        descVi: 'Ngõ vào đếm xung / GPIO kênh 2 (phù hợp gầu đo mưa hoặc công tắc phao mực nước).',
        warnEn: 'Maximum input voltage 3.3V.',
        warnVi: 'Điện áp vào tối đa 3.3V.',
      },
      {
        pin: 7,
        isSquare: false,
        name: 'GND',
        type: 'GND',
        voltage: '0V',
        descEn: 'Common system ground.',
        descVi: 'Mass chung toàn hệ thống.',
        warnEn: 'Verify solid ground connection.',
        warnVi: 'Kiểm tra kết nối mass chắc chắn.',
      },
      {
        pin: 8,
        isSquare: false,
        name: '5V_Peri',
        type: 'POWER',
        voltage: '+5.0V DC',
        descEn: '5V peripheral supply for Hall sensors or auxiliary logic.',
        descVi: 'Nguồn +5V cho cảm biến Hall hoặc mạch logic phụ.',
        warnEn: 'Monitor aggregate load current.',
        warnVi: 'Theo dõi tổng dòng tải tiêu thụ.',
      },
      {
        pin: 9,
        isSquare: false,
        name: '+3V3_Peri',
        type: 'POWER',
        voltage: '+3.3V Regulated',
        descEn: 'Regulated 3.3V rail for digital sensor modules.',
        descVi: 'Nguồn ổn áp +3.3V cho các module cảm biến số.',
        warnEn: 'Do not short to 5V.',
        warnVi: 'Không chập sang 5V.',
      },
      {
        pin: 10,
        isSquare: false,
        name: '5V_Peri',
        type: 'POWER',
        voltage: '+5.0V DC',
        descEn: 'Parallel +5V power pin tied to Pin 8.',
        descVi: 'Chân nguồn +5V nối song song với chân 8.',
        warnEn: 'Shared rail with Pin 8.',
        warnVi: 'Nối chung rail với chân 8.',
      },
    ],
  },
  {
    id: 'port3',
    name: 'Port 3 (IDC3)',
    titleEn: 'High-Speed SPI & Actuator 3',
    titleVi: 'SPI tốc độ cao & Actuator 3',
    badge: 'SPI / LoRa / SD / Relay 3',
    recommended: 'SX1278 / SX1262 LoRa Module, MicroSD SPI Logger, ST7789 TFT Display, MCP2515 CAN, Relay 3',
    pins: [
      {
        pin: 1,
        isSquare: true,
        name: 'ActivePower',
        type: 'POWER',
        voltage: '3.3V / 5.0V (Switched)',
        descEn: 'Switched power rail for shutting down SPI peripherals during sleep.',
        descVi: 'Nguồn đóng/ngắt cho phép tắt ngoại vi SPI khi ngủ.',
        warnEn: 'Maximum load 500 mA.',
        warnVi: 'Dòng tải tối đa 500 mA.',
      },
      {
        pin: 2,
        isSquare: false,
        name: 'MOSI',
        type: 'BUS',
        voltage: '3.3V SPI',
        descEn: 'SPI Master Out Slave In data line.',
        descVi: 'Đường dữ liệu SPI Master Out Slave In.',
        warnEn: '3.3V logic level.',
        warnVi: 'Mức logic 3.3V.',
      },
      {
        pin: 3,
        isSquare: false,
        name: 'CS/NSS',
        type: 'BUS',
        voltage: '3.3V Active-Low',
        descEn: 'SPI Chip Select (active low) to enable the attached SPI device.',
        descVi: 'Chân chọn chip SPI (tích cực mức thấp) kích hoạt thiết bị SPI.',
        warnEn: 'Each SPI device requires a dedicated CS line.',
        warnVi: 'Mỗi thiết bị SPI cần một chân CS riêng.',
      },
      {
        pin: 4,
        isSquare: false,
        name: 'SCK',
        type: 'BUS',
        voltage: '3.3V SPI Clock',
        descEn: 'Synchronous SPI clock generated by ESP32 (1–20 MHz).',
        descVi: 'Xung nhịp SPI đồng bộ do ESP32 phát (1–20 MHz).',
        warnEn: 'Keep high-frequency traces short and away from noisy power lines.',
        warnVi: 'Giữ dây tín hiệu tốc độ cao ngắn và tránh xa dây nguồn nhiễu.',
      },
      {
        pin: 5,
        isSquare: false,
        name: 'Actuator3',
        type: 'ACTUATOR',
        voltage: '3.3V Logic / PWM',
        descEn: 'Control output for Actuator Channel 3 (Relay 3 / siren / beacon).',
        descVi: 'Ngõ ra điều khiển kênh Actuator 3 (Relay 3 / còi / đèn cảnh báo).',
        warnEn: 'Use optocoupler isolation for inductive loads.',
        warnVi: 'Dùng opto cách ly với tải cảm kháng.',
      },
      {
        pin: 6,
        isSquare: false,
        name: 'MISO',
        type: 'BUS',
        voltage: '3.3V SPI',
        descEn: 'SPI Master In Slave Out return line.',
        descVi: 'Đường nhận dữ liệu SPI Master In Slave Out.',
        warnEn: '3.3V logic level.',
        warnVi: 'Mức logic 3.3V.',
      },
      {
        pin: 7,
        isSquare: false,
        name: 'GND',
        type: 'GND',
        voltage: '0V',
        descEn: 'Common system ground required for reliable high-speed SPI framing.',
        descVi: 'Mass chung bắt buộc để truyền khung SPI tốc độ cao ổn định.',
        warnEn: 'Always tie GND firmly before applying power.',
        warnVi: 'Luôn nối GND chắc chắn trước khi cấp nguồn.',
      },
      {
        pin: 8,
        isSquare: false,
        name: '5V_Peri',
        type: 'POWER',
        voltage: '+5.0V DC',
        descEn: '5V supply for displays or modules with onboard 3.3V LDO regulators.',
        descVi: 'Nguồn +5V cho màn hình hoặc module có sẵn ổn áp 3.3V LDO.',
        warnEn: 'Verify peripheral logic tolerance before wiring.',
        warnVi: 'Kiểm tra mức chịu áp logic của module trước khi nối.',
      },
      {
        pin: 9,
        isSquare: false,
        name: '+3V3_Peri',
        type: 'POWER',
        voltage: '+3.3V Regulated',
        descEn: 'Clean 3.3V supply required by RF modules such as SX1278 LoRa.',
        descVi: 'Nguồn 3.3V sạch dành cho module RF như SX1278 LoRa.',
        warnEn: 'Never connect 5V to SX1278 / SX1262 RF modules.',
        warnVi: 'Tuyệt đối không cấp 5V cho module RF SX1278 / SX1262.',
      },
      {
        pin: 10,
        isSquare: false,
        name: '5V_Peri',
        type: 'POWER',
        voltage: '+5.0V DC',
        descEn: 'Parallel +5V peripheral power pin.',
        descVi: 'Chân nguồn +5V ngoại vi nối song song.',
        warnEn: 'Shared rail with Pin 8.',
        warnVi: 'Nối chung rail với chân 8.',
      },
    ],
  },
];

const SENSOR_WIRING_GUIDES = [
  {
    sensorName: 'SHT30 / BME280 / AHT10',
    categoryEn: 'Temperature, Humidity & Pressure (I2C)',
    categoryVi: 'Nhiệt độ, Độ ẩm & Áp suất (I2C)',
    recommendedPort: 'Port 1 / Port 2',
    wiring: [
      { pinName: 'VCC', target: 'Pin 9 (+3V3_Peri)' },
      { pinName: 'GND', target: 'Pin 7 (GND)' },
      { pinName: 'SDA', target: 'Pin 3 (SDA)' },
      { pinName: 'SCL', target: 'Pin 5 (SCL)' },
    ],
    notesEn: 'Multiple I2C sensors can be daisy-chained using distinct hex addresses (e.g., SHT30 0x44, BME280 0x76).',
    notesVi: 'Có thể mắc song song nhiều cảm biến I2C miễn khác địa chỉ hex (vd: SHT30 0x44, BME280 0x76).',
  },
  {
    sensorName: 'YF-S201 Water Flow Sensor',
    categoryEn: 'Hall-Effect Pulse Counter',
    categoryVi: 'Cảm biến lưu lượng nước (Xung Hall)',
    recommendedPort: 'Port 2',
    wiring: [
      { pinName: 'Red (VCC)', target: 'Pin 8 (5V_Peri)' },
      { pinName: 'Black (GND)', target: 'Pin 7 (GND)' },
      { pinName: 'Yellow (Pulse)', target: 'Pin 4 (Pulse/GPIO_1)' },
    ],
    notesEn: 'Flow rate formula: f = 7.5 × Q (L/min). Use a voltage divider if signal output exceeds 3.3V.',
    notesVi: 'Công thức lưu lượng: f = 7.5 × Q (L/phút). Dùng cầu phân áp nếu xung ra vượt quá 3.3V.',
  },
  {
    sensorName: 'Tipping-Bucket Rain Gauge',
    categoryEn: 'Precipitation Counter',
    categoryVi: 'Gầu đo lượng mưa',
    recommendedPort: 'Port 2',
    wiring: [
      { pinName: 'Lead 1', target: 'Pin 6 (Pulse/GPIO_2)' },
      { pinName: 'Lead 2', target: 'Pin 7 (GND)' },
    ],
    notesEn: 'Each tip equals 0.2 mm rainfall. Firmware applies a 50 ms hardware/software debounce window.',
    notesVi: 'Mỗi lần lật gầu tương đương 0.2 mm mưa. Firmware tự động chống dội 50 ms.',
  },
  {
    sensorName: 'PMS7003 / PMS5003 Plantower',
    categoryEn: 'Particulate Matter (PM1.0 / PM2.5 / PM10)',
    categoryVi: 'Cảm biến bụi mịn (PM1.0 / PM2.5 / PM10)',
    recommendedPort: 'Port 1 (UART2)',
    wiring: [
      { pinName: 'VCC (Pin 1, 2)', target: 'Pin 8 (5V_Peri)' },
      { pinName: 'GND (Pin 3, 4)', target: 'Pin 7 (GND)' },
      { pinName: 'TXD (Pin 9)', target: 'Pin 2 (RX2)' },
      { pinName: 'RXD (Pin 7)', target: 'Pin 4 (TX2)' },
    ],
    notesEn: 'Default 9600 bps 8N1. Use Pin 1 (ActivePower) to cut fan draw during sleep intervals.',
    notesVi: 'Mặc định 9600 bps 8N1. Dùng chân 1 (ActivePower) để cắt nguồn quạt khi nghỉ.',
  },
  {
    sensorName: 'SX1278 / SX1262 LoRa Module',
    categoryEn: 'Long-Range RF Transceiver (SPI)',
    categoryVi: 'Module thu phát RF tầm xa (SPI)',
    recommendedPort: 'Port 3 (SPI)',
    wiring: [
      { pinName: 'VCC', target: 'Pin 9 (+3V3_Peri)' },
      { pinName: 'GND', target: 'Pin 7 (GND)' },
      { pinName: 'MOSI / MISO', target: 'Pin 2 / Pin 6' },
      { pinName: 'SCK / NSS', target: 'Pin 4 / Pin 3' },
    ],
    notesEn: 'Strictly 3.3V supply. Supports 1–5 km backhaul links outside standard Wi-Fi Mesh coverage.',
    notesVi: 'Bắt buộc dùng nguồn 3.3V. Hỗ trợ truyền xa 1–5 km ngoài vùng phủ Wi-Fi Mesh.',
  },
  {
    sensorName: 'Relay / Solenoid Valve / Alarm',
    categoryEn: 'Hardware Actuators',
    categoryVi: 'Cơ cấu chấp hành (Relay / Van / Còi)',
    recommendedPort: 'Port 1, 2, 3',
    wiring: [
      { pinName: 'Signal IN', target: 'P1:Pin6 / P2:Pin2 / P3:Pin5' },
      { pinName: 'VCC Logic', target: 'Pin 8 (5V) / Pin 9 (3.3V)' },
      { pinName: 'GND', target: 'Pin 7 (GND)' },
    ],
    notesEn: 'Always use optocoupler-isolated relay boards with flyback diodes to prevent MCU brownouts.',
    notesVi: 'Luôn dùng module relay có opto cách ly và diode bảo vệ để tránh sụt áp reset MCU.',
  },
];

const GATEWAY_PINS = [
  { signal: 'UART2 RX / TX (Root Bridge)', gpio: 'GPIO 16 / 17', note: '921600 bps MSBIN v4/v5' },
  { signal: 'ILI9341 TFT (HSPI)', gpio: 'CLK 14 · MOSI 13 · CS 15 · DC 2', note: '240×320 Live Scope' },
  { signal: 'SD Card (VSPI)', gpio: 'MISO 18 · MOSI 5 · CLK 19 · CS 23', note: 'FAT32 Ring-Buffer Logger' },
  { signal: 'I2C Bus (DS3231 / IP5306)', gpio: 'SDA 21 · SCL 22', note: '400 kHz RTC + PMIC' },
  { signal: 'Node Internal SD (VSPI)', gpio: 'MISO 34 (10k PU) · MOSI 18 · CLK 19 · CS 23', note: 'MSEMS Node PCB' },
  { signal: 'Node Power Rails & PPS', gpio: '5V GPIO 14 · 3V3 GPIO 27 · 1-PPS GPIO 26', note: 'MOSFET + DS3231 SQW' },
];

export default function HardwarePinoutScreen() {
  const { tr } = useTr();
  const [selectedTab, setSelectedTab] = useState<'port1' | 'port2' | 'port3' | 'gateway'>('port1');
  const [selectedPinNum, setSelectedPinNum] = useState(1);
  const [searchQuery, setSearchQuery] = useState('');

  const activePort = useMemo(
    () => PORTS_DATA.find((p) => p.id === selectedTab) || PORTS_DATA[0],
    [selectedTab]
  );

  const activePin = useMemo(
    () => activePort.pins.find((p) => p.pin === selectedPinNum) || activePort.pins[0],
    [activePort, selectedPinNum]
  );

  const isPinMatched = (pin: PinMeta) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return false;
    return (
      pin.name.toLowerCase().includes(q) ||
      pin.type.toLowerCase().includes(q) ||
      pin.voltage.toLowerCase().includes(q) ||
      pin.descEn.toLowerCase().includes(q) ||
      pin.descVi.toLowerCase().includes(q)
    );
  };

  // 2x5 IDC layout: odd pins (1,3,5,7,9) on left column, even pins (2,4,6,8,10) on right column
  const pinRows = useMemo(() => {
    const rows: Array<[PinMeta, PinMeta]> = [];
    for (let i = 0; i < 10; i += 2) {
      rows.push([activePort.pins[i], activePort.pins[i + 1]]);
    }
    return rows;
  }, [activePort]);

  const pinTypeMeta = PIN_TYPES[activePin.type];

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <AppHeader
        title={tr('Hardware Pinout', 'Sơ đồ chân phần cứng')}
        subtitle={tr('2×5 IDC headers & sensor wiring', 'Chuẩn chân 2×5 IDC & đấu nối cảm biến')}
      />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* Port / Board Selector Tabs */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
          <View style={styles.tabRow}>
            {(
              [
                { id: 'port1', label: 'Port 1 (IDC2)' },
                { id: 'port2', label: 'Port 2' },
                { id: 'port3', label: 'Port 3 (IDC3)' },
                { id: 'gateway', label: tr('PCB / Gateway', 'Mạch / Gateway') },
              ] as const
            ).map((tab) => {
              const active = selectedTab === tab.id;
              return (
                <TouchableOpacity
                  key={tab.id}
                  style={[styles.tabPill, active && styles.tabPillActive]}
                  activeOpacity={0.75}
                  onPress={() => {
                    setSelectedTab(tab.id);
                    setSelectedPinNum(1);
                  }}
                >
                  <Text style={[styles.tabText, active && styles.tabTextActive]}>{tab.label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </ScrollView>

        {selectedTab === 'gateway' ? (
          <View style={styles.panel}>
            <View style={styles.panelHeader}>
              <Cpu size={15} color={COLORS.secondary} />
              <Text style={styles.panelTitle}>
                {tr('Gateway & Node PCB Bus Mapping', 'Ánh xạ Bus PCB Gateway & Node')}
              </Text>
            </View>
            {GATEWAY_PINS.map((row) => (
              <View key={row.signal} style={styles.gwRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.gwSignal}>{row.signal}</Text>
                  <Text style={styles.gwNote}>{row.note}</Text>
                </View>
                <Text style={[styles.gwGpio, MONO_TEXT]}>{row.gpio}</Text>
              </View>
            ))}
          </View>
        ) : (
          <>
            {/* Search Signal Input */}
            <View style={styles.searchBox}>
              <Search size={15} color={COLORS.textMuted} />
              <TextInput
                style={styles.searchInput}
                placeholder={tr(
                  'Highlight signal (SDA, 5V, RX2, Pulse, MOSI)...',
                  'Tìm & tô sáng chân (SDA, 5V, RX2, Pulse, MOSI)...'
                )}
                placeholderTextColor={COLORS.textMuted}
                value={searchQuery}
                onChangeText={setSearchQuery}
              />
            </View>

            {/* Port Overview Header */}
            <View style={styles.panel}>
              <View style={styles.portTopRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.portTitle}>
                    {activePort.name} — {tr(activePort.titleEn, activePort.titleVi)}
                  </Text>
                  <Text style={styles.portSub}>
                    {tr('Recommended:', 'Khuyến nghị:')} {activePort.recommended}
                  </Text>
                </View>
              </View>

              {/* Pin Type Legend */}
              <View style={styles.legendWrap}>
                {(Object.keys(PIN_TYPES) as PinTypeKey[]).map((key) => {
                  const meta = PIN_TYPES[key];
                  return (
                    <View
                      key={key}
                      style={[
                        styles.legendChip,
                        { backgroundColor: meta.bg, borderColor: meta.border },
                      ]}
                    >
                      <View style={[styles.legendDot, { backgroundColor: meta.color }]} />
                      <Text style={[styles.legendText, { color: meta.color }]}>
                        {tr(meta.en, meta.vi)}
                      </Text>
                    </View>
                  );
                })}
              </View>

              {/* Interactive 2x5 IDC Pin Header Grid */}
              <Text style={styles.sectionCap}>
                {tr('TAP ANY PIN (1–10) TO INSPECT', 'CHẠM VÀO CHÂN (1–10) ĐỂ XEM CHI TIẾT')}
              </Text>
              <View style={styles.idcBox}>
                {pinRows.map(([leftPin, rightPin]) => (
                  <View key={`${leftPin.pin}-${rightPin.pin}`} style={styles.idcRow}>
                    {[leftPin, rightPin].map((p) => {
                      const t = PIN_TYPES[p.type];
                      const selected = p.pin === selectedPinNum;
                      const matched = isPinMatched(p);
                      return (
                        <TouchableOpacity
                          key={p.pin}
                          style={[
                            styles.pinCell,
                            selected && {
                              borderColor: COLORS.primary,
                              backgroundColor: COLORS.surfaceLight,
                            },
                            matched && {
                              borderColor: COLORS.warning,
                              backgroundColor: COLORS.warningDark,
                            },
                          ]}
                          activeOpacity={0.7}
                          onPress={() => setSelectedPinNum(p.pin)}
                        >
                          <View
                            style={[
                              styles.pinNumBox,
                              p.isSquare ? styles.pinNumSquare : styles.pinNumRound,
                              { backgroundColor: t.bg, borderColor: t.border },
                            ]}
                          >
                            <Text style={[styles.pinNumText, MONO_TEXT, { color: t.color }]}>
                              {p.pin}
                            </Text>
                          </View>
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <Text style={[styles.pinName, MONO_TEXT]} numberOfLines={1}>
                              {p.name}
                            </Text>
                            <Text style={[styles.pinVolt, MONO_TEXT]} numberOfLines={1}>
                              {p.voltage}
                            </Text>
                          </View>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                ))}
              </View>
            </View>

            {/* Selected Pin Inspector */}
            <View style={styles.panel}>
              <View style={styles.inspectorHead}>
                <View style={styles.inspectorLeft}>
                  <Zap size={15} color={pinTypeMeta.color} />
                  <Text style={styles.inspectorTitle}>
                    Pin {activePin.pin}: {activePin.name}
                  </Text>
                </View>
                <View
                  style={[
                    styles.typeBadge,
                    { backgroundColor: pinTypeMeta.bg, borderColor: pinTypeMeta.border },
                  ]}
                >
                  <Text style={[styles.typeBadgeText, MONO_TEXT, { color: pinTypeMeta.color }]}>
                    {activePin.type}
                  </Text>
                </View>
              </View>

              <View style={styles.voltRow}>
                <Text style={styles.voltLabel}>{tr('VOLTAGE / LEVEL', 'ĐIỆN ÁP / MỨC LOGIC')}</Text>
                <Text style={[styles.voltVal, MONO_TEXT]}>{activePin.voltage}</Text>
              </View>

              <Text style={styles.inspectorDesc}>
                {tr(activePin.descEn, activePin.descVi)}
              </Text>

              <View style={styles.warnBox}>
                <AlertTriangle size={14} color={COLORS.warning} />
                <Text style={styles.warnText}>{tr(activePin.warnEn, activePin.warnVi)}</Text>
              </View>
            </View>

            {/* 6 Sensor Wiring Guides */}
            <View style={styles.panel}>
              <View style={styles.panelHeader}>
                <Cable size={15} color={COLORS.secondary} />
                <Text style={styles.panelTitle}>
                  {tr('Sensor Wiring Guides (6 Reference Setups)', 'Hướng dẫn đấu nối cảm biến (6 chuẩn)')}
                </Text>
              </View>

              <View style={{ gap: 10 }}>
                {SENSOR_WIRING_GUIDES.map((guide) => (
                  <View key={guide.sensorName} style={styles.guideCard}>
                    <View style={styles.guideTop}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.guideName}>{guide.sensorName}</Text>
                        <Text style={styles.guideCat}>
                          {tr(guide.categoryEn, guide.categoryVi)}
                        </Text>
                      </View>
                      <View style={styles.portTag}>
                        <Text style={[styles.portTagText, MONO_TEXT]}>{guide.recommendedPort}</Text>
                      </View>
                    </View>

                    <View style={styles.wireTable}>
                      {guide.wiring.map((w) => (
                        <View key={`${guide.sensorName}-${w.pinName}`} style={styles.wireRow}>
                          <Text style={[styles.wireFrom, MONO_TEXT]}>{w.pinName}</Text>
                          <Text style={styles.wireArrow}>→</Text>
                          <Text style={[styles.wireTo, MONO_TEXT]}>{w.target}</Text>
                        </View>
                      ))}
                    </View>

                    <Text style={styles.guideNotes}>{tr(guide.notesEn, guide.notesVi)}</Text>
                  </View>
                ))}
              </View>
            </View>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  scrollContent: { padding: 16, paddingBottom: 32, gap: 12 },
  tabRow: { flexDirection: 'row', gap: 8 },
  tabPill: {
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  tabPillActive: {
    backgroundColor: COLORS.primaryTint,
    borderColor: COLORS.primaryBorder,
  },
  tabText: { fontSize: 12.5, fontWeight: '600', color: COLORS.secondary },
  tabTextActive: { color: COLORS.primary },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderInput,
    borderRadius: SIZES.wellRadius,
    paddingHorizontal: 12,
    height: 40,
  },
  searchInput: { flex: 1, color: COLORS.textMain, fontSize: 13 },
  panel: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: SIZES.radius,
    padding: 14,
  },
  panelHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginBottom: 12,
  },
  panelTitle: { fontSize: 13.5, fontWeight: '600', color: COLORS.textMain, flex: 1 },
  portTopRow: { marginBottom: 10 },
  portTitle: { fontSize: 14, fontWeight: '600', color: COLORS.textMain },
  portSub: { fontSize: 11.5, color: COLORS.textMuted, marginTop: 4, lineHeight: 16 },
  legendWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 12,
  },
  legendChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 5,
    borderWidth: 1,
  },
  legendDot: { width: 6, height: 6, borderRadius: 3 },
  legendText: { fontSize: 10.5, fontWeight: '600' },
  sectionCap: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.textMuted,
    letterSpacing: 0.7,
    marginBottom: 8,
  },
  idcBox: {
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    padding: 8,
    gap: 6,
  },
  idcRow: { flexDirection: 'row', gap: 6 },
  pinCell: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: 7,
    paddingHorizontal: 8,
    paddingVertical: 7,
  },
  pinNumBox: {
    width: 24,
    height: 24,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
  },
  pinNumSquare: { borderRadius: 3 },
  pinNumRound: { borderRadius: 12 },
  pinNumText: { fontSize: 11, fontWeight: '700' },
  pinName: { fontSize: 11.5, fontWeight: '600', color: COLORS.textMain },
  pinVolt: { fontSize: 9.5, color: COLORS.textMuted, marginTop: 1 },
  inspectorHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
    gap: 8,
  },
  inspectorLeft: { flexDirection: 'row', alignItems: 'center', gap: 7, flex: 1 },
  inspectorTitle: { fontSize: 14, fontWeight: '700', color: COLORS.textMain },
  typeBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 5,
    borderWidth: 1,
  },
  typeBadgeText: { fontSize: 10, fontWeight: '700' },
  voltRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 10,
  },
  voltLabel: { fontSize: 10, fontWeight: '600', color: COLORS.textMuted, letterSpacing: 0.5 },
  voltVal: { fontSize: 12, fontWeight: '600', color: COLORS.primary },
  inspectorDesc: { fontSize: 12.5, color: COLORS.secondary, lineHeight: 19, marginBottom: 10 },
  warnBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: COLORS.warningDark,
    borderWidth: 1,
    borderColor: COLORS.warningBorder,
    borderRadius: SIZES.wellRadius,
    padding: 10,
  },
  warnText: { flex: 1, fontSize: 11.5, color: COLORS.warning, lineHeight: 17 },
  guideCard: {
    backgroundColor: COLORS.surfaceWell,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    borderRadius: SIZES.wellRadius,
    padding: 11,
  },
  guideTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 8,
    marginBottom: 8,
  },
  guideName: { fontSize: 13, fontWeight: '600', color: COLORS.textMain },
  guideCat: { fontSize: 11, color: COLORS.textMuted, marginTop: 2 },
  portTag: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 5,
    backgroundColor: COLORS.primaryTint,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
  },
  portTagText: { fontSize: 10, fontWeight: '700', color: COLORS.primary },
  wireTable: {
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: COLORS.borderSubtle,
    paddingVertical: 6,
    gap: 4,
    marginBottom: 7,
  },
  wireRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  wireFrom: { width: 105, fontSize: 11, color: COLORS.textMain, fontWeight: '600' },
  wireArrow: { fontSize: 11, color: COLORS.textMuted },
  wireTo: { flex: 1, fontSize: 11, color: COLORS.primary },
  guideNotes: { fontSize: 11.5, color: COLORS.secondary, lineHeight: 16 },
  gwRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: COLORS.borderSubtle,
    gap: 10,
  },
  gwSignal: { fontSize: 12.5, fontWeight: '600', color: COLORS.textMain },
  gwNote: { fontSize: 11, color: COLORS.textMuted, marginTop: 2 },
  gwGpio: { fontSize: 11, color: COLORS.primary, maxWidth: '48%', textAlign: 'right' },
});
