export default {
  styleOverrides: {
    root: {
      position: "relative",
      backgroundColor: "transparent",
      borderRadius: 0,
      minHeight: "40px",
      padding: 0,
    },

    flexContainer: {
      height: "100%",
      position: "relative",
      zIndex: 2,
    },

    fixed: {
      overflow: "unset !important",
      overflowX: "unset !important",
    },

    vertical: {
      "& .MuiTabs-indicator": {
        width: "2px",
      },
    },

    indicator: {
      height: "2px",
      borderRadius: "2px",
      backgroundColor: "#38BDF8",
      transition: "all 200ms ease",
    },
  },
};
