import Drawer from "@mui/material/Drawer";
import { styled } from "@mui/material/styles";

export default styled(Drawer)(() => ({
  "& .MuiDrawer-paper": {
    width: 240,
    backgroundColor: "#0F141F",
    backgroundImage: "none",
    backdropFilter: "none",
    borderRight: "1px solid #1E293B",
    borderRadius: 0,
    margin: 0,
    height: "100vh",
    boxShadow: "none",
    overflowX: "hidden",
    display: "flex",
    flexDirection: "column",
  },
}));
