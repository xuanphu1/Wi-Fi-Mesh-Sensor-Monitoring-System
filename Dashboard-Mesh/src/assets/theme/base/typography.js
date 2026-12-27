import "./typography.css";
import pxToRem from "assets/theme/functions/pxToRem";

const baseProperties = {
  fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  fontWeightLight: 300,
  fontWeightRegular: 400,
  fontWeightMedium: 500,
  fontWeightBold: 600,
  fontSizeXXS: pxToRem(11),
  fontSizeXS: pxToRem(12),
  fontSizeSM: pxToRem(13),
  fontSizeMD: pxToRem(14),
  fontSizeRegular: pxToRem(14),
  fontSizeLG: pxToRem(16),
  fontSizeXL: pxToRem(20),
};

const baseHeadingProperties = {
  fontFamily: baseProperties.fontFamily,
  color: "#F1F5F9",
  fontWeight: 600,
  letterSpacing: "-0.015em",
};

const baseDisplayProperties = {
  fontFamily: baseProperties.fontFamily,
  color: "#F1F5F9",
  fontWeight: 600,
  lineHeight: 1.2,
};

const typography = {
  fontFamily: baseProperties.fontFamily,
  fontWeightLight: baseProperties.fontWeightLight,
  fontWeightRegular: baseProperties.fontWeightRegular,
  fontWeightMedium: baseProperties.fontWeightMedium,
  fontWeightBold: baseProperties.fontWeightBold,

  h1: {
    fontSize: pxToRem(24),
    lineHeight: 1.25,
    ...baseHeadingProperties,
  },

  h2: {
    fontSize: pxToRem(20),
    lineHeight: 1.3,
    ...baseHeadingProperties,
  },

  h3: {
    fontSize: pxToRem(18),
    lineHeight: 1.35,
    ...baseHeadingProperties,
  },

  h4: {
    fontSize: pxToRem(16),
    lineHeight: 1.35,
    ...baseHeadingProperties,
  },

  h5: {
    fontSize: pxToRem(15),
    lineHeight: 1.4,
    ...baseHeadingProperties,
  },

  h6: {
    fontSize: pxToRem(14),
    lineHeight: 1.4,
    ...baseHeadingProperties,
  },

  lg: {
    fontSize: pxToRem(16),
    lineHeight: 1.5,
    ...baseHeadingProperties,
  },

  xxs: {
    fontSize: pxToRem(11),
    lineHeight: 1.4,
    ...baseHeadingProperties,
  },

  subtitle1: {
    fontFamily: baseProperties.fontFamily,
    fontSize: baseProperties.fontSizeLG,
    fontWeight: baseProperties.fontWeightMedium,
    lineHeight: 1.5,
  },

  subtitle2: {
    fontFamily: baseProperties.fontFamily,
    fontSize: baseProperties.fontSizeMD,
    fontWeight: baseProperties.fontWeightMedium,
    lineHeight: 1.5,
  },

  body1: {
    fontFamily: baseProperties.fontFamily,
    fontSize: baseProperties.fontSizeMD,
    fontWeight: baseProperties.fontWeightRegular,
    lineHeight: 1.5,
  },

  body2: {
    fontFamily: baseProperties.fontFamily,
    fontSize: baseProperties.fontSizeSM,
    fontWeight: baseProperties.fontWeightRegular,
    lineHeight: 1.5,
  },

  button: {
    fontFamily: baseProperties.fontFamily,
    fontSize: baseProperties.fontSizeSM,
    fontWeight: 600,
    lineHeight: 1.4,
    textTransform: "none",
  },

  caption: {
    fontFamily: baseProperties.fontFamily,
    fontSize: baseProperties.fontSizeXS,
    fontWeight: baseProperties.fontWeightRegular,
    lineHeight: 1.4,
  },

  overline: {
    fontFamily: baseProperties.fontFamily,
    fontSize: baseProperties.fontSizeXXS,
    fontWeight: 600,
    letterSpacing: "0.06em",
    textTransform: "uppercase",
  },

  d1: { fontSize: pxToRem(40), ...baseDisplayProperties },
  d2: { fontSize: pxToRem(36), ...baseDisplayProperties },
  d3: { fontSize: pxToRem(32), ...baseDisplayProperties },
  d4: { fontSize: pxToRem(28), ...baseDisplayProperties },
  d5: { fontSize: pxToRem(24), ...baseDisplayProperties },
  d6: { fontSize: pxToRem(20), ...baseDisplayProperties },

  size: {
    xxs: baseProperties.fontSizeXXS,
    xs: baseProperties.fontSizeXS,
    sm: baseProperties.fontSizeSM,
    md: baseProperties.fontSizeMD,
    regular: baseProperties.fontSizeRegular,
    lg: baseProperties.fontSizeLG,
    xl: baseProperties.fontSizeXL,
  },

  lineHeight: {
    sm: 1.25,
    regular: 1.5,
    lg: 1.75,
  },
};

export default typography;
