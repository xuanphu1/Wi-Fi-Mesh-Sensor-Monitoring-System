import { lazy } from "react";
import {
  IoGridOutline,
  IoWifiOutline,
  IoHardwareChipOutline,
  IoMapOutline,
  IoPulseOutline,
  IoAnalyticsOutline,
  IoWarningOutline,
  IoCloudUploadOutline,
  IoGitNetworkOutline,
  IoSettingsOutline,
  IoFlashOutline,
  IoInformationCircleOutline,
} from "react-icons/io5";

const Dashboard = lazy(() => import("layouts/dashboard"));
const Gateway = lazy(() => import("layouts/gateway"));
const Nodes = lazy(() => import("layouts/nodes"));
const NodeDetail = lazy(() => import("layouts/node-detail"));
const Sensors = lazy(() => import("layouts/sensors"));
const History = lazy(() => import("layouts/history"));
const Alerts = lazy(() => import("layouts/alerts"));
const OtaGateway = lazy(() => import("layouts/ota-gateway"));
const OtaNodes = lazy(() => import("layouts/ota-nodes"));
const SystemSettings = lazy(() => import("layouts/system-settings"));
const About = lazy(() => import("layouts/about"));
const HardwarePinout = lazy(() => import("layouts/hardware-pinout"));
const MeshMap = lazy(() => import("layouts/map"));

const routes = [
  { type: "title", title: "Operations", key: "ops-title" },
  {
    type: "collapse",
    name: "Dashboard",
    key: "dashboard",
    route: "/dashboard",
    icon: <IoGridOutline size={16} />,
    component: Dashboard,
    noCollapse: true,
  },
  {
    type: "collapse",
    name: "Gateways",
    key: "gateway",
    route: "/gateway",
    icon: <IoWifiOutline size={16} />,
    component: Gateway,
    noCollapse: true,
  },
  {
    type: "collapse",
    name: "Mesh Nodes",
    key: "nodes",
    route: "/nodes",
    icon: <IoGitNetworkOutline size={16} />,
    component: Nodes,
    noCollapse: true,
  },
  {
    type: "collapse",
    name: "Mesh Map",
    key: "map",
    route: "/map",
    icon: <IoMapOutline size={16} />,
    component: MeshMap,
    noCollapse: true,
  },

  { type: "title", title: "Telemetry", key: "telemetry-title" },
  {
    type: "collapse",
    name: "Live Sensors",
    key: "sensors",
    route: "/sensors",
    icon: <IoPulseOutline size={16} />,
    component: Sensors,
    noCollapse: true,
  },
  {
    type: "collapse",
    name: "History & Charts",
    key: "history",
    route: "/history",
    icon: <IoAnalyticsOutline size={16} />,
    component: History,
    noCollapse: true,
  },
  {
    type: "collapse",
    name: "Alerts",
    key: "alerts",
    route: "/alerts",
    icon: <IoWarningOutline size={16} />,
    component: Alerts,
    noCollapse: true,
  },

  { type: "title", title: "Firmware", key: "ota-title" },
  {
    type: "collapse",
    name: "Gateway OTA",
    key: "ota-gateway",
    route: "/ota/gateway",
    icon: <IoCloudUploadOutline size={16} />,
    component: OtaGateway,
    noCollapse: true,
  },
  {
    type: "collapse",
    name: "Mesh Node OTA",
    key: "ota-nodes",
    route: "/ota/nodes",
    icon: <IoHardwareChipOutline size={16} />,
    component: OtaNodes,
    noCollapse: true,
  },

  { type: "title", title: "System", key: "system-title" },
  {
    type: "collapse",
    name: "Settings",
    key: "system-settings",
    route: "/settings/system",
    icon: <IoSettingsOutline size={16} />,
    component: SystemSettings,
    noCollapse: true,
  },
  {
    type: "collapse",
    name: "Hardware Pinout",
    key: "hardware-pinout",
    route: "/hardware-pinout",
    icon: <IoFlashOutline size={16} />,
    component: HardwarePinout,
    noCollapse: true,
  },
  {
    type: "collapse",
    name: "About",
    key: "about",
    route: "/about",
    icon: <IoInformationCircleOutline size={16} />,
    component: About,
    noCollapse: true,
  },

  // Detail route (hidden from sidebar)
  {
    key: "node-detail",
    route: "/nodes/:nodeId",
    component: NodeDetail,
  },
];

export default routes;
