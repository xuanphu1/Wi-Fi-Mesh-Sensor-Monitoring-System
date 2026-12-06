import colors from "assets/theme/base/colors";
import pxToRem from "assets/theme/functions/pxToRem";

const { info, secondary } = colors;

export default {
  base: {
    backgroundColor: "#1A2334",
    minHeight: pxToRem(36),
    color: "#F1F5F9",
    boxShadow: "none",
    padding: `${pxToRem(8)} ${pxToRem(16)}`,

    "&:hover": {
      backgroundColor: "#243047",
      boxShadow: "none",
    },

    "&:focus": {
      boxShadow: "none",
    },

    "&:active, &:active:focus, &:active:hover": {
      opacity: 0.9,
      boxShadow: "none",
    },

    "&:disabled": {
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
    backgroundColor: info.main,
    color: "#082032",

    "&:hover": {
      backgroundColor: info.focus,
    },

    "&:focus:not(:hover)": {
      backgroundColor: info.focus,
      boxShadow: "none",
    },
  },

  secondary: {
    backgroundColor: secondary.main,
    color: "#F1F5F9",

    "&:hover": {
      backgroundColor: secondary.focus,
    },

    "&:focus:not(:hover)": {
      backgroundColor: secondary.focus,
      boxShadow: "none",
    },
  },
};
