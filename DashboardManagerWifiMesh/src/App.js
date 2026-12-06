import { Suspense, useEffect } from "react";
import { Route, Switch, Redirect, useLocation } from "react-router-dom";
import { ThemeProvider } from "@mui/material/styles";
import CssBaseline from "@mui/material/CssBaseline";
import Box from "@mui/material/Box";
import LinearProgress from "@mui/material/LinearProgress";

import Sidenav from "examples/Sidenav";
import theme from "assets/theme";
import routes from "routes";
import { useVisionUIController } from "context";

function PageLoader() {
  return (
    <Box sx={{ width: "100%", minHeight: "100vh", backgroundColor: "#0B0F17" }}>
      <LinearProgress
        sx={{
          height: 2,
          backgroundColor: "#131A27",
          "& .MuiLinearProgress-bar": { backgroundColor: "#38BDF8" },
        }}
      />
    </Box>
  );
}

export default function App() {
  const [controller] = useVisionUIController();
  const { layout, sidenavColor } = controller;
  const { pathname } = useLocation();

  useEffect(() => {
    document.documentElement.scrollTop = 0;
    if (document.scrollingElement) {
      document.scrollingElement.scrollTop = 0;
    }
  }, [pathname]);

  const getRoutes = (allRoutes) =>
    allRoutes.map((route) => {
      if (route.collapse) {
        return getRoutes(route.collapse);
      }
      if (route.route) {
        return <Route exact path={route.route} component={route.component} key={route.key} />;
      }
      return null;
    });

  const showSidenav = layout === "dashboard";

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      {showSidenav && (
        <Sidenav color={sidenavColor} brandName="MSEMS" routes={routes} />
      )}
      <Suspense fallback={<PageLoader />}>
        <Switch>
          {getRoutes(routes)}
          <Redirect from="*" to="/dashboard" />
        </Switch>
      </Suspense>
    </ThemeProvider>
  );
}
