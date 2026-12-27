import pxToRem from "assets/theme/functions/pxToRem";

export default {
  display: "inline-flex",
  justifyContent: "center",
  alignItems: "center",
  fontSize: "0.8125rem",
  fontWeight: 600,
  borderRadius: "8px",
  padding: `${pxToRem(8)} ${pxToRem(16)}`,
  lineHeight: 1.4,
  textAlign: "center",
  textTransform: "none",
  userSelect: "none",
  boxShadow: "none",
  transition: "background-color 150ms ease, border-color 150ms ease, color 150ms ease",

  "&:hover": {
    boxShadow: "none",
  },

  "&:disabled": {
    pointerEvents: "none",
    opacity: 0.55,
  },

  "& .material-icons": {
    fontSize: pxToRem(16),
  },
};
