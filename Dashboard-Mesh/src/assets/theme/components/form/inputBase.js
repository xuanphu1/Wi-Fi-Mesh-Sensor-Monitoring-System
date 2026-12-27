export default {
  styleOverrides: {
    root: {
      width: "100%",
      height: "auto",
      fontSize: "0.875rem",
      fontWeight: 400,
      lineHeight: 1.4,
      color: "#F1F5F9",
      backgroundColor: "#0D121C",
      backdropFilter: "none",
      border: "1px solid #263348",
      borderRadius: "8px",
      boxShadow: "none",
      transition: "border-color 150ms ease",
      "&:hover": {
        borderColor: "#2D3B54",
      },
      "&.Mui-focused": {
        borderColor: "#38BDF8",
      },
    },

    input: {
      width: "100%",
      color: "#F1F5F9",
      "&::placeholder": {
        color: "#64748B",
        opacity: 1,
      },
    },
  },
};
