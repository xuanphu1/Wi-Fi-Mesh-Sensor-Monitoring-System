import pxToRem from "assets/theme/functions/pxToRem";

export default {
  defaultProps: {
    disableAutoFocusItem: true,
  },

  styleOverrides: {
    paper: {
      minWidth: pxToRem(180),
      backgroundColor: "#1A2334",
      backgroundImage: "none",
      boxShadow: "0 8px 24px rgba(0, 0, 0, 0.45)",
      padding: pxToRem(4),
      fontSize: "0.875rem",
      color: "#F1F5F9",
      textAlign: "left",
      border: "1px solid #2D3B54",
      borderRadius: "8px",
    },
    list: {
      background: "transparent",
      padding: 0,
    },
  },
};
