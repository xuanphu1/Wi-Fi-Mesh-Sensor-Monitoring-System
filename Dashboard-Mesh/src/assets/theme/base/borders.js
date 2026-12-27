import colors from "assets/theme/base/colors";
import pxToRem from "assets/theme/functions/pxToRem";

const { borderCol } = colors;

export default {
  borderColor: {
    grey: borderCol.main,
    white: "#222D40",
  },

  borderWidth: {
    0: 0,
    1: pxToRem(1),
    2: pxToRem(2),
    3: pxToRem(3),
    4: pxToRem(4),
    5: pxToRem(5),
  },

  borderRadius: {
    xs: pxToRem(4),
    sm: pxToRem(6),
    md: pxToRem(8),
    button: pxToRem(8),
    lg: pxToRem(10),
    xl: pxToRem(10),
    xxl: pxToRem(12),
    form: pxToRem(8),
    section: pxToRem(10),
  },
};
