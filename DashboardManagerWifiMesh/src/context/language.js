import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

const STORAGE_KEY = "msms_ui_language_v1";

const DICTIONARY = {
  en: {
    // Sidebar section titles
    "nav.section.ops-title": "Operations",
    "nav.section.telemetry-title": "Telemetry",
    "nav.section.ota-title": "Firmware",
    "nav.section.system-title": "System",

    // Sidebar & Breadcrumb route labels
    "route.dashboard": "Dashboard",
    "route.gateway": "Gateways",
    "route.nodes": "Mesh Nodes",
    "route.map": "Mesh Map",
    "route.sensors": "Live Sensors",
    "route.history": "History & Charts",
    "route.alerts": "Alerts",
    "route.ota": "Firmware",
    "route.ota-gateway": "Gateway OTA",
    "route.ota-nodes": "Mesh Node OTA",
    "route.settings": "System",
    "route.system": "Settings",
    "route.system-settings": "Settings",
    "route.hardware-pinout": "Hardware Pinout",
    "route.about": "About",

    // Navbar
    "navbar.allGateways": "All Gateways (System-wide)",
    "navbar.nodesUnit": "nodes",
    "navbar.activeAlerts": "Active System Alerts",
    "navbar.totalAlerts": "{count} total",
    "navbar.noAlerts": "No active alerts. All monitored nodes are nominal.",
    "navbar.viewAllAlerts": "View all alerts",
    "navbar.filterByGateway": "Filter by Gateway",
    "navbar.openMenu": "Open navigation menu",
    "navbar.closeMenu": "Close navigation menu",

    // Common status & actions
    "common.online": "Online",
    "common.offline": "Offline",
    "common.all": "All",
    "common.search": "Search",
    "common.refresh": "Refresh",
    "common.save": "Save",
    "common.cancel": "Cancel",
    "common.delete": "Delete",
    "common.dismiss": "Dismiss",
    "common.apply": "Apply",
    "common.reset": "Reset",
    "common.loading": "Loading...",
    "common.noData": "No data available",
  },
  vi: {
    // Sidebar section titles (giữ thuật ngữ chuyên ngành Firmware)
    "nav.section.ops-title": "Vận hành",
    "nav.section.telemetry-title": "Giám sát & Dữ liệu",
    "nav.section.ota-title": "Firmware",
    "nav.section.system-title": "Hệ thống",

    // Sidebar & Breadcrumb route labels
    "route.dashboard": "Tổng quan",
    "route.gateway": "Gateways",
    "route.nodes": "Mesh Nodes",
    "route.map": "Bản đồ Mesh",
    "route.sensors": "Cảm biến Live",
    "route.history": "Lịch sử & Biểu đồ",
    "route.alerts": "Cảnh báo",
    "route.ota": "Firmware",
    "route.ota-gateway": "Gateway OTA",
    "route.ota-nodes": "Mesh Node OTA",
    "route.settings": "Hệ thống",
    "route.system": "Cài đặt",
    "route.system-settings": "Cài đặt",
    "route.hardware-pinout": "Sơ đồ Pinout",
    "route.about": "Giới thiệu",

    // Navbar
    "navbar.allGateways": "Tất cả Gateway (Toàn hệ thống)",
    "navbar.nodesUnit": "node",
    "navbar.activeAlerts": "Cảnh báo hệ thống",
    "navbar.totalAlerts": "Tổng {count}",
    "navbar.noAlerts": "Không có cảnh báo. Tất cả node đang hoạt động ổn định.",
    "navbar.viewAllAlerts": "Xem tất cả cảnh báo",
    "navbar.filterByGateway": "Lọc theo Gateway",
    "navbar.openMenu": "Mở menu điều hướng",
    "navbar.closeMenu": "Đóng menu điều hướng",

    // Common status & actions
    "common.online": "Online",
    "common.offline": "Offline",
    "common.all": "Tất cả",
    "common.search": "Tìm kiếm",
    "common.refresh": "Làm mới",
    "common.save": "Lưu",
    "common.cancel": "Hủy",
    "common.delete": "Xóa",
    "common.dismiss": "Đóng",
    "common.apply": "Áp dụng",
    "common.reset": "Đặt lại",
    "common.loading": "Đang tải...",
    "common.noData": "Chưa có dữ liệu",
  },
};

function readInitialLang() {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === "vi" || saved === "en") return saved;
  } catch {
    // ignore storage errors
  }
  return "en";
}

const LanguageContext = createContext({
  lang: "en",
  isVi: false,
  setLang: () => {},
  toggleLang: () => {},
  t: (key) => key,
  tr: (en) => en,
});

export function LanguageProvider({ children }) {
  const [lang, setLangState] = useState(readInitialLang);

  const setLang = useCallback((nextLang) => {
    const normalized = nextLang === "vi" ? "vi" : "en";
    setLangState(normalized);
    try {
      window.localStorage.setItem(STORAGE_KEY, normalized);
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleLang = useCallback(() => {
    setLang(lang === "vi" ? "en" : "vi");
  }, [lang, setLang]);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = lang;
    }
  }, [lang]);

  const t = useCallback(
    (key, vars) => {
      const table = DICTIONARY[lang] || DICTIONARY.en;
      let str = table[key] ?? DICTIONARY.en[key] ?? key;
      if (vars && typeof vars === "object") {
        Object.entries(vars).forEach(([k, v]) => {
          str = str.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
        });
      }
      return str;
    },
    [lang]
  );

  const tr = useCallback(
    (enText, viText) => (lang === "vi" ? viText : enText),
    [lang]
  );

  const value = useMemo(
    () => ({
      lang,
      isVi: lang === "vi",
      setLang,
      toggleLang,
      t,
      tr,
    }),
    [lang, setLang, toggleLang, t, tr]
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage() {
  return useContext(LanguageContext);
}
