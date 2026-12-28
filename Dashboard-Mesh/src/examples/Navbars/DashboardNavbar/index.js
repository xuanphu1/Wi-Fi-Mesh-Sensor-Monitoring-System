import { useState } from "react";
import { useLocation, useHistory } from "react-router-dom";
import PropTypes from "prop-types";
import AppBar from "@mui/material/AppBar";
import Toolbar from "@mui/material/Toolbar";
import IconButton from "@mui/material/IconButton";
import Badge from "@mui/material/Badge";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Snackbar from "@mui/material/Snackbar";
import FormControl from "@mui/material/FormControl";
import Select from "@mui/material/Select";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import Divider from "@mui/material/Divider";
import Button from "@mui/material/Button";
import {
  IoMenuOutline,
  IoNotificationsOutline,
  IoGlobeOutline,
  IoWarningOutline,
  IoChevronForwardOutline,
} from "react-icons/io5";

import Breadcrumbs from "examples/Breadcrumbs";
import { useVisionUIController, setMiniSidenav } from "context";
import { useLanguage } from "context/language";
import { useMeshRealtime } from "context/meshRealtime";
import { TOKENS, selectMenuProps } from "assets/theme/surfaceStyles";

function DashboardNavbar({ isMini }) {
  const [controller, dispatch] = useVisionUIController();
  const { miniSidenav } = controller;
  const { t } = useLanguage();
  const [anchorEl, setAnchorEl] = useState(null);
  const location = useLocation();
  const history = useHistory();
  const route = location.pathname.split("/").filter(Boolean);

  const {
    gateways = [],
    selectedGatewayId = "all",
    setSelectedGatewayId,
    alerts = [],
    unreadAlertCount = 0,
    markAllAlertsRead,
    latestSdCapNotification,
    dismissSdCapNotification,
  } = useMeshRealtime() || {};
  const { tr } = useLanguage();

  const activeAlerts = Array.isArray(alerts) ? alerts.slice(0, 6) : [];
  const alertCount = Array.isArray(alerts) ? alerts.length : 0;

  const handleToggleSidenav = () => setMiniSidenav(dispatch, !miniSidenav);
  const handleOpenAlerts = (e) => {
    setAnchorEl(e.currentTarget);
    if (typeof markAllAlertsRead === "function") {
      markAllAlertsRead();
    }
  };
  const handleCloseAlerts = () => setAnchorEl(null);

  return (
    <AppBar
      position="sticky"
      elevation={0}
      sx={{
        top: 0,
        zIndex: (t) => t.zIndex.appBar,
        backgroundColor: TOKENS.bgShell,
        backgroundImage: "none",
        backdropFilter: "none",
        borderBottom: `1px solid ${TOKENS.borderSubtle}`,
        borderRadius: 0,
        boxShadow: "none",
        mb: 2.5,
        mx: { xs: -2, md: -3 },
        mt: -2.5,
        width: "auto",
      }}
    >
      <Toolbar
        sx={{
          minHeight: "60px !important",
          px: { xs: 2, md: 3 },
          py: 1,
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1.5,
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, minWidth: 0 }}>
          <IconButton
            onClick={handleToggleSidenav}
            aria-label={t("navbar.openMenu")}
            size="small"
            sx={{
              display: { xs: "inline-flex", xl: "none" },
              color: TOKENS.textPrimary,
              border: `1px solid ${TOKENS.borderDefault}`,
              borderRadius: "8px",
              width: 36,
              height: 36,
              "&:hover": { backgroundColor: TOKENS.bgElevated },
            }}
          >
            <IoMenuOutline size={20} />
          </IconButton>

          <Breadcrumbs title={route[route.length - 1] || "dashboard"} route={route} />
        </Box>

        {!isMini && (
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.25, flexWrap: "wrap" }}>
            {/* Global Multi-Gateway Selector */}
            {setSelectedGatewayId && (
              <FormControl size="small" sx={{ minWidth: { xs: 170, sm: 230, md: 260 } }}>
                <Select
                  value={selectedGatewayId}
                  onChange={(e) => setSelectedGatewayId(e.target.value)}
                  displayEmpty
                  inputProps={{ "aria-label": t("navbar.filterByGateway") }}
                  sx={{
                    height: "36px",
                    color: TOKENS.textPrimary,
                    backgroundColor: TOKENS.bgWell,
                    border: `1px solid ${TOKENS.borderInput}`,
                    borderRadius: "8px",
                    fontSize: "0.8125rem",
                    fontWeight: 500,
                    "& .MuiSelect-select": {
                      py: "6px",
                      pl: "10px",
                      pr: "28px",
                      display: "flex",
                      alignItems: "center",
                    },
                    "& .MuiSelect-icon": { color: TOKENS.textSecondary, display: "block" },
                    "& fieldset": { border: "none" },
                    "&:hover": { borderColor: TOKENS.borderStrong },
                  }}
                  MenuProps={selectMenuProps}
                >
                  <MenuItem value="all">
                    <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                      <IoGlobeOutline size={14} color={TOKENS.accent} />
                      <span>{t("navbar.allGateways")}</span>
                    </Box>
                  </MenuItem>
                  {gateways.map((gw) => (
                    <MenuItem key={gw.gw_id} value={gw.gw_id}>
                      <Box
                        sx={{
                          display: "flex",
                          alignItems: "center",
                          gap: 1,
                          width: "100%",
                          minWidth: 0,
                        }}
                      >
                        <Box
                          sx={{
                            width: 7,
                            height: 7,
                            borderRadius: "50%",
                            backgroundColor:
                              gw.status === "online" ? TOKENS.success : TOKENS.error,
                            flexShrink: 0,
                          }}
                        />
                        <Typography
                          component="span"
                          noWrap
                          sx={{ fontSize: "0.8125rem", fontWeight: 500, color: TOKENS.textPrimary }}
                        >
                          {gw.name || gw.gw_id}
                        </Typography>
                        <Typography
                          component="span"
                          sx={{
                            ml: "auto",
                            fontSize: "0.75rem",
                            color: TOKENS.textMuted,
                            fontFamily: TOKENS.fontMono,
                            fontVariantNumeric: "tabular-nums",
                            pl: 1,
                          }}
                        >
                          {gw.node_count || 0} {t("navbar.nodesUnit")}
                        </Typography>
                      </Box>
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            )}

            {/* Live Alerts Popover Button */}
            <IconButton
              size="small"
              aria-label={`Active alerts (${unreadAlertCount} unread)`}
              aria-controls="live-alerts-menu"
              aria-haspopup="true"
              onClick={handleOpenAlerts}
              sx={{
                color: unreadAlertCount > 0 ? TOKENS.textPrimary : TOKENS.textSecondary,
                backgroundColor: TOKENS.bgWell,
                border: `1px solid ${TOKENS.borderSubtle}`,
                borderRadius: "8px",
                width: 36,
                height: 36,
                "&:hover": {
                  backgroundColor: TOKENS.bgElevated,
                  borderColor: TOKENS.borderStrong,
                },
              }}
            >
              <Badge
                badgeContent={unreadAlertCount > 99 ? "99+" : unreadAlertCount}
                color="error"
                invisible={unreadAlertCount === 0}
                sx={{
                  "& .MuiBadge-badge": {
                    fontSize: "0.625rem",
                    height: 16,
                    minWidth: 16,
                    backgroundColor: TOKENS.error,
                    color: "#FFFFFF",
                  },
                }}
              >
                <IoNotificationsOutline size={18} />
              </Badge>
            </IconButton>

            <Menu
              id="live-alerts-menu"
              anchorEl={anchorEl}
              open={Boolean(anchorEl)}
              onClose={handleCloseAlerts}
              anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
              transformOrigin={{ vertical: "top", horizontal: "right" }}
              PaperProps={{
                sx: {
                  width: 340,
                  maxWidth: "calc(100vw - 24px)",
                  mt: 1,
                  backgroundColor: TOKENS.bgElevated,
                  border: `1px solid ${TOKENS.borderStrong}`,
                  borderRadius: "10px",
                  boxShadow: "0 12px 32px rgba(0, 0, 0, 0.5)",
                  p: 0,
                },
              }}
            >
              <Box
                sx={{
                  px: 2,
                  py: 1.25,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <Typography sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textPrimary }}>
                  {t("navbar.activeAlerts")}
                </Typography>
                <Typography
                  sx={{
                    fontSize: "0.75rem",
                    color: TOKENS.textMuted,
                    fontFamily: TOKENS.fontMono,
                  }}
                >
                  {t("navbar.totalAlerts", { count: alertCount })}
                </Typography>
              </Box>
              <Divider sx={{ my: 0, borderColor: TOKENS.borderSubtle }} />

              {activeAlerts.length === 0 ? (
                <Box sx={{ px: 2, py: 3, textAlign: "center" }}>
                  <Typography sx={{ fontSize: "0.8125rem", color: TOKENS.textSecondary }}>
                    {t("navbar.noAlerts")}
                  </Typography>
                </Box>
              ) : (
                activeAlerts.map((al, idx) => (
                  <MenuItem
                    key={al.id || `${al.mac || al.nodeId || "al"}-${idx}`}
                    onClick={() => {
                      handleCloseAlerts();
                      if (al.scope === "gateway") {
                        history.push("/gateway");
                        return;
                      }
                      const targetId = al.nodeId || al.node_id || al.mac;
                      if (targetId) {
                        history.push(`/nodes/${encodeURIComponent(targetId)}`);
                      } else {
                        history.push("/alerts");
                      }
                    }}
                    sx={{
                      py: 1.25,
                      px: 2,
                      display: "flex",
                      alignItems: "flex-start",
                      gap: 1.25,
                      borderBottom: `1px solid ${TOKENS.borderSubtle}`,
                      whiteSpace: "normal",
                    }}
                  >
                    <Box sx={{ pt: 0.25, color: al.severity === "error" || al.severity === "critical" ? TOKENS.error : TOKENS.warning }}>
                      <IoWarningOutline size={15} />
                    </Box>
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Typography
                        noWrap
                        sx={{ fontSize: "0.8125rem", fontWeight: 600, color: TOKENS.textPrimary }}
                      >
                        {al.nodeName || al.node_name || al.mac || al.source || "Mesh Node"}
                      </Typography>
                      <Typography
                        sx={{
                          fontSize: "0.75rem",
                          color: TOKENS.textSecondary,
                          lineHeight: 1.35,
                        }}
                      >
                        {al.message || al.detail || al.type || "Alert triggered"}
                      </Typography>
                    </Box>
                    <IoChevronForwardOutline size={14} color={TOKENS.textMuted} />
                  </MenuItem>
                ))
              )}

              <Box sx={{ p: 1 }}>
                <Button
                  fullWidth
                  size="small"
                  onClick={() => {
                    handleCloseAlerts();
                    history.push("/alerts");
                  }}
                  sx={{
                    color: TOKENS.accent,
                    fontSize: "0.75rem",
                    fontWeight: 600,
                    textTransform: "none",
                    "&:hover": { backgroundColor: TOKENS.accentTint },
                  }}
                >
                  {t("navbar.viewAllAlerts")}
                </Button>
              </Box>
            </Menu>
          </Box>
        )}
      </Toolbar>
      <Snackbar
        open={Boolean(latestSdCapNotification)}
        autoHideDuration={15000}
        onClose={dismissSdCapNotification}
        anchorOrigin={{ vertical: "top", horizontal: "right" }}
        sx={{ mt: 7 }}
      >
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            gap: 1.5,
            px: 2,
            py: 1.25,
            borderRadius: "10px",
            backgroundColor: TOKENS.bgElevated,
            border: `1px solid ${TOKENS.errorBorder}`,
            boxShadow: "0 10px 28px rgba(0, 0, 0, 0.45)",
            maxWidth: 460,
          }}
        >
          <IoWarningOutline size={20} color={TOKENS.error} style={{ flexShrink: 0 }} />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography sx={{ fontSize: "0.8125rem", fontWeight: 700, color: TOKENS.error }}>
              {latestSdCapNotification?.scope === "gateway"
                ? tr(
                    `Gateway SD Memory ≥ 80% (${latestSdCapNotification?.used_pct ?? 80}%)`,
                    `Bộ nhớ SD Gateway đạt ${latestSdCapNotification?.used_pct ?? 80}% (≥80%)`
                  )
                : tr(
                    `Node ${latestSdCapNotification?.mac || ""} SD Memory ≥ 80% (${latestSdCapNotification?.used_pct ?? 80}%)`,
                    `Bộ nhớ SD Node ${latestSdCapNotification?.mac || ""} đạt ${latestSdCapNotification?.used_pct ?? 80}% (≥80%)`
                  )}
            </Typography>
            <Typography sx={{ fontSize: "0.75rem", color: TOKENS.textSecondary, mt: 0.25 }}>
              {tr(
                "Ring-buffer overwriting oldest files. Reminder repeats every 6 hours until freed.",
                "Đang xoay vòng ghi đè dữ liệu cũ. Thông báo nhắc lại mỗi 6 tiếng cho đến khi tải/reset thẻ."
              )}
            </Typography>
          </Box>
          <Button
            size="small"
            onClick={() => {
              const notif = latestSdCapNotification;
              dismissSdCapNotification();
              if (notif?.scope === "gateway") {
                history.push("/gateway");
              } else if (notif?.mac) {
                history.push(`/nodes/${encodeURIComponent(notif.mac)}`);
              } else {
                history.push("/alerts");
              }
            }}
            sx={{ color: TOKENS.error, fontWeight: 700, fontSize: "0.75rem", minWidth: "auto", px: 1 }}
          >
            {tr("Open", "Xem")}
          </Button>
        </Box>
      </Snackbar>
    </AppBar>
  );
}

DashboardNavbar.defaultProps = {
  isMini: false,
};

DashboardNavbar.propTypes = {
  isMini: PropTypes.bool,
};

export default DashboardNavbar;
