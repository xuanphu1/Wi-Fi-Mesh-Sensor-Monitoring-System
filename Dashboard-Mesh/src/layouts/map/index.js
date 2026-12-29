import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import Grid from "@mui/material/Grid";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogTitle from "@mui/material/DialogTitle";
import DialogContent from "@mui/material/DialogContent";
import DialogActions from "@mui/material/DialogActions";
import TextField from "@mui/material/TextField";
import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import {
  IoLocateOutline,
  IoAddOutline,
  IoLayersOutline,
  IoNavigateOutline,
  IoScanOutline,
} from "react-icons/io5";

import DashboardLayout from "examples/LayoutContainers/DashboardLayout";
import DashboardNavbar from "examples/Navbars/DashboardNavbar";
import { useMeshNodesFromWebSocket } from "hooks/useMeshNodesFromWebSocket";
import { useMeshRealtime } from "context/meshRealtime";
import {
  TOKENS,
  panelSx,
  wellSx,
  monoSx,
  statusBadgeSx,
  sectionTitleSx,
  filterInputSx,
  selectMenuProps,
  dialogPaperSx,
  primaryBtnSx,
  secondaryBtnSx,
} from "assets/theme/surfaceStyles";

const MESH_COLOR_PALETTES = [
  { primary: "#38BDF8", bg: "rgba(56, 189, 248, 0.20)" },
  { primary: "#22C55E", bg: "rgba(34, 197, 94, 0.20)" },
  { primary: "#F59E0B", bg: "rgba(245, 158, 11, 0.20)" },
  { primary: "#A78BFA", bg: "rgba(167, 139, 250, 0.20)" },
  { primary: "#F472B6", bg: "rgba(244, 114, 182, 0.20)" },
  { primary: "#2DD4BF", bg: "rgba(45, 212, 191, 0.20)" },
];

const MAP_TILE_PROVIDERS = {
  dark: {
    name: "Dark Map",
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom: 19,
    darkFilter: true,
  },
  osm: {
    name: "OpenStreetMap",
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom: 19,
    darkFilter: false,
  },
  satellite: {
    name: "Satellite",
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution: "Tiles &copy; Esri",
    maxZoom: 18,
    darkFilter: false,
  },
};

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildGatewayArrowIcon(color, isOnline) {
  const statusDot = isOnline ? "#22C55E" : "#EF4444";
  return L.divIcon({
    className: "custom-gateway-arrow-marker",
    html: `
      <div style="position:relative;width:20px;height:24px;display:flex;align-items:center;justify-content:center;cursor:pointer;">
        <svg width="20" height="24" viewBox="0 0 20 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="display:block;filter:drop-shadow(0 2px 3px rgba(0,0,0,0.65));">
          <path d="M10 22.5L2.2 4.5L10 8.5L17.8 4.5L10 22.5Z" fill="${color}" stroke="#0B0F17" stroke-width="1.6" stroke-linejoin="round"/>
          <circle cx="10" cy="11.2" r="2.3" fill="${statusDot}" stroke="#0B0F17" stroke-width="1"/>
        </svg>
      </div>
    `,
    iconSize: [20, 24],
    iconAnchor: [10, 23],
    popupAnchor: [0, -22],
    tooltipAnchor: [0, -22],
  });
}

function buildNodePinIcon(color, isOnline) {
  const statusColor = isOnline ? "#22C55E" : "#EF4444";
  return L.divIcon({
    className: "custom-node-pin-marker",
    html: `
      <div style="position:relative;width:16px;height:16px;display:flex;align-items:center;justify-content:center;cursor:pointer;">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" style="display:block;filter:drop-shadow(0 1px 2px rgba(0,0,0,0.65));">
          <circle cx="8" cy="8" r="5.5" fill="#131A27" stroke="${color}" stroke-width="2"/>
          <circle cx="8" cy="8" r="2.4" fill="${statusColor}"/>
        </svg>
      </div>
    `,
    iconSize: [16, 16],
    iconAnchor: [8, 8],
    popupAnchor: [0, -10],
    tooltipAnchor: [0, -10],
  });
}

export default function MeshMap() {
  const {
    gateways = [],
    allGateways = [],
    nodes = [],
    selectedGatewayId = "all",
    setSelectedGatewayId,
    updateGatewayMeta,
    updateNodeMeta,
  } = useMeshNodesFromWebSocket();
  const { gatewayStatusByGw = {} } = useMeshRealtime();

  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const tileLayerRef = useRef(null);
  const markersLayerRef = useRef(null);
  const linesLayerRef = useRef(null);
  const gatewayMarkersRef = useRef(new Map());
  const nodeMarkersRef = useRef(new Map());
  const linksRef = useRef(new Map());
  const hasAutoFittedRef = useRef(false);
  const lastFittedFilterRef = useRef(selectedGatewayId || "all");
  const latestBoundsRef = useRef([]);
  const latestDevicesRef = useRef({ gateways: new Map(), nodes: new Map() });
  const isPickingRef = useRef(false);

  const [tileMode, setTileMode] = useState("dark");
  const selectedGatewayFilter = selectedGatewayId || "all";
  const handleSelectGatewayFilter = (val) => {
    if (setSelectedGatewayId) setSelectedGatewayId(val);
  };

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingTarget, setEditingTarget] = useState(null);
  const [inputLat, setInputLat] = useState("");
  const [inputLon, setInputLon] = useState("");
  const [inputLocation, setInputLocation] = useState("");
  const [inputName, setInputName] = useState("");
  const [isPickingFromMap, setIsPickingFromMap] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [geoError, setGeoError] = useState("");

  useEffect(() => {
    isPickingRef.current = isPickingFromMap;
  }, [isPickingFromMap]);

  const gatewayColorMap = useMemo(() => {
    const map = new Map();
    (allGateways.length > 0 ? allGateways : gateways).forEach((gw, idx) => {
      map.set(gw.gw_id, MESH_COLOR_PALETTES[idx % MESH_COLOR_PALETTES.length]);
    });
    return map;
  }, [allGateways, gateways]);

  const positionedGateways = useMemo(
    () =>
      gateways.filter((g) => {
        const hasCoords =
          Number.isFinite(Number(g.latitude)) &&
          Number.isFinite(Number(g.longitude)) &&
          (Number(g.latitude) !== 0 || Number(g.longitude) !== 0);
        if (!hasCoords) return false;
        if (selectedGatewayFilter !== "all" && g.gw_id !== selectedGatewayFilter) return false;
        return true;
      }),
    [gateways, selectedGatewayFilter]
  );

  const positionedNodes = useMemo(
    () =>
      nodes.filter((n) => {
        const hasCoords =
          Number.isFinite(Number(n.latitude)) &&
          Number.isFinite(Number(n.longitude)) &&
          (Number(n.latitude) !== 0 || Number(n.longitude) !== 0);
        if (!hasCoords) return false;
        if (selectedGatewayFilter !== "all" && (n.gw_id || "gw-default") !== selectedGatewayFilter) return false;
        return true;
      }),
    [nodes, selectedGatewayFilter]
  );

  const unpositionedDevices = useMemo(() => {
    const list = [];
    gateways.forEach((g) => {
      const hasCoords =
        Number.isFinite(Number(g.latitude)) &&
        Number.isFinite(Number(g.longitude)) &&
        (Number(g.latitude) !== 0 || Number(g.longitude) !== 0);
      if (!hasCoords) {
        list.push({
          type: "gateway",
          id: g.gw_id,
          mac: g.mac || g.root_mac,
          name: g.name || g.gw_id,
          gw_id: g.gw_id,
          location: g.location || "",
        });
      }
    });
    nodes.forEach((n) => {
      const hasCoords =
        Number.isFinite(Number(n.latitude)) &&
        Number.isFinite(Number(n.longitude)) &&
        (Number(n.latitude) !== 0 || Number(n.longitude) !== 0);
      if (!hasCoords) {
        list.push({
          type: "node",
          id: n.mac || n.id,
          mac: n.mac || n.id,
          name: n.nodeName || n.name || n.mac || n.id,
          gw_id: n.gw_id || "gw-default",
          location: n.nodeLocation || n.location || "",
        });
      }
    });
    return list;
  }, [gateways, nodes]);

  const handleOpenEdit = useCallback((device) => {
    setEditingTarget(device);
    setInputLat(device.latitude != null ? String(device.latitude) : "");
    setInputLon(device.longitude != null ? String(device.longitude) : "");
    setInputLocation(device.location || device.nodeLocation || "");
    setInputName(device.name || device.nodeName || device.id || "");
    setIsPickingFromMap(false);
    setGeoError("");
    setDialogOpen(true);
  }, []);

  const handleFitView = useCallback(() => {
    const map = mapInstanceRef.current;
    const bounds = latestBoundsRef.current;
    if (!map || !bounds || bounds.length === 0) return;
    if (bounds.length === 1) {
      map.setView(bounds[0], 15, { animate: true });
    } else {
      map.fitBounds(bounds, { padding: [50, 50], maxZoom: 16, animate: true });
    }
  }, []);

  const handleSaveCoordinates = async () => {
    if (!editingTarget) return;
    setIsSaving(true);
    const lat = inputLat.trim() !== "" ? Number(inputLat.trim()) : null;
    const lon = inputLon.trim() !== "" ? Number(inputLon.trim()) : null;
    try {
      const meta = {
        name: inputName.trim() || editingTarget.name,
        location: inputLocation.trim(),
        latitude: lat,
        longitude: lon,
      };
      if (editingTarget.type === "gateway") {
        await updateGatewayMeta(editingTarget.id, meta);
      } else {
        await updateNodeMeta(editingTarget.id, meta);
      }
      setDialogOpen(false);
      setEditingTarget(null);
    } catch (err) {
      setGeoError(`Failed to save coordinates: ${err.message}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleApplyPreset = (lat, lon, locName) => {
    setInputLat(String(lat));
    setInputLon(String(lon));
    if (!inputLocation && locName) setInputLocation(locName);
  };

  const handleGetDeviceGps = () => {
    setGeoError("");
    if (!navigator.geolocation) {
      setGeoError("Geolocation is not supported by this browser.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setInputLat(String(pos.coords.latitude.toFixed(6)));
        setInputLon(String(pos.coords.longitude.toFixed(6)));
      },
      (err) => {
        setGeoError(`Unable to acquire GPS coordinates: ${err.message}`);
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  // Initialize Leaflet Map
  useEffect(() => {
    if (!mapContainerRef.current || mapInstanceRef.current) return undefined;

    const map = L.map(mapContainerRef.current, {
      center: [16.0544, 107.5],
      zoom: 6,
      zoomControl: false,
    });
    L.control.zoom({ position: "bottomright" }).addTo(map);

    const provider = MAP_TILE_PROVIDERS.dark;
    const tileLayer = L.tileLayer(provider.url, {
      attribution: provider.attribution,
      maxZoom: provider.maxZoom,
    }).addTo(map);

    const linesLayer = L.layerGroup().addTo(map);
    const markersLayer = L.layerGroup().addTo(map);

    tileLayerRef.current = tileLayer;
    linesLayerRef.current = linesLayer;
    markersLayerRef.current = markersLayer;
    mapInstanceRef.current = map;

    map.on("click", (e) => {
      if (isPickingRef.current) {
        setInputLat(e.latlng.lat.toFixed(6));
        setInputLon(e.latlng.lng.toFixed(6));
        setIsPickingFromMap(false);
        setDialogOpen(true);
      }
    });

    return () => {
      gatewayMarkersRef.current.clear();
      nodeMarkersRef.current.clear();
      linksRef.current.clear();
      hasAutoFittedRef.current = false;
      map.remove();
      mapInstanceRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!mapInstanceRef.current || !tileLayerRef.current) return;
    const provider = MAP_TILE_PROVIDERS[tileMode] || MAP_TILE_PROVIDERS.dark;
    tileLayerRef.current.setUrl(provider.url);
  }, [tileMode]);

  useEffect(() => {
    if (!mapInstanceRef.current || !markersLayerRef.current || !linesLayerRef.current) return;
    const map = mapInstanceRef.current;
    const markersGroup = markersLayerRef.current;
    const linesGroup = linesLayerRef.current;

    const bounds = [];
    const gatewayCoordsMap = new Map();
    const activeGwIds = new Set();
    const activeNodeIds = new Set();
    const activeLinkKeys = new Set();

    // Count connected nodes per gateway for richer hover tooltip
    const nodeCountByGw = new Map();
    nodes.forEach((n) => {
      const gid = n.gw_id || "gw-default";
      const cur = nodeCountByGw.get(gid) || { total: 0, online: 0 };
      cur.total += 1;
      if (n.online) cur.online += 1;
      nodeCountByGw.set(gid, cur);
    });

    positionedGateways.forEach((gw) => {
      const lat = Number(gw.latitude);
      const lon = Number(gw.longitude);
      const latLng = [lat, lon];
      bounds.push(latLng);
      gatewayCoordsMap.set(gw.gw_id, latLng);
      activeGwIds.add(gw.gw_id);
      latestDevicesRef.current.gateways.set(gw.gw_id, gw);

      const palette = gatewayColorMap.get(gw.gw_id) || MESH_COLOR_PALETTES[0];
      const isOnline = gw.status === "online";
      const gwStat = gatewayStatusByGw[gw.gw_id] || null;
      const counts = nodeCountByGw.get(gw.gw_id) || { total: 0, online: 0 };
      const safeGwId = escapeHtml(gw.gw_id);
      const safeName = escapeHtml(gw.name || gw.gw_id);
      const safeLocation = escapeHtml(gw.location || "Unassigned");
      const safeMac = escapeHtml(gw.mac || gw.root_mac || gwStat?.mac || "—");
      const rssiText =
        gwStat && Number.isFinite(Number(gwStat.wifiRssi)) ? `${Number(gwStat.wifiRssi)} dBm` : null;
      const cpuText =
        gwStat && Number.isFinite(Number(gwStat.cpuLoadPercent))
          ? `${Number(gwStat.cpuLoadPercent).toFixed(0)}%`
          : null;
      const domBtnId = `btn-edit-gw-${String(gw.gw_id).replace(/[^a-zA-Z0-9_-]/g, "_")}`;

      const tooltipHtml = `
        <div style="background:#131A27;color:#F1F5F9;padding:10px 12px;border-radius:8px;border:1px solid #2D3B54;min-width:210px;font-family:inherit;box-shadow:0 8px 20px rgba(0,0,0,0.45);">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:4px;">
            <span style="font-weight:700;font-size:10px;letter-spacing:0.05em;color:${palette.primary};text-transform:uppercase;">Gateway</span>
            <span style="font-size:10px;font-weight:600;color:${isOnline ? "#22C55E" : "#EF4444"};">${isOnline ? "ONLINE" : "OFFLINE"}</span>
          </div>
          <div style="font-size:13px;font-weight:600;color:#F1F5F9;margin-bottom:4px;">${safeName}</div>
          <div style="font-size:11px;color:#94A3B8;margin-bottom:2px;">ID: <span style="font-family:monospace;color:#CBD5E1;">${safeGwId}</span></div>
          <div style="font-size:11px;color:#94A3B8;margin-bottom:2px;">Location: ${safeLocation}</div>
          <div style="font-size:11px;color:#94A3B8;margin-bottom:2px;font-family:monospace;">MAC: ${safeMac}</div>
          <div style="font-size:11px;color:#94A3B8;margin-bottom:2px;font-family:monospace;">Coords: ${lat.toFixed(5)}, ${lon.toFixed(5)}</div>
          <div style="display:flex;gap:10px;margin-top:4px;padding-top:4px;border-top:1px solid #1E293B;font-size:11px;color:#94A3B8;font-family:monospace;">
            <span>Nodes: ${counts.online}/${counts.total}</span>
            ${rssiText ? `<span>RSSI: ${rssiText}</span>` : ""}
            ${cpuText ? `<span>CPU: ${cpuText}</span>` : ""}
          </div>
          <div style="font-size:10px;color:#7B8CA6;margin-top:4px;">Click arrow to edit coordinates</div>
        </div>
      `;

      const popupHtml = `
        <div style="background:#131A27;color:#F1F5F9;padding:12px 14px;border-radius:8px;border:1px solid #2D3B54;min-width:225px;font-family:inherit;">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
            <span style="font-weight:700;font-size:11px;color:${palette.primary};text-transform:uppercase;">Gateway Station</span>
            <span style="font-size:10px;font-weight:600;color:${isOnline ? "#22C55E" : "#EF4444"};">${isOnline ? "ONLINE" : "OFFLINE"}</span>
          </div>
          <div style="font-size:13px;font-weight:600;margin-bottom:4px;">${safeName}</div>
          <div style="font-size:11px;color:#94A3B8;margin-bottom:2px;">Location: ${safeLocation}</div>
          <div style="font-size:11px;color:#94A3B8;margin-bottom:2px;font-family:monospace;">MAC: ${safeMac}</div>
          <div style="font-size:11px;color:#94A3B8;margin-bottom:8px;font-family:monospace;">Coords: ${lat.toFixed(5)}, ${lon.toFixed(5)}</div>
          <button id="${domBtnId}" style="width:100%;padding:6px 10px;border-radius:6px;border:none;background:#38BDF8;color:#082032;font-weight:600;font-size:11px;cursor:pointer;">
            Edit Coordinates
          </button>
        </div>
      `;

      const iconSig = `${palette.primary}|${isOnline}`;
      const posSig = `${lat.toFixed(6)},${lon.toFixed(6)}`;
      const existing = gatewayMarkersRef.current.get(gw.gw_id);

      if (existing) {
        if (existing.posSig !== posSig) {
          existing.marker.setLatLng(latLng);
          existing.posSig = posSig;
        }
        if (existing.iconSig !== iconSig) {
          existing.marker.setIcon(buildGatewayArrowIcon(palette.primary, isOnline));
          existing.iconSig = iconSig;
        }
        if (existing.tooltipHtml !== tooltipHtml) {
          existing.marker.setTooltipContent(tooltipHtml);
          existing.tooltipHtml = tooltipHtml;
        }
        if (existing.popupHtml !== popupHtml) {
          existing.marker.setPopupContent(popupHtml);
          existing.popupHtml = popupHtml;
        }
      } else {
        const marker = L.marker(latLng, {
          icon: buildGatewayArrowIcon(palette.primary, isOnline),
          zIndexOffset: 300,
        }).addTo(markersGroup);
        marker.bindTooltip(tooltipHtml, {
          direction: "top",
          offset: [0, -22],
          opacity: 1,
          className: "custom-leaflet-tooltip",
        });
        marker.bindPopup(popupHtml, { className: "custom-leaflet-popup" });
        marker.on("popupopen", () => {
          const btn = document.getElementById(domBtnId);
          if (btn) {
            btn.onclick = () => {
              const latestGw = latestDevicesRef.current.gateways.get(gw.gw_id) || gw;
              handleOpenEdit({ ...latestGw, type: "gateway", id: latestGw.gw_id });
            };
          }
        });
        gatewayMarkersRef.current.set(gw.gw_id, {
          marker,
          posSig,
          iconSig,
          tooltipHtml,
          popupHtml,
        });
      }
    });

    // Remove stale gateway markers
    for (const [gwId, entry] of gatewayMarkersRef.current.entries()) {
      if (!activeGwIds.has(gwId)) {
        markersGroup.removeLayer(entry.marker);
        gatewayMarkersRef.current.delete(gwId);
      }
    }

    positionedNodes.forEach((node) => {
      const nodeKey = String(node.mac || node.id);
      const lat = Number(node.latitude);
      const lon = Number(node.longitude);
      const latLng = [lat, lon];
      bounds.push(latLng);
      activeNodeIds.add(nodeKey);
      latestDevicesRef.current.nodes.set(nodeKey, node);

      const gwId = node.gw_id || "gw-default";
      const palette = gatewayColorMap.get(gwId) || MESH_COLOR_PALETTES[0];
      const isOnline = Boolean(node.online);
      const meshLevel = node.meshLevel != null ? node.meshLevel : 1;

      const gwCoords = gatewayCoordsMap.get(gwId);
      if (gwCoords) {
        const linkKey = `${gwId}->${nodeKey}`;
        activeLinkKeys.add(linkKey);
        const linkSig = `${gwCoords[0].toFixed(6)},${gwCoords[1].toFixed(6)}|${lat.toFixed(6)},${lon.toFixed(6)}|${palette.primary}`;
        const existingLink = linksRef.current.get(linkKey);
        if (existingLink) {
          if (existingLink.sig !== linkSig) {
            existingLink.line.setLatLngs([gwCoords, latLng]);
            existingLink.line.setStyle({ color: palette.primary });
            existingLink.sig = linkSig;
          }
        } else {
          const line = L.polyline([gwCoords, latLng], {
            color: palette.primary,
            weight: 1.75,
            opacity: 0.65,
            dashArray: "5, 6",
          }).addTo(linesGroup);
          linksRef.current.set(linkKey, { line, sig: linkSig });
        }
      }

      const safeId = nodeKey.replace(/[^a-zA-Z0-9_-]/g, "_");
      const safeName = escapeHtml(node.nodeName || node.name || node.mac || node.id);
      const safeLoc = escapeHtml(node.nodeLocation || node.location || "Unassigned");
      const safeMac = escapeHtml(node.mac || node.id);
      const batteryText = Number.isFinite(Number(node.b)) ? `${Number(node.b)}%` : null;
      const lossText = Number.isFinite(Number(node.packetLoss))
        ? `${Number(node.packetLoss).toFixed(1)}%`
        : null;

      const tooltipHtml = `
        <div style="background:#131A27;color:#F1F5F9;padding:10px 12px;border-radius:8px;border:1px solid #2D3B54;min-width:205px;font-family:inherit;box-shadow:0 8px 20px rgba(0,0,0,0.45);">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:4px;">
            <span style="font-weight:700;font-size:10px;letter-spacing:0.05em;color:${palette.primary};text-transform:uppercase;">${meshLevel === 255 ? "Wi-Fi Standalone Node" : `Mesh Node L${meshLevel}`}</span>
            <span style="font-size:10px;font-weight:600;color:${isOnline ? "#22C55E" : "#EF4444"};">${isOnline ? "ONLINE" : "OFFLINE"}</span>
          </div>
          <div style="font-size:13px;font-weight:600;margin-bottom:4px;">${safeName}</div>
          <div style="font-size:11px;color:#94A3B8;margin-bottom:2px;">Location: ${safeLoc}</div>
          <div style="font-size:11px;color:#94A3B8;margin-bottom:2px;font-family:monospace;">MAC/IP: ${safeMac}</div>
          <div style="font-size:11px;color:#94A3B8;font-family:monospace;">Coords: ${lat.toFixed(5)}, ${lon.toFixed(5)}</div>
          ${(batteryText || lossText) ? `
            <div style="display:flex;gap:10px;margin-top:4px;padding-top:4px;border-top:1px solid #1E293B;font-size:11px;color:#94A3B8;font-family:monospace;">
              ${batteryText ? `<span>Bat: ${batteryText}</span>` : ""}
              ${lossText ? `<span>Loss: ${lossText}</span>` : ""}
            </div>
          ` : ""}
        </div>
      `;

      const popupHtml = `
        <div style="background:#131A27;color:#F1F5F9;padding:12px 14px;border-radius:8px;border:1px solid #2D3B54;min-width:220px;font-family:inherit;">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
            <span style="font-weight:700;font-size:11px;color:${palette.primary};text-transform:uppercase;">${meshLevel === 255 ? "Wi-Fi Standalone Node" : `Mesh Node L${meshLevel}`}</span>
            <span style="font-size:10px;font-weight:600;color:${isOnline ? "#22C55E" : "#EF4444"};">${isOnline ? "ONLINE" : "OFFLINE"}</span>
          </div>
          <div style="font-size:13px;font-weight:600;margin-bottom:4px;">${safeName}</div>
          <div style="font-size:11px;color:#94A3B8;margin-bottom:2px;">Location: ${safeLoc}</div>
          <div style="font-size:11px;color:#94A3B8;margin-bottom:2px;font-family:monospace;">MAC/IP: ${safeMac}</div>
          <div style="font-size:11px;color:#94A3B8;margin-bottom:8px;font-family:monospace;">Coords: ${lat.toFixed(5)}, ${lon.toFixed(5)}</div>
          <button id="btn-edit-node-${safeId}" style="width:100%;padding:6px 10px;border-radius:6px;border:none;background:#38BDF8;color:#082032;font-weight:600;font-size:11px;cursor:pointer;">
            Edit Coordinates
          </button>
        </div>
      `;

      const iconSig = `${palette.primary}|${isOnline}`;
      const posSig = `${lat.toFixed(6)},${lon.toFixed(6)}`;
      const existing = nodeMarkersRef.current.get(nodeKey);

      if (existing) {
        if (existing.posSig !== posSig) {
          existing.marker.setLatLng(latLng);
          existing.posSig = posSig;
        }
        if (existing.iconSig !== iconSig) {
          existing.marker.setIcon(buildNodePinIcon(palette.primary, isOnline));
          existing.iconSig = iconSig;
        }
        if (existing.tooltipHtml !== tooltipHtml) {
          existing.marker.setTooltipContent(tooltipHtml);
          existing.tooltipHtml = tooltipHtml;
        }
        if (existing.popupHtml !== popupHtml) {
          existing.marker.setPopupContent(popupHtml);
          existing.popupHtml = popupHtml;
        }
      } else {
        const marker = L.marker(latLng, {
          icon: buildNodePinIcon(palette.primary, isOnline),
          zIndexOffset: 200,
        }).addTo(markersGroup);
        marker.bindTooltip(tooltipHtml, {
          direction: "top",
          offset: [0, -10],
          opacity: 1,
          className: "custom-leaflet-tooltip",
        });
        marker.bindPopup(popupHtml, { className: "custom-leaflet-popup" });
        marker.on("popupopen", () => {
          const btn = document.getElementById(`btn-edit-node-${safeId}`);
          if (btn) {
            btn.onclick = () => {
              const latestNode = latestDevicesRef.current.nodes.get(nodeKey) || node;
              handleOpenEdit({ ...latestNode, type: "node", id: latestNode.mac || latestNode.id });
            };
          }
        });
        nodeMarkersRef.current.set(nodeKey, {
          marker,
          posSig,
          iconSig,
          tooltipHtml,
          popupHtml,
        });
      }
    });

    // Remove stale node markers & links
    for (const [nodeKey, entry] of nodeMarkersRef.current.entries()) {
      if (!activeNodeIds.has(nodeKey)) {
        markersGroup.removeLayer(entry.marker);
        nodeMarkersRef.current.delete(nodeKey);
      }
    }
    for (const [linkKey, entry] of linksRef.current.entries()) {
      if (!activeLinkKeys.has(linkKey)) {
        linesGroup.removeLayer(entry.line);
        linksRef.current.delete(linkKey);
      }
    }

    latestBoundsRef.current = bounds;

    // Fit map view ONLY on initial data arrival or explicit gateway filter change;
    // never snap back while user is zooming/panning during live telemetry updates.
    const filterChanged = lastFittedFilterRef.current !== selectedGatewayFilter;
    if (bounds.length > 0 && !isPickingRef.current && (!hasAutoFittedRef.current || filterChanged)) {
      if (bounds.length === 1) {
        map.setView(bounds[0], 15);
      } else {
        map.fitBounds(bounds, { padding: [50, 50], maxZoom: 16 });
      }
      hasAutoFittedRef.current = true;
      lastFittedFilterRef.current = selectedGatewayFilter;
    }
  }, [positionedGateways, positionedNodes, nodes, gatewayColorMap, gatewayStatusByGw, selectedGatewayFilter, handleOpenEdit]);

  return (
    <DashboardLayout>
      <DashboardNavbar />

      {/* Top Controls Bar */}
      <Box sx={{ ...panelSx, mb: 2.5 }}>
        <Grid container spacing={2} alignItems="center">
          <Grid item xs={12} md={4}>
            <Typography component="h2" sx={sectionTitleSx}>
              Mesh Topology &amp; Geolocation
            </Typography>
            <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.25 }}>
              Plot gateway stations, child nodes, and parent-child wireless links.
            </Typography>
          </Grid>

          <Grid item xs={12} sm={6} md={3}>
            <FormControl fullWidth size="small" sx={filterInputSx}>
              <InputLabel id="map-gw-filter-label">Filter by Gateway</InputLabel>
              <Select
                labelId="map-gw-filter-label"
                label="Filter by Gateway"
                value={selectedGatewayFilter}
                onChange={(e) => handleSelectGatewayFilter(e.target.value)}
                MenuProps={selectMenuProps}
              >
                <MenuItem value="all">All Mesh Networks ({(allGateways.length > 0 ? allGateways : gateways).length} Gateways)</MenuItem>
                {(allGateways.length > 0 ? allGateways : gateways).map((g) => {
                  const palette = gatewayColorMap.get(g.gw_id) || MESH_COLOR_PALETTES[0];
                  return (
                    <MenuItem key={g.gw_id} value={g.gw_id}>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                        <Box sx={{ width: 8, height: 8, borderRadius: "50%", backgroundColor: palette.primary }} />
                        <span>
                          {g.name || g.gw_id} ({g.gw_id})
                        </span>
                      </Box>
                    </MenuItem>
                  );
                })}
              </Select>
            </FormControl>
          </Grid>

          <Grid item xs={12} sm={6} md={5} sx={{ display: "flex", justifyContent: { xs: "flex-start", md: "flex-end" }, gap: 1, flexWrap: "wrap" }}>
            <Button
              size="small"
              onClick={handleFitView}
              disabled={positionedGateways.length === 0 && positionedNodes.length === 0}
              startIcon={<IoScanOutline size={15} />}
              sx={secondaryBtnSx}
            >
              Fit View
            </Button>

            <Button
              size="small"
              onClick={() => {
                const modes = ["dark", "osm", "satellite"];
                setTileMode(modes[(modes.indexOf(tileMode) + 1) % modes.length]);
              }}
              startIcon={<IoLayersOutline size={15} />}
              sx={secondaryBtnSx}
            >
              {MAP_TILE_PROVIDERS[tileMode]?.name}
            </Button>

            <Button
              size="small"
              variant="contained"
              onClick={() => {
                const first =
                  unpositionedDevices[0] ||
                  (gateways[0] ? { ...gateways[0], type: "gateway", id: gateways[0].gw_id } : null);
                if (first) handleOpenEdit(first);
                else setDialogOpen(true);
              }}
              startIcon={<IoAddOutline size={16} />}
              sx={primaryBtnSx}
            >
              Assign Coordinates
            </Button>
          </Grid>
        </Grid>

        {/* Legend & Stats */}
        <Box
          sx={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            mt: 2,
            pt: 1.5,
            borderTop: `1px solid ${TOKENS.borderSubtle}`,
            gap: 1.5,
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
            <Box component="span" sx={statusBadgeSx("info")}>
              Positioned: {positionedGateways.length}/{gateways.length} Gateways · {positionedNodes.length}/{nodes.length} Nodes
            </Box>
            {unpositionedDevices.length > 0 && (
              <Box component="span" sx={statusBadgeSx("warning")}>
                Unpositioned: {unpositionedDevices.length}
              </Box>
            )}
          </Box>

          <Box sx={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
            {gateways.map((g) => {
              const palette = gatewayColorMap.get(g.gw_id) || MESH_COLOR_PALETTES[0];
              return (
                <Box key={g.gw_id} sx={{ display: "inline-flex", alignItems: "center", gap: 0.75 }}>
                  <Box sx={{ width: 10, height: 10, borderRadius: "3px", backgroundColor: palette.primary }} />
                  <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary }}>
                    {g.name || g.gw_id}
                  </Typography>
                </Box>
              );
            })}
          </Box>
        </Box>
      </Box>

      {/* Map Canvas + Unpositioned Sidebar */}
      <Grid container spacing={2}>
        <Grid item xs={12} lg={unpositionedDevices.length > 0 ? 9 : 12}>
          <Box
            sx={{
              ...panelSx,
              p: 0,
              overflow: "hidden",
              position: "relative",
              "& .leaflet-container": {
                backgroundColor: TOKENS.bgCanvas,
              },
              "& .leaflet-control-zoom": {
                border: `1px solid ${TOKENS.borderStrong} !important`,
                borderRadius: "8px !important",
                overflow: "hidden",
                boxShadow: "0 6px 18px rgba(0, 0, 0, 0.4) !important",
              },
              "& .leaflet-control-zoom a": {
                backgroundColor: `${TOKENS.bgSurface} !important`,
                color: `${TOKENS.textPrimary} !important`,
                borderColor: `${TOKENS.borderDefault} !important`,
                "&:hover": {
                  backgroundColor: `${TOKENS.bgElevated} !important`,
                  color: `${TOKENS.accent} !important`,
                },
              },
              "& .custom-leaflet-tooltip": {
                backgroundColor: "transparent",
                border: "none",
                boxShadow: "none",
                padding: 0,
              },
              "& .custom-leaflet-tooltip::before": {
                display: "none",
              },
              "& .custom-leaflet-popup .leaflet-popup-content-wrapper": {
                backgroundColor: "transparent",
                boxShadow: "none",
                padding: 0,
              },
              "& .custom-leaflet-popup .leaflet-popup-content": {
                margin: 0,
              },
              "& .custom-leaflet-popup .leaflet-popup-tip-container": {
                display: "none",
              },
              "& .custom-leaflet-popup a.leaflet-popup-close-button": {
                color: TOKENS.textSecondary,
                top: "8px",
                right: "8px",
                "&:hover": {
                  color: TOKENS.textPrimary,
                },
              },
              ...(MAP_TILE_PROVIDERS[tileMode]?.darkFilter
                ? {
                    "& .leaflet-tile-pane": {
                      filter: "invert(100%) hue-rotate(180deg) brightness(92%) contrast(90%) saturate(75%)",
                    },
                  }
                : {}),
            }}
          >
            {isPickingFromMap && (
              <Box
                sx={{
                  position: "absolute",
                  top: 14,
                  left: "50%",
                  transform: "translateX(-50%)",
                  zIndex: 1000,
                  backgroundColor: TOKENS.bgElevated,
                  border: `1px solid ${TOKENS.accent}`,
                  color: TOKENS.textPrimary,
                  px: 2,
                  py: 1,
                  borderRadius: "8px",
                  boxShadow: "0 8px 24px rgba(0,0,0,0.45)",
                  display: "flex",
                  alignItems: "center",
                  gap: 1.5,
                }}
              >
                <IoLocateOutline size={16} color={TOKENS.accent} />
                <Typography sx={{ fontSize: "0.8125rem", fontWeight: 500 }}>
                  Click anywhere on the map to set coordinates for {editingTarget?.name || "device"}
                </Typography>
                <Button size="small" onClick={() => setIsPickingFromMap(false)} sx={{ color: TOKENS.accent, minWidth: 0, textTransform: "none" }}>
                  Cancel
                </Button>
              </Box>
            )}

            <div
              ref={mapContainerRef}
              style={{
                width: "100%",
                height: "640px",
                zIndex: 1,
              }}
            />
          </Box>
        </Grid>

        {unpositionedDevices.length > 0 && (
          <Grid item xs={12} lg={3}>
            <Box sx={{ ...panelSx, height: 640, display: "flex", flexDirection: "column" }}>
              <Typography component="h3" sx={sectionTitleSx}>
                Unpositioned Devices ({unpositionedDevices.length})
              </Typography>
              <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.25, mb: 1.5 }}>
                Assign latitude/longitude to plot devices on the map.
              </Typography>

              <Box sx={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: 1 }}>
                {unpositionedDevices.map((d) => (
                  <Box
                    key={`${d.type}-${d.id}`}
                    sx={{
                      ...wellSx,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 1,
                    }}
                  >
                    <Box sx={{ minWidth: 0 }}>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, mb: 0.25 }}>
                        <Box component="span" sx={statusBadgeSx(d.type === "gateway" ? "info" : "success")}>
                          {d.type === "gateway" ? "GW" : "NODE"}
                        </Box>
                        <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textPrimary }} noWrap>
                          {d.name}
                        </Typography>
                      </Box>
                      <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textMuted, ...monoSx }} noWrap>
                        {d.mac || d.id}
                      </Typography>
                    </Box>

                    <Button size="small" onClick={() => handleOpenEdit(d)} sx={{ ...secondaryBtnSx, minWidth: 0, px: 1.25, minHeight: "30px" }}>
                      Set
                    </Button>
                  </Box>
                ))}
              </Box>
            </Box>
          </Grid>
        )}
      </Grid>

      {/* Coordinate Assignment Dialog */}
      <Dialog
        open={dialogOpen}
        onClose={() => !isSaving && setDialogOpen(false)}
        maxWidth="sm"
        fullWidth
        PaperProps={{ sx: dialogPaperSx }}
      >
        <DialogTitle sx={{ fontSize: "1rem", fontWeight: 600, color: TOKENS.textPrimary }}>
          Assign Device Coordinates
        </DialogTitle>

        <DialogContent dividers sx={{ borderColor: TOKENS.borderSubtle }}>
          <FormControl fullWidth size="small" sx={{ ...filterInputSx, mb: 2, mt: 0.5 }}>
            <InputLabel id="target-device-select-label">Target Device</InputLabel>
            <Select
              labelId="target-device-select-label"
              label="Target Device"
              value={editingTarget ? `${editingTarget.type}:${editingTarget.id}` : ""}
              onChange={(e) => {
                const [type, id] = e.target.value.split(":");
                if (type === "gateway") {
                  const gw = gateways.find((g) => g.gw_id === id);
                  if (gw) handleOpenEdit({ ...gw, type: "gateway", id: gw.gw_id });
                } else {
                  const nd = nodes.find((n) => (n.mac || n.id) === id);
                  if (nd) handleOpenEdit({ ...nd, type: "node", id: nd.mac || nd.id });
                }
              }}
              MenuProps={selectMenuProps}
            >
              <MenuItem disabled value="">
                — Gateways —
              </MenuItem>
              {gateways.map((g) => (
                <MenuItem key={`gw-${g.gw_id}`} value={`gateway:${g.gw_id}`}>
                  [Gateway] {g.name || g.gw_id} ({g.gw_id})
                </MenuItem>
              ))}
              <MenuItem disabled value="">
                — Mesh Nodes —
              </MenuItem>
              {nodes.map((n) => (
                <MenuItem key={`node-${n.mac || n.id}`} value={`node:${n.mac || n.id}`}>
                  [{n.meshLevel === 255 ? "Wi-Fi Node" : `Node L${n.meshLevel ?? 1}`}] {n.nodeName || n.name || n.mac || n.id}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          <Grid container spacing={1.5} mb={1.5}>
            <Grid item xs={12} sm={6}>
              <TextField
                fullWidth
                size="small"
                label="Latitude"
                placeholder="11.940419"
                value={inputLat}
                onChange={(e) => setInputLat(e.target.value)}
                sx={filterInputSx}
              />
            </Grid>
            <Grid item xs={12} sm={6}>
              <TextField
                fullWidth
                size="small"
                label="Longitude"
                placeholder="108.458313"
                value={inputLon}
                onChange={(e) => setInputLon(e.target.value)}
                sx={filterInputSx}
              />
            </Grid>
          </Grid>

          <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", mb: 2 }}>
            <Button
              size="small"
              onClick={() => {
                setDialogOpen(false);
                setIsPickingFromMap(true);
              }}
              startIcon={<IoNavigateOutline size={14} />}
              sx={secondaryBtnSx}
            >
              Pick on Map
            </Button>
            <Button
              size="small"
              onClick={handleGetDeviceGps}
              startIcon={<IoLocateOutline size={14} />}
              sx={secondaryBtnSx}
            >
              Use Browser GPS
            </Button>
            <Button size="small" onClick={() => handleApplyPreset(11.9404, 108.4583, "Da Lat - Zone A1")} sx={{ color: TOKENS.textSecondary, textTransform: "none", fontSize: "0.75rem" }}>
              Da Lat
            </Button>
            <Button size="small" onClick={() => handleApplyPreset(21.0285, 105.8544, "Hanoi - Zone B2")} sx={{ color: TOKENS.textSecondary, textTransform: "none", fontSize: "0.75rem" }}>
              Hanoi
            </Button>
            <Button size="small" onClick={() => handleApplyPreset(10.8231, 106.6297, "Ho Chi Minh City")} sx={{ color: TOKENS.textSecondary, textTransform: "none", fontSize: "0.75rem" }}>
              HCMC
            </Button>
          </Box>

          {geoError && (
            <Typography sx={{ fontSize: "0.75rem", color: TOKENS.error, mb: 1.5 }}>
              {geoError}
            </Typography>
          )}

          <TextField
            fullWidth
            size="small"
            label="Location Name"
            placeholder="e.g., Greenhouse A, Pillar 2"
            value={inputLocation}
            onChange={(e) => setInputLocation(e.target.value)}
            sx={{ ...filterInputSx, mb: 1.5 }}
          />
          <TextField
            fullWidth
            size="small"
            label="Device Display Name"
            value={inputName}
            onChange={(e) => setInputName(e.target.value)}
            sx={filterInputSx}
          />
        </DialogContent>

        <DialogActions sx={{ px: 3, py: 1.5 }}>
          <Button onClick={() => setDialogOpen(false)} disabled={isSaving} sx={secondaryBtnSx}>
            Cancel
          </Button>
          <Button onClick={handleSaveCoordinates} disabled={isSaving || !editingTarget} variant="contained" sx={primaryBtnSx}>
            {isSaving ? "Saving..." : "Save Coordinates"}
          </Button>
        </DialogActions>
      </Dialog>
    </DashboardLayout>
  );
}
