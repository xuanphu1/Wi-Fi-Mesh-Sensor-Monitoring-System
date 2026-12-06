import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import PropTypes from "prop-types";
import Box from "@mui/material/Box";

import { useVisionUIController, setLayout } from "context";

function DashboardLayout({ children }) {
  const [, dispatch] = useVisionUIController();
  const { pathname } = useLocation();

  useEffect(() => {
    setLayout(dispatch, "dashboard");
  }, [pathname, dispatch]);

  return (
    <Box
      component="main"
      sx={({ breakpoints }) => ({
        minHeight: "100vh",
        backgroundColor: "#0B0F17",
        px: { xs: 2, md: 3 },
        py: 2.5,
        position: "relative",
        [breakpoints.up("xl")]: {
          marginLeft: "240px",
        },
      })}
    >
      {children}
    </Box>
  );
}

DashboardLayout.propTypes = {
  children: PropTypes.node.isRequired,
};

export default DashboardLayout;
