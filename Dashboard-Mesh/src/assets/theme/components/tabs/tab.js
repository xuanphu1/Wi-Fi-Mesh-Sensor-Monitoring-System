export default {
  styleOverrides: {
    root: {
      display: "flex",
      alignItems: "center",
      flexDirection: "row",
      textAlign: "center",
      maxWidth: "unset",
      minWidth: "auto",
      minHeight: "40px",
      fontSize: "0.875rem",
      fontWeight: 500,
      textTransform: "none",
      lineHeight: 1.4,
      padding: "8px 16px",
      borderRadius: 0,
      color: "#94A3B8",
      opacity: 1,
      "&.Mui-selected": {
        color: "#F1F5F9",
        fontWeight: 600,
      },
      "&:hover": {
        color: "#E2E8F0",
      },
      "& .material-icons, .material-icons-round": {
        marginBottom: 0,
        marginRight: "6px",
      },
      "& svg": {
        marginBottom: 0,
        marginRight: "6px",
      },
    },

    labelIcon: {
      paddingTop: "4px",
    },
  },
};
