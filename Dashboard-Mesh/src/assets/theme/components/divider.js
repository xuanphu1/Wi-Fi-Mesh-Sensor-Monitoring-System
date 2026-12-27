import pxToRem from "assets/theme/functions/pxToRem";

export default {
  styleOverrides: {
    root: {
      backgroundColor: "#1E293B",
      backgroundImage: "none",
      height: pxToRem(1),
      margin: `${pxToRem(12)} 0`,
      borderBottom: "none",
      opacity: 1,
    },

    vertical: {
      backgroundColor: "#1E293B",
      backgroundImage: "none",
      width: pxToRem(1),
      height: "100%",
      margin: `0 ${pxToRem(12)}`,
      borderRight: "none",
    },

    light: {
      backgroundColor: "#1E293B",
      backgroundImage: "none",
      opacity: 1,
    },
  },
};
