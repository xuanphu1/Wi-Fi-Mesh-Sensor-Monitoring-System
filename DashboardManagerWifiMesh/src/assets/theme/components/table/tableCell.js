import pxToRem from "assets/theme/functions/pxToRem";

export default {
  styleOverrides: {
    root: {
      backgroundColor: "transparent",
      color: "#F1F5F9",
      padding: `${pxToRem(10)} ${pxToRem(14)}`,
      borderBottom: "1px solid #1E293B",
      fontSize: "0.8125rem",
    },
    head: {
      color: "#7B8CA6",
      fontSize: "0.6875rem",
      fontWeight: 600,
      textTransform: "uppercase",
      letterSpacing: "0.06em",
      borderBottom: "1px solid #222D40",
      backgroundColor: "#0F141F",
    },
  },
};
