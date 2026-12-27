import { NavLink } from "react-router-dom";
import Grid from "@mui/material/Grid";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import Divider from "@mui/material/Divider";
import { IoChevronForwardOutline, IoRadioOutline } from "react-icons/io5";

import DashboardLayout from "examples/LayoutContainers/DashboardLayout";
import DashboardNavbar from "examples/Navbars/DashboardNavbar";
import { useLanguage } from "context/language";
import {
  TOKENS,
  panelSx,
  wellSx,
  monoSx,
  statusBadgeSx,
  sectionTitleSx,
  labelCapsSx,
} from "assets/theme/surfaceStyles";

const STACK_SPECS = [
  { label: "Node / Root Firmware", value: "ESP-IDF · ESP-Mesh-Lite · MSBIN v4/v5 Binary Telemetry (up to 10 kHz)" },
  { label: "Gateway Bridge", value: "ESP32 + ILI9341 240×320 Live Oscilloscope + 921600 bps UART Bridge" },
  { label: "Backend Telemetry Server", value: "Node.js WebSocket Hub + HTTP REST + SQLite Time-Series & OTA BLOB Store" },
  { label: "Web Operations Console", value: "React + MUI v5 Dark Industrial Console (v2.1)" },
];

function About() {
  const { tr } = useLanguage();
  const quickLinks = [
    {
      to: "/hardware-pinout",
      title: tr("Hardware Pinout Reference", "Tra cứu Sơ đồ Pinout"),
      subtitle: tr(
        "Inspect 2×5 IDC headers, power rails, and sensor wiring",
        "Tra cứu chuẩn chân 2×5 IDC, đường nguồn và đấu nối cảm biến"
      ),
    },
    {
      to: "/gateway",
      title: tr("Gateway Station Telemetry", "Thông số Trạm Gateway"),
      subtitle: tr(
        "Monitor ESP32 Gateway CPU, RAM, RSSI, and RTC sync",
        "Theo dõi CPU, RAM, RSSI và đồng bộ RTC của ESP32 Gateway"
      ),
    },
    {
      to: "/ota/gateway",
      title: "Gateway & Mesh OTA",
      subtitle: tr(
        "Upload ESP-IDF binaries and distribute updates over the mesh",
        "Tải lên file .bin ESP-IDF và cập nhật OTA qua mạng Mesh"
      ),
    },
    {
      to: "/map",
      title: tr("Mesh Topology Map", "Bản đồ mạng Mesh"),
      subtitle: tr(
        "Geolocate gateways and child nodes on an interactive map",
        "Định vị vị trí các Gateway và Node con trên bản đồ trực quan"
      ),
    },
  ];
  return (
    <DashboardLayout>
      <DashboardNavbar />

      {/* Overview & Quick Navigation */}
      <Grid container spacing={2.5} mb={2.5} alignItems="stretch">
        <Grid item xs={12} lg={7}>
          <Box sx={{ ...panelSx, height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 2 }}>
            <Box>
              <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, mb: 2 }}>
                <Box
                  sx={{
                    width: 40,
                    height: 40,
                    borderRadius: "8px",
                    backgroundColor: TOKENS.accentTint,
                    border: `1px solid ${TOKENS.accentBorder}`,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    color: TOKENS.accent,
                  }}
                >
                  <IoRadioOutline size={22} />
                </Box>
                <Box>
                  <Typography component="h2" sx={{ fontSize: "1.125rem", fontWeight: 600, color: TOKENS.textPrimary }}>
                    MSMS — Mesh Sensor Monitoring System
                  </Typography>
                  <Box sx={{ display: "flex", alignItems: "center", gap: 1, mt: 0.25 }}>
                    <Box component="span" sx={statusBadgeSx("info")}>
                      Console v2.1
                    </Box>
                    <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, ...monoSx }}>
                      ESP32 Wi-Fi Mesh-Lite
                    </Typography>
                  </Box>
                </Box>
              </Box>

              <Typography sx={{ fontSize: "0.875rem", color: TOKENS.textSecondary, lineHeight: 1.65 }}>
                {tr(
                  "MSMS is an end-to-end embedded telemetry and fleet management platform built for ESP32 Wi-Fi Mesh-Lite networks. Sensor nodes form a self-healing multi-hop mesh beneath a Root coordinator and forward live environmental telemetry, power status, and runtime diagnostics through an ESP32 Gateway to this WebSocket/SQLite operations console.",
                  "MSMS là nền tảng giám sát cảm biến và quản lý mạng ESP32 Wi-Fi Mesh-Lite toàn diện. Các Node cảm biến tự động tạo mạng Mesh nhiều chặng dưới Root và truyền dữ liệu đo trực tiếp, trạng thái nguồn, chẩn đoán lỗi qua ESP32 Gateway lên hệ thống WebSocket/SQLite."
                )}
              </Typography>
            </Box>

            <Box sx={{ ...wellSx, mt: 1 }}>
              <Typography sx={{ ...labelCapsSx, mb: 1 }}>
                {tr("End-to-End Signal Path", "Luồng truyền dữ liệu toàn hệ thống")}
              </Typography>
              <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textPrimary, ...monoSx }}>
                Sensor Nodes (L1–Ln) → Root Node (L0) → UART / Wi-Fi Gateway → Node.js WS/SQLite → Operations Console
              </Typography>
            </Box>
          </Box>
        </Grid>

        <Grid item xs={12} lg={5}>
          <Box sx={{ ...panelSx, height: "100%" }}>
            <Typography component="h2" sx={{ ...sectionTitleSx, mb: 1.5 }}>
              {tr("Operations Shortcuts", "Truy cập nhanh")}
            </Typography>
            <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
              {quickLinks.map((item) => (
                <Box
                  key={item.to}
                  component={NavLink}
                  to={item.to}
                  sx={{
                    ...wellSx,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 1.5,
                    textDecoration: "none",
                    transition: "border-color 150ms ease, background-color 150ms ease",
                    "&:hover": {
                      backgroundColor: TOKENS.bgElevated,
                      borderColor: TOKENS.borderStrong,
                    },
                  }}
                >
                  <Box>
                    <Typography sx={{ fontSize: "0.875rem", fontWeight: 600, color: TOKENS.textPrimary }}>
                      {item.title}
                    </Typography>
                    <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.25 }}>
                      {item.subtitle}
                    </Typography>
                  </Box>
                  <IoChevronForwardOutline size={16} color={TOKENS.textMuted} />
                </Box>
              ))}
            </Box>
          </Box>
        </Grid>
      </Grid>

      {/* Architecture Specification Table */}
      <Box sx={panelSx}>
        <Typography component="h2" sx={{ ...sectionTitleSx, mb: 1.5 }}>
          {tr("Platform Architecture & Stack", "Kiến trúc hệ thống & Công nghệ")}
        </Typography>
        <Box sx={{ display: "flex", flexDirection: "column" }}>
          {STACK_SPECS.map((spec, idx) => (
            <Box key={spec.label}>
              <Box
                sx={{
                  display: "flex",
                  flexDirection: { xs: "column", sm: "row" },
                  justifyContent: "space-between",
                  gap: 1,
                  py: 1.25,
                }}
              >
                <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textSecondary, minWidth: 200 }}>
                  {spec.label}
                </Typography>
                <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textPrimary, textAlign: { xs: "left", sm: "right" } }}>
                  {spec.value}
                </Typography>
              </Box>
              {idx < STACK_SPECS.length - 1 && <Divider sx={{ my: 0, borderColor: TOKENS.borderSubtle }} />}
            </Box>
          ))}
        </Box>
      </Box>
    </DashboardLayout>
  );
}

export default About;
