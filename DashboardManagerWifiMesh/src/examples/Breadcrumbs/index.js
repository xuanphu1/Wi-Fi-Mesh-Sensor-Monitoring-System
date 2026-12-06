import { Link } from "react-router-dom";
import PropTypes from "prop-types";
import { Breadcrumbs as MuiBreadcrumbs } from "@mui/material";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import { IoHomeOutline } from "react-icons/io5";
import { useLanguage } from "context/language";

function formatSegment(seg, prevSeg, t) {
  if (!seg) return t("route.dashboard");
  if (prevSeg === "ota" && seg === "gateway") return t("route.ota-gateway");
  if (prevSeg === "ota" && seg === "nodes") return t("route.ota-nodes");
  if (prevSeg === "nodes" && seg !== "nodes") return `Node ${decodeURIComponent(seg)}`;
  const key = `route.${seg}`;
  const translated = t(key);
  if (translated !== key) return translated;
  return seg
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function Breadcrumbs({ title, route }) {
  const { t } = useLanguage();
  const segments = Array.isArray(route) ? route.filter(Boolean) : [route].filter(Boolean);
  const parentSegments = segments.slice(0, -1);
  const lastSeg = segments[segments.length - 1] || title || "dashboard";
  const prevSeg = segments.length > 1 ? segments[segments.length - 2] : "";
  const pageTitle = formatSegment(lastSeg, prevSeg, t);

  return (
    <Box sx={{ minWidth: 0 }}>
      <MuiBreadcrumbs
        aria-label="Breadcrumb"
        sx={{
          "& .MuiBreadcrumbs-separator": {
            color: "#475569",
            mx: 0.75,
            fontSize: "0.75rem",
          },
          "& .MuiBreadcrumbs-ol": {
            flexWrap: "nowrap",
          },
        }}
      >
        <Link
          to="/dashboard"
          aria-label="Home"
          style={{ display: "inline-flex", alignItems: "center", color: "#7B8CA6" }}
        >
          <IoHomeOutline size={13} />
        </Link>
        {parentSegments.map((el, idx) => {
          const targetPath = `/${segments.slice(0, idx + 1).join("/")}`;
          const isClickable = el !== "ota" && el !== "settings";
          const label = formatSegment(el, idx > 0 ? segments[idx - 1] : "", t);
          return isClickable ? (
            <Link key={el} to={targetPath} style={{ textDecoration: "none" }}>
              <Typography
                component="span"
                sx={{
                  fontSize: "0.75rem",
                  color: "#7B8CA6",
                  "&:hover": { color: "#F1F5F9" },
                }}
              >
                {label}
              </Typography>
            </Link>
          ) : (
            <Typography key={el} component="span" sx={{ fontSize: "0.75rem", color: "#7B8CA6" }}>
              {label}
            </Typography>
          );
        })}
        <Typography component="span" sx={{ fontSize: "0.75rem", color: "#94A3B8" }} noWrap>
          {pageTitle}
        </Typography>
      </MuiBreadcrumbs>

      <Typography
        component="h1"
        noWrap
        sx={{
          fontSize: "1.1875rem",
          fontWeight: 600,
          color: "#F1F5F9",
          letterSpacing: "-0.015em",
          lineHeight: 1.3,
          mt: 0.25,
        }}
      >
        {pageTitle}
      </Typography>
    </Box>
  );
}

Breadcrumbs.defaultProps = {
  title: "dashboard",
  route: ["dashboard"],
};

Breadcrumbs.propTypes = {
  title: PropTypes.string,
  route: PropTypes.oneOfType([PropTypes.string, PropTypes.array]),
};

export default Breadcrumbs;
