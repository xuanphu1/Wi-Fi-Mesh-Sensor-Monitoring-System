export default {
  styleOverrides: {
    root: {
      backgroundColor: "#0D121C",
      border: "1px solid #263348",
      borderRadius: "8px",
      color: "#F1F5F9",
      "& fieldset": {
        border: "none",
      },
      "&:hover": {
        borderColor: "#2D3B54",
      },
      "&.Mui-focused": {
        borderColor: "#38BDF8",
      },
    },

    input: {
      color: "#F1F5F9",
      "&::placeholder": {
        color: "#64748B",
        opacity: 1,
      },
    },
  },
};
