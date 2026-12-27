import colors from "assets/theme/base/colors";
import pxToRem from "assets/theme/functions/pxToRem";

const { transparent, info } = colors;

export default {
  base: {
    minHeight: pxToRem(36),
    color: "#F1F5F9",
    borderColor: "#2D3B54",
    padding: `${pxToRem(8)} ${pxToRem(16)}`,

    "&:hover": {
      backgroundColor: "rgba(255, 255, 255, 0.04)",
      borderColor: "#3B4D6B",
    },

    "&:focus:not(:hover)": {
      boxShadow: "none",
    },

    "& .material-icon, .material-icons-round, svg": {
      fontSize: `${pxToRem(16)}`,
    },
  },

  small: {
    minHeight: pxToRem(32),
    padding: `${pxToRem(6)} ${pxToRem(12)}`,
    fontSize: "0.75rem",

    "& .material-icon, .material-icons-round, svg": {
      fontSize: `${pxToRem(14)}`,
    },
  },

  large: {
    minHeight: pxToRem(42),
    padding: `${pxToRem(10)} ${pxToRem(20)}`,
    fontSize: "0.875rem",

    "& .material-icon, .material-icons-round, svg": {
      fontSize: `${pxToRem(18)}`,
    },
  },

  primary: {
    backgroundColor: transparent.main,
    borderColor: info.main,
    color: info.main,

    "&:hover": {
      backgroundColor: "rgba(56, 189, 248, 0.10)",
    },
  },

  secondary: {
    backgroundColor: transparent.main,
    borderColor: "#2D3B54",
    color: "#CBD5E1",

    "&:hover": {
      backgroundColor: "rgba(255, 255, 255, 0.04)",
    },
  },
};
