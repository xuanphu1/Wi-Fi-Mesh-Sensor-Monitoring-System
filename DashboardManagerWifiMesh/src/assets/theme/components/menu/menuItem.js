import pxToRem from "assets/theme/functions/pxToRem";

export default {
  styleOverrides: {
    root: {
      minWidth: pxToRem(160),
      minHeight: "36px",
      padding: `${pxToRem(6)} ${pxToRem(12)}`,
      borderRadius: "6px",
      fontSize: "0.875rem",
      color: "#F1F5F9",
      transition: "background-color 150ms ease, color 150ms ease",

      "&:hover, &:focus": {
        backgroundColor: "rgba(255, 255, 255, 0.06)",
        color: "#F1F5F9",
      },

      "&.Mui-selected, &.Mui-selected:hover, &.Mui-selected:focus": {
        backgroundColor: "rgba(56, 189, 248, 0.14)",
        color: "#38BDF8",
      },
    },
  },
};
