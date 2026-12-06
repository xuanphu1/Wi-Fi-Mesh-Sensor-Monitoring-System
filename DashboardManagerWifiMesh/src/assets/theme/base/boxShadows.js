/**
 * MSMS Dark Industrial Console — Elevation Shadows
 * Flat panels use 1px borders; only floating overlays (menus, dialogs, popovers) use shadows.
 */

export default {
  xs: "none",
  sm: "none",
  md: "0 4px 12px rgba(0, 0, 0, 0.35)",
  lg: "0 8px 24px rgba(0, 0, 0, 0.45)",
  xl: "0 16px 40px rgba(0, 0, 0, 0.55)",
  xxl: "none",
  inset: "none",
  navbarBoxShadow: "none",
  buttonBoxShadow: {
    main: "none",
    stateOf: "none",
    stateOfNotHover: "none",
  },
  inputBoxShadow: {
    focus: "0 0 0 2px rgba(56, 189, 248, 0.25)",
    error: "0 0 0 2px rgba(239, 68, 68, 0.25)",
    success: "0 0 0 2px rgba(34, 197, 94, 0.25)",
  },
  sliderBoxShadow: {
    thumb: "none",
  },
  tabsBoxShadow: {
    indicator: "none",
  },
};
