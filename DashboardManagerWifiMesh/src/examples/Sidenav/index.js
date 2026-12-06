import { useEffect } from "react";
import { useLocation, NavLink } from "react-router-dom";
import PropTypes from "prop-types";
import List from "@mui/material/List";
import Divider from "@mui/material/Divider";
import Link from "@mui/material/Link";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import IconButton from "@mui/material/IconButton";
import useMediaQuery from "@mui/material/useMediaQuery";
import { useTheme } from "@mui/material/styles";
import { IoCloseOutline } from "react-icons/io5";

import SidenavCollapse from "examples/Sidenav/SidenavCollapse";
import SidenavRoot from "examples/Sidenav/SidenavRoot";
import { useVisionUIController, setMiniSidenav } from "context";
import { useLanguage } from "context/language";

function Sidenav({ brandName, routes, ...rest }) {
  const [controller, dispatch] = useVisionUIController();
  const { miniSidenav } = controller;
  const { t } = useLanguage();
  const location = useLocation();
  const { pathname } = location;
  const theme = useTheme();
  const isDesktop = useMediaQuery(theme.breakpoints.up("xl"));

  const closeMobileSidenav = () => setMiniSidenav(dispatch, true);

  // Close mobile drawer automatically on navigation or breakpoint change
  useEffect(() => {
    if (!isDesktop) {
      setMiniSidenav(dispatch, true);
    } else {
      setMiniSidenav(dispatch, false);
    }
  }, [isDesktop, pathname, dispatch]);

  const isRouteActive = (itemRoute) => {
    if (!itemRoute) return false;
    if (pathname === itemRoute) return true;
    if (itemRoute !== "/" && itemRoute !== "/dashboard" && pathname.startsWith(itemRoute)) {
      return true;
    }
    return false;
  };

  const renderRoutes = routes.map(({ type, name, icon, title, key, route, href }) => {
    if (type === "collapse") {
      const active = isRouteActive(route);
      const translatedName = t(`route.${key}`) !== `route.${key}` ? t(`route.${key}`) : name;
      if (href) {
        return (
          <Link
            href={href}
            key={key}
            target="_blank"
            rel="noreferrer"
            sx={{ textDecoration: "none", display: "block" }}
          >
            <SidenavCollapse name={translatedName} icon={icon} active={active} />
          </Link>
        );
      }
      return (
        <NavLink
          to={route}
          key={key}
          onClick={!isDesktop ? closeMobileSidenav : undefined}
          style={{ textDecoration: "none", display: "block" }}
        >
          <SidenavCollapse name={translatedName} icon={icon} active={active} />
        </NavLink>
      );
    }

    if (type === "title") {
      const sectionKey = `nav.section.${key}`;
      const translatedTitle = t(sectionKey) !== sectionKey ? t(sectionKey) : title;
      return (
        <Typography
          key={key}
          component="div"
          sx={{
            fontSize: "0.6875rem",
            fontWeight: 600,
            color: "#64748B",
            textTransform: "uppercase",
            letterSpacing: "0.07em",
            px: 2.5,
            pt: 2,
            pb: 0.75,
          }}
        >
          {translatedTitle}
        </Typography>
      );
    }

    if (type === "divider") {
      return <Divider key={key} sx={{ my: 1, borderColor: "#1E293B" }} />;
    }

    return null;
  });

  const drawerContent = (
    <Box
      component="nav"
      aria-label="Primary navigation"
      sx={{ display: "flex", flexDirection: "column", height: "100%" }}
    >
      {/* Brand Header */}
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          px: 2.25,
          height: "60px",
          borderBottom: "1px solid #1E293B",
          flexShrink: 0,
        }}
      >
        <Box
          component={NavLink}
          to="/dashboard"
          sx={{
            display: "flex",
            alignItems: "center",
            textDecoration: "none",
          }}
        >
          <Typography
            component="span"
            sx={{
              display: "block",
              fontSize: "1.0625rem",
              fontWeight: 700,
              color: "#F1F5F9",
              letterSpacing: "0.08em",
              lineHeight: 1.15,
            }}
          >
            {brandName}
          </Typography>
        </Box>

        {!isDesktop && (
          <IconButton
            onClick={closeMobileSidenav}
            aria-label="Close navigation menu"
            size="small"
            sx={{ color: "#94A3B8", "&:hover": { color: "#F1F5F9" } }}
          >
            <IoCloseOutline size={20} />
          </IconButton>
        )}
      </Box>

      {/* Navigation Links */}
      <List sx={{ flex: 1, overflowY: "auto", py: 1 }}>{renderRoutes}</List>

      {/* Minimal Version Footer */}
      <Box
        sx={{
          px: 2.25,
          py: 1.5,
          borderTop: "1px solid #1E293B",
          flexShrink: 0,
        }}
      >
        <Typography
          sx={{
            fontSize: "0.75rem",
            color: "#64748B",
            fontFamily: '"JetBrains Mono", ui-monospace, monospace',
          }}
        >
          ESP32 Mesh-Lite · v2.1
        </Typography>
      </Box>
    </Box>
  );

  return (
    <SidenavRoot
      {...rest}
      variant={isDesktop ? "permanent" : "temporary"}
      open={isDesktop ? true : !miniSidenav}
      onClose={closeMobileSidenav}
      ModalProps={{ keepMounted: true }}
    >
      {drawerContent}
    </SidenavRoot>
  );
}

Sidenav.defaultProps = {
  brandName: "MSEMS",
};

Sidenav.propTypes = {
  brandName: PropTypes.string,
  routes: PropTypes.arrayOf(PropTypes.object).isRequired,
};

export default Sidenav;
