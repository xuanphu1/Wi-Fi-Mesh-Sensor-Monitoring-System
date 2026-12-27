import React, { useState, useMemo } from "react";
import Grid from "@mui/material/Grid";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import Button from "@mui/material/Button";
import ButtonBase from "@mui/material/ButtonBase";
import Tooltip from "@mui/material/Tooltip";
import TextField from "@mui/material/TextField";

import DashboardLayout from "examples/LayoutContainers/DashboardLayout";
import DashboardNavbar from "examples/Navbars/DashboardNavbar";
import {
  TOKENS,
  panelSx,
  wellSx,
  monoSx,
  statusBadgeSx,
  sectionTitleSx,
  labelCapsSx,
  filterInputSx,
} from "assets/theme/surfaceStyles";

const PIN_TYPES = {
  POWER: {
    label: "Power Rail",
    color: "#EF4444",
    bg: "rgba(239, 68, 68, 0.14)",
    border: "rgba(239, 68, 68, 0.42)",
  },
  GND: {
    label: "Ground (0V)",
    color: "#94A3B8",
    bg: "rgba(148, 163, 184, 0.14)",
    border: "rgba(148, 163, 184, 0.35)",
  },
  BUS: {
    label: "Serial / I2C / SPI Bus",
    color: "#38BDF8",
    bg: "rgba(56, 189, 248, 0.14)",
    border: "rgba(56, 189, 248, 0.42)",
  },
  ACTUATOR: {
    label: "Actuator Output",
    color: "#A78BFA",
    bg: "rgba(167, 139, 250, 0.14)",
    border: "rgba(167, 139, 250, 0.42)",
  },
  PULSE: {
    label: "Pulse / Interrupt GPIO",
    color: "#22C55E",
    bg: "rgba(34, 197, 94, 0.14)",
    border: "rgba(34, 197, 94, 0.42)",
  },
};

const PORTS_DATA = [
  {
    id: "port1",
    name: "Port 1 (IDC2)",
    title: "Serial UART, I2C & Actuator 1",
    badge: "UART2 / I2C / Relay 1",
    recommended: "PMS7003 PM2.5, MH-Z14A CO2, RS485 Modbus, SHT30, BME280, Relay / Valve 1",
    pins: [
      {
        pin: 1,
        isSquare: true,
        name: "ActivePower",
        type: "POWER",
        voltage: "3.3V / 5.0V (Switched)",
        desc: "MOSFET-switched power rail controlled by ESP32. Allows cutting sensor idle draw during Deep Sleep.",
        warning: "Do not back-feed external power into this pin. Keep continuous load below 500 mA.",
      },
      {
        pin: 2,
        isSquare: false,
        name: "RX2",
        type: "BUS",
        voltage: "3.3V TTL",
        desc: "ESP32 UART2 receive input for serial sensors (PMS7003, MH-Z19B, GPS, RS485 transceivers).",
        warning: "3.3V logic maximum. Use a level shifter or resistor divider for 5V UART outputs.",
      },
      {
        pin: 3,
        isSquare: false,
        name: "SDA",
        type: "BUS",
        voltage: "3.3V I2C Data",
        desc: "Shared I2C bidirectional data line with onboard pull-up resistors.",
        warning: "Multiple I2C sensors can share this bus provided each has a unique 7-bit address.",
      },
      {
        pin: 4,
        isSquare: false,
        name: "TX2",
        type: "BUS",
        voltage: "3.3V TTL",
        desc: "ESP32 UART2 transmit output for sending sensor commands or Modbus queries.",
        warning: "Never short directly to VCC or GND.",
      },
      {
        pin: 5,
        isSquare: false,
        name: "SCL",
        type: "BUS",
        voltage: "3.3V I2C Clock",
        desc: "Shared I2C clock line supporting 100 kHz standard and 400 kHz fast mode.",
        warning: "Keep cable runs under 50 cm to avoid clock edge degradation.",
      },
      {
        pin: 6,
        isSquare: false,
        name: "Actuator1",
        type: "ACTUATOR",
        voltage: "3.3V Logic / PWM",
        desc: "Control signal for Relay 1, MOSFET switch, or PWM load driver.",
        warning: "Logic-level drive only; always use a transistor/optocoupler stage and flyback diode for inductive coils.",
      },
      {
        pin: 7,
        isSquare: false,
        name: "GND",
        type: "GND",
        voltage: "0V",
        desc: "Common system ground reference shared across all sensors and peripherals.",
        warning: "Ensure low-impedance ground continuity for accurate measurements.",
      },
      {
        pin: 8,
        isSquare: false,
        name: "5V_Peri",
        type: "POWER",
        voltage: "+5.0V DC",
        desc: "Primary +5V peripheral power rail for dust sensor fans, CO2 modules, and RS485 drivers.",
        warning: "Maximum current depends on upstream USB / solar power supply.",
      },
      {
        pin: 9,
        isSquare: false,
        name: "+3V3_Peri",
        type: "POWER",
        voltage: "+3.3V Regulated",
        desc: "Regulated +3.3V power supply for digital I2C/SPI sensor ICs (SHT3x, BME280, AHT10).",
        warning: "Never bridge +3V3_Peri to 5V_Peri — doing so will permanently damage 3.3V ICs.",
      },
      {
        pin: 10,
        isSquare: false,
        name: "5V_Peri",
        type: "POWER",
        voltage: "+5.0V DC",
        desc: "Secondary +5V peripheral pin tied in parallel with Pin 8 to double current capacity.",
        warning: "Shared rail with Pin 8.",
      },
    ],
  },
  {
    id: "port2",
    name: "Port 2",
    title: "Pulse Counter, Interrupt GPIO & Actuator 2",
    badge: "Pulse / Flow / Rain / Relay 2",
    recommended: "YF-S201 Hall Flow Sensor, Tipping-Bucket Rain Gauge, Float Switch, SHT30, BME280, Relay / Valve 2",
    pins: [
      {
        pin: 1,
        isSquare: true,
        name: "ActivePower",
        type: "POWER",
        voltage: "3.3V / 5.0V (Switched)",
        desc: "Switched sensor supply rail for low-power duty cycling.",
        warning: "Maximum load 500 mA.",
      },
      {
        pin: 2,
        isSquare: false,
        name: "Actuator2",
        type: "ACTUATOR",
        voltage: "3.3V Logic / PWM",
        desc: "Control output for Actuator Channel 2 (solenoid valve, dosing pump, or alarm).",
        warning: "Drive through an isolated relay module or MOSFET driver.",
      },
      {
        pin: 3,
        isSquare: false,
        name: "SDA",
        type: "BUS",
        voltage: "3.3V I2C Data",
        desc: "Shared system I2C Data bus.",
        warning: "Supports parallel I2C sensors with distinct addresses.",
      },
      {
        pin: 4,
        isSquare: false,
        name: "Pulse/GPIO_1",
        type: "PULSE",
        voltage: "3.3V Interrupt",
        desc: "Hardware pulse counter / external interrupt input channel 1 (ideal for Hall-effect water flow meters).",
        warning: "Divide 5V pulse outputs down to 3.3V before connecting.",
      },
      {
        pin: 5,
        isSquare: false,
        name: "SCL",
        type: "BUS",
        voltage: "3.3V I2C Clock",
        desc: "Shared system I2C Clock bus (100–400 kHz).",
        warning: "Keep wire length minimal.",
      },
      {
        pin: 6,
        isSquare: false,
        name: "Pulse/GPIO_2",
        type: "PULSE",
        voltage: "3.3V Interrupt",
        desc: "Hardware pulse counter / GPIO channel 2 (ideal for tipping-bucket rain gauges or level switches).",
        warning: "Maximum input voltage 3.3V.",
      },
      {
        pin: 7,
        isSquare: false,
        name: "GND",
        type: "GND",
        voltage: "0V",
        desc: "Common system ground.",
        warning: "Verify solid ground connection.",
      },
      {
        pin: 8,
        isSquare: false,
        name: "5V_Peri",
        type: "POWER",
        voltage: "+5.0V DC",
        desc: "5V peripheral supply for Hall sensors or auxiliary logic.",
        warning: "Monitor aggregate load current.",
      },
      {
        pin: 9,
        isSquare: false,
        name: "+3V3_Peri",
        type: "POWER",
        voltage: "+3.3V Regulated",
        desc: "Regulated 3.3V rail for digital sensor modules.",
        warning: "Do not short to 5V.",
      },
      {
        pin: 10,
        isSquare: false,
        name: "5V_Peri",
        type: "POWER",
        voltage: "+5.0V DC",
        desc: "Parallel +5V power pin tied to Pin 8.",
        warning: "Shared rail with Pin 8.",
      },
    ],
  },
  {
    id: "port3",
    name: "Port 3 (IDC3)",
    title: "High-Speed SPI & Actuator 3",
    badge: "SPI / LoRa / SD / Relay 3",
    recommended: "SX1278 / SX1262 LoRa Module, MicroSD SPI Logger, ST7789 TFT Display, MCP2515 CAN, Relay 3",
    pins: [
      {
        pin: 1,
        isSquare: true,
        name: "ActivePower",
        type: "POWER",
        voltage: "3.3V / 5.0V (Switched)",
        desc: "Switched power rail for shutting down SPI peripherals during sleep.",
        warning: "Maximum load 500 mA.",
      },
      {
        pin: 2,
        isSquare: false,
        name: "MOSI",
        type: "BUS",
        voltage: "3.3V SPI",
        desc: "SPI Master Out Slave In data line.",
        warning: "3.3V logic level.",
      },
      {
        pin: 3,
        isSquare: false,
        name: "CS/NSS",
        type: "BUS",
        voltage: "3.3V Active-Low",
        desc: "SPI Chip Select (active low) to enable the attached SPI device.",
        warning: "Each SPI device requires a dedicated CS line.",
      },
      {
        pin: 4,
        isSquare: false,
        name: "SCK",
        type: "BUS",
        voltage: "3.3V SPI Clock",
        desc: "Synchronous SPI clock generated by ESP32 (1–20 MHz).",
        warning: "Keep high-frequency traces short and away from noisy power lines.",
      },
      {
        pin: 5,
        isSquare: false,
        name: "Actuator3",
        type: "ACTUATOR",
        voltage: "3.3V Logic / PWM",
        desc: "Control output for Actuator Channel 3 (Relay 3 / siren / beacon).",
        warning: "Use optocoupler isolation for inductive loads.",
      },
      {
        pin: 6,
        isSquare: false,
        name: "MISO",
        type: "BUS",
        voltage: "3.3V SPI",
        desc: "SPI Master In Slave Out return line.",
        warning: "3.3V logic level.",
      },
      {
        pin: 7,
        isSquare: false,
        name: "GND",
        type: "GND",
        voltage: "0V",
        desc: "Common system ground required for reliable high-speed SPI framing.",
        warning: "Always tie GND firmly before applying power.",
      },
      {
        pin: 8,
        isSquare: false,
        name: "5V_Peri",
        type: "POWER",
        voltage: "+5.0V DC",
        desc: "5V supply for displays or modules with onboard 3.3V LDO regulators.",
        warning: "Verify peripheral logic tolerance before wiring.",
      },
      {
        pin: 9,
        isSquare: false,
        name: "+3V3_Peri",
        type: "POWER",
        voltage: "+3.3V Regulated",
        desc: "Clean 3.3V supply required by RF modules such as SX1278 LoRa.",
        warning: "Never connect 5V to SX1278 / SX1262 RF modules.",
      },
      {
        pin: 10,
        isSquare: false,
        name: "5V_Peri",
        type: "POWER",
        voltage: "+5.0V DC",
        desc: "Parallel +5V peripheral power pin.",
        warning: "Shared rail with Pin 8.",
      },
    ],
  },
];

const SENSOR_WIRING_GUIDES = [
  {
    sensorName: "SHT30 / BME280 / AHT10",
    category: "Temperature, Humidity & Pressure (I2C)",
    recommendedPort: "Port 1 or Port 2",
    wiring: [
      { pinName: "VCC", target: "Pin 9 (+3V3_Peri)" },
      { pinName: "GND", target: "Pin 7 (GND)" },
      { pinName: "SDA", target: "Pin 3 (SDA)" },
      { pinName: "SCL", target: "Pin 5 (SCL)" },
    ],
    notes: "Multiple I2C sensors can be daisy-chained using distinct hex addresses (e.g., SHT30 0x44, BME280 0x76).",
  },
  {
    sensorName: "YF-S201 Water Flow Sensor",
    category: "Hall-Effect Pulse Counter",
    recommendedPort: "Port 2",
    wiring: [
      { pinName: "Red (VCC)", target: "Pin 8 (5V_Peri)" },
      { pinName: "Black (GND)", target: "Pin 7 (GND)" },
      { pinName: "Yellow (Pulse)", target: "Pin 4 (Pulse/GPIO_1)" },
    ],
    notes: "Flow rate formula: f = 7.5 × Q (L/min). Use a voltage divider if signal output exceeds 3.3V.",
  },
  {
    sensorName: "Tipping-Bucket Rain Gauge",
    category: "Precipitation Counter",
    recommendedPort: "Port 2",
    wiring: [
      { pinName: "Lead 1", target: "Pin 6 (Pulse/GPIO_2)" },
      { pinName: "Lead 2", target: "Pin 7 (GND)" },
    ],
    notes: "Each tip equals 0.2 mm rainfall. Firmware applies a 50 ms hardware/software debounce window.",
  },
  {
    sensorName: "PMS7003 / PMS5003 Plantower",
    category: "Particulate Matter (PM1.0 / PM2.5 / PM10)",
    recommendedPort: "Port 1 (UART2)",
    wiring: [
      { pinName: "VCC (Pin 1, 2)", target: "Pin 8 (5V_Peri)" },
      { pinName: "GND (Pin 3, 4)", target: "Pin 7 (GND)" },
      { pinName: "TXD (Pin 9)", target: "Pin 2 (RX2)" },
      { pinName: "RXD (Pin 7)", target: "Pin 4 (TX2)" },
    ],
    notes: "Default 9600 bps 8N1. Use Pin 1 (ActivePower) to cut fan draw during sleep intervals.",
  },
  {
    sensorName: "SX1278 / SX1262 LoRa Module",
    category: "Long-Range RF Transceiver (SPI)",
    recommendedPort: "Port 3 (SPI)",
    wiring: [
      { pinName: "VCC", target: "Pin 9 (+3V3_Peri)" },
      { pinName: "GND", target: "Pin 7 (GND)" },
      { pinName: "MOSI / MISO", target: "Pin 2 / Pin 6" },
      { pinName: "SCK / NSS", target: "Pin 4 / Pin 3" },
    ],
    notes: "Strictly 3.3V supply. Supports 1–5 km backhaul links outside standard Wi-Fi Mesh coverage.",
  },
  {
    sensorName: "Relay / Solenoid Valve / Alarm",
    category: "Hardware Actuators",
    recommendedPort: "Port 1, 2, or 3",
    wiring: [
      { pinName: "Signal IN", target: "P1:Pin6 / P2:Pin2 / P3:Pin5" },
      { pinName: "VCC Logic", target: "Pin 8 (5V) or Pin 9 (3.3V)" },
      { pinName: "GND", target: "Pin 7 (GND)" },
    ],
    notes: "Always use optocoupler-isolated relay boards with flyback diodes to prevent MCU brownouts.",
  },
];

export default function HardwarePinout() {
  const [selectedPortId, setSelectedPortId] = useState("port1");
  const [selectedPinNum, setSelectedPinNum] = useState(1);
  const [searchQuery, setSearchQuery] = useState("");

  const activePort = useMemo(
    () => PORTS_DATA.find((p) => p.id === selectedPortId) || PORTS_DATA[0],
    [selectedPortId]
  );

  const activePin = useMemo(
    () => activePort.pins.find((p) => p.pin === selectedPinNum) || activePort.pins[0],
    [activePort, selectedPinNum]
  );

  const isPinMatched = (pinObj) => {
    if (!searchQuery.trim()) return false;
    const q = searchQuery.toLowerCase().trim();
    return (
      pinObj.name.toLowerCase().includes(q) ||
      pinObj.type.toLowerCase().includes(q) ||
      pinObj.voltage.toLowerCase().includes(q) ||
      pinObj.desc.toLowerCase().includes(q)
    );
  };

  const renderPinRow = (pinNumbers) => (
    <Box sx={{ display: "flex", justifyContent: "space-around", alignItems: "center", gap: 1 }}>
      {pinNumbers.map((pNum) => {
        const pObj = activePort.pins.find((x) => x.pin === pNum);
        const isSelected = selectedPinNum === pNum;
        const matched = isPinMatched(pObj);
        const style = PIN_TYPES[pObj.type] || PIN_TYPES.BUS;

        return (
          <Tooltip key={pNum} title={`Pin ${pNum}: ${pObj.name} (${pObj.voltage})`} arrow>
            <ButtonBase
              component="button"
              type="button"
              aria-label={`Select Pin ${pNum} ${pObj.name}`}
              aria-pressed={isSelected}
              onClick={() => setSelectedPinNum(pNum)}
              sx={{
                width: 56,
                height: 56,
                borderRadius: pObj.isSquare ? "8px" : "50%",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: isSelected ? style.border : style.bg,
                border: isSelected
                  ? `2px solid ${TOKENS.textPrimary}`
                  : matched
                  ? `2px solid ${TOKENS.accent}`
                  : `1px solid ${style.border}`,
                transition: "border-color 120ms ease, background-color 120ms ease",
                "&:hover": { borderColor: TOKENS.textPrimary },
              }}
            >
              <Typography sx={{ color: isSelected ? "#FFFFFF" : style.color, fontSize: "0.6875rem", fontWeight: 700, lineHeight: 1.1, ...monoSx }}>
                P{pNum}
              </Typography>
              <Typography
                sx={{
                  color: TOKENS.textPrimary,
                  fontSize: "0.5625rem",
                  mt: 0.25,
                  maxWidth: 48,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {pObj.name}
              </Typography>
            </ButtonBase>
          </Tooltip>
        );
      })}
    </Box>
  );

  return (
    <DashboardLayout>
      <DashboardNavbar />

      {/* Search & Quick Filter Bar */}
      <Box sx={{ ...panelSx, mb: 2.5 }}>
        <Grid container spacing={2} alignItems="center">
          <Grid item xs={12} md={7}>
            <Typography component="h2" sx={sectionTitleSx}>
              MSMS Node / Root PCB Pinout Reference
            </Typography>
            <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, mt: 0.25 }}>
              Interactive 2×5 IDC header pin map, electrical ratings, and sensor wiring guide.
            </Typography>
          </Grid>
          <Grid item xs={12} md={5}>
            <TextField
              fullWidth
              size="small"
              label="Highlight Pin Signal"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search I2C, UART, SPI, 5V, Pulse, Actuator..."
              sx={filterInputSx}
            />
          </Grid>
        </Grid>

        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75, mt: 1.5, alignItems: "center" }}>
          <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, mr: 0.5 }}>Quick filter:</Typography>
          {["I2C", "UART", "SPI", "Pulse", "Actuator", "5V", "3.3V", "GND"].map((tag) => {
            const active = searchQuery.toLowerCase() === tag.toLowerCase();
            return (
              <Button
                key={tag}
                size="small"
                onClick={() => setSearchQuery(active ? "" : tag)}
                sx={{
                  minWidth: 0,
                  px: 1.25,
                  py: 0.25,
                  minHeight: "26px",
                  fontSize: "0.75rem",
                  textTransform: "none",
                  borderRadius: "6px",
                  color: active ? TOKENS.accent : TOKENS.textSecondary,
                  backgroundColor: active ? TOKENS.accentTint : TOKENS.bgWell,
                  border: `1px solid ${active ? TOKENS.accentBorder : TOKENS.borderSubtle}`,
                }}
              >
                {tag}
              </Button>
            );
          })}
          {searchQuery && (
            <Button size="small" onClick={() => setSearchQuery("")} sx={{ fontSize: "0.75rem", color: TOKENS.error, textTransform: "none", minHeight: "26px" }}>
              Clear
            </Button>
          )}
        </Box>
      </Box>

      {/* Port Selector Tabs */}
      <Grid container spacing={1.5} mb={2.5}>
        {PORTS_DATA.map((p) => {
          const isSelected = p.id === selectedPortId;
          return (
            <Grid item xs={12} md={4} key={p.id}>
              <ButtonBase
                component="button"
                type="button"
                onClick={() => {
                  setSelectedPortId(p.id);
                  setSelectedPinNum(1);
                }}
                sx={{
                  ...panelSx,
                  p: "14px 16px",
                  width: "100%",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "flex-start",
                  textAlign: "left",
                  borderColor: isSelected ? TOKENS.accent : TOKENS.borderDefault,
                  backgroundColor: isSelected ? TOKENS.bgElevated : TOKENS.bgSurface,
                }}
              >
                <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", gap: 1, mb: 0.5 }}>
                  <Typography sx={{ fontSize: "0.875rem", fontWeight: 600, color: TOKENS.textPrimary }}>
                    {p.name}
                  </Typography>
                  <Box component="span" sx={statusBadgeSx(isSelected ? "info" : "neutral")}>
                    {p.badge}
                  </Box>
                </Box>
                <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>
                  {p.title}
                </Typography>
              </ButtonBase>
            </Grid>
          );
        })}
      </Grid>

      {/* Pin Visualizer & Pin Inspector */}
      <Grid container spacing={2.5} mb={2.5} alignItems="stretch">
        <Grid item xs={12} lg={6}>
          <Box sx={{ ...panelSx, height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
            <Box>
              <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 1.5 }}>
                <Box>
                  <Typography component="h3" sx={sectionTitleSx}>
                    {activePort.name} — 2×5 IDC Header
                  </Typography>
                  <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>
                    Top PCB view. Select any pin to inspect electrical details.
                  </Typography>
                </Box>
                <Box component="span" sx={statusBadgeSx("info")}>
                  Pin 1 = Square Pad
                </Box>
              </Box>

              <Box sx={{ ...wellSx, p: 2.5, my: 1.5 }}>
                <Typography sx={{ ...labelCapsSx, mb: 1.5, ...monoSx }}>
                  PCB SILK: {activePort.name.toUpperCase()} (TOP VIEW)
                </Typography>

                <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
                  {renderPinRow([2, 4, 6, 8, 10])}
                  <Box sx={{ height: 1, backgroundColor: TOKENS.borderDefault }} />
                  {renderPinRow([1, 3, 5, 7, 9])}
                </Box>
              </Box>
            </Box>

            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.5, mt: 1 }}>
              {Object.entries(PIN_TYPES).map(([k, v]) => (
                <Box key={k} sx={{ display: "inline-flex", alignItems: "center", gap: 0.75 }}>
                  <Box sx={{ width: 9, height: 9, borderRadius: "2px", backgroundColor: v.color }} />
                  <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>{v.label}</Typography>
                </Box>
              ))}
            </Box>
          </Box>
        </Grid>

        <Grid item xs={12} lg={6}>
          <Box sx={{ ...panelSx, height: "100%", display: "flex", flexDirection: "column", gap: 1.5 }}>
            <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 1 }}>
              <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
                <Box
                  sx={{
                    width: 40,
                    height: 40,
                    borderRadius: activePin.isSquare ? "8px" : "50%",
                    backgroundColor: PIN_TYPES[activePin.type]?.bg,
                    border: `1.5px solid ${PIN_TYPES[activePin.type]?.color}`,
                    color: PIN_TYPES[activePin.type]?.color,
                    display: "grid",
                    placeItems: "center",
                    fontWeight: 700,
                    fontSize: "0.9375rem",
                    ...monoSx,
                  }}
                >
                  {activePin.pin}
                </Box>
                <Box>
                  <Typography sx={{ fontSize: "1.0625rem", fontWeight: 600, color: TOKENS.textPrimary, ...monoSx }}>
                    {activePin.name}
                  </Typography>
                  <Typography sx={{ fontSize: "0.75rem", color: PIN_TYPES[activePin.type]?.color, fontWeight: 600 }}>
                    {PIN_TYPES[activePin.type]?.label}
                  </Typography>
                </Box>
              </Box>
              <Box component="span" sx={statusBadgeSx("neutral")}>
                {activePin.voltage}
              </Box>
            </Box>

            <Box sx={wellSx}>
              <Typography sx={{ ...labelCapsSx, mb: 0.5 }}>Technical Function</Typography>
              <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textPrimary, lineHeight: 1.55 }}>
                {activePin.desc}
              </Typography>
            </Box>

            <Box sx={{ ...wellSx, backgroundColor: TOKENS.errorTint, borderColor: TOKENS.errorBorder }}>
              <Typography sx={{ ...labelCapsSx, color: TOKENS.error, mb: 0.5 }}>
                Wiring &amp; Electrical Safety
              </Typography>
              <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textPrimary, lineHeight: 1.5 }}>
                {activePin.warning}
              </Typography>
            </Box>

            <Box sx={{ mt: "auto", pt: 0.5 }}>
              <Typography sx={labelCapsSx}>Recommended Peripherals ({activePort.name})</Typography>
              <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.success, mt: 0.25 }}>
                {activePort.recommended}
              </Typography>
            </Box>
          </Box>
        </Grid>
      </Grid>

      {/* Sensor Wiring Reference */}
      <Box sx={{ ...panelSx, mb: 2.5 }}>
        <Typography component="h2" sx={sectionTitleSx}>
          Standard Sensor Wiring Guide
        </Typography>
        <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.25, mb: 2 }}>
          Verified pin mappings for supported environmental, particulate, RF, and relay peripherals.
        </Typography>

        <Grid container spacing={2}>
          {SENSOR_WIRING_GUIDES.map((guide) => (
            <Grid item xs={12} md={6} lg={4} key={guide.sensorName}>
              <Box sx={{ ...wellSx, height: "100%", display: "flex", flexDirection: "column", gap: 1.25 }}>
                <Box>
                  <Typography sx={{ fontSize: "0.875rem", fontWeight: 600, color: TOKENS.textPrimary }}>
                    {guide.sensorName}
                  </Typography>
                  <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>
                    {guide.category}
                  </Typography>
                </Box>

                <Box>
                  <Box component="span" sx={statusBadgeSx("info")}>
                    {guide.recommendedPort}
                  </Box>
                </Box>

                <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}>
                  {guide.wiring.map((w) => (
                    <Box
                      key={w.pinName}
                      sx={{
                        display: "flex",
                        justifyContent: "space-between",
                        gap: 1,
                        py: 0.5,
                        px: 1,
                        borderRadius: "6px",
                        backgroundColor: TOKENS.bgSurface,
                        fontSize: "0.75rem",
                      }}
                    >
                      <Typography sx={{ fontSize: "0.75rem", fontWeight: 600, color: TOKENS.warning, ...monoSx }}>
                        {w.pinName}
                      </Typography>
                      <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textPrimary, ...monoSx }}>
                        {w.target}
                      </Typography>
                    </Box>
                  ))}
                </Box>

                <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: "auto", lineHeight: 1.45 }}>
                  {guide.notes}
                </Typography>
              </Box>
            </Grid>
          ))}
        </Grid>
      </Box>

      {/* ActivePower & PCB Jumpers */}
      <Box sx={panelSx}>
        <Typography component="h2" sx={{ ...sectionTitleSx, mb: 1.5 }}>
          PCB Solder Jumpers &amp; ActivePower Duty Cycling
        </Typography>
        <Grid container spacing={2}>
          <Grid item xs={12} md={6}>
            <Box sx={{ ...wellSx, height: "100%" }}>
              <Typography sx={{ ...labelCapsSx, color: TOKENS.warning, mb: 0.75 }}>
                ActivePower MOSFET Switch (Pin 1)
              </Typography>
              <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, lineHeight: 1.6 }}>
                Pin 1 across all three IDC headers is gated by an MCU-controlled MOSFET switch. During active sampling the rail powers attached sensors; during ESP32 Deep Sleep the MCU disconnects Pin 1 to bring quiescent draw below 20 µA for battery and solar deployments.
              </Typography>
            </Box>
          </Grid>
          <Grid item xs={12} md={6}>
            <Box sx={{ ...wellSx, height: "100%" }}>
              <Typography sx={{ ...labelCapsSx, color: TOKENS.accent, mb: 0.75 }}>
                Power Jumpers (P1–P5) &amp; Boot Header
              </Typography>
              <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary, lineHeight: 1.6 }}>
                Jumpers P1–P3 bridge the upstream +5V supply onto each port&apos;s 5V_Peri rail. Jumpers P4–P5 tie high-current ground planes together to prevent ground loops. Hold the BOOT button while resetting to enter UART ROM bootloader mode for USB-TTL flashing.
              </Typography>
            </Box>
          </Grid>
        </Grid>
      </Box>
    </DashboardLayout>
  );
}
