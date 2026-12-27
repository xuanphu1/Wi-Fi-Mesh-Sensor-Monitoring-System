import pxToRem from "assets/theme/functions/pxToRem";

export default {
  styleOverrides: {
    select: {
      display: "flex",
      alignItems: "center",
      padding: `${pxToRem(8)} ${pxToRem(32)} ${pxToRem(8)} ${pxToRem(12)}`,
      color: "#F1F5F9",
    },

    icon: {
      color: "#94A3B8",
      right: "8px",
    },
  },
};
