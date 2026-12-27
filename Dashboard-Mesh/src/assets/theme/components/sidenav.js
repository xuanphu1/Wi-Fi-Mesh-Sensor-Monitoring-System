import pxToRem from "assets/theme/functions/pxToRem";

export default {
  styleOverrides: {
    root: {
      width: pxToRem(240),
      whiteSpace: "nowrap",
      border: "none",
    },

    paper: {
      width: pxToRem(240),
      backgroundColor: "#0F141F",
      backgroundImage: "none",
      backdropFilter: "none",
      height: "100vh",
      margin: 0,
      borderRadius: 0,
      borderRight: "1px solid #1E293B",
      boxShadow: "none",
    },

    paperAnchorDockedLeft: {
      borderRight: "1px solid #1E293B",
    },
  },
};
