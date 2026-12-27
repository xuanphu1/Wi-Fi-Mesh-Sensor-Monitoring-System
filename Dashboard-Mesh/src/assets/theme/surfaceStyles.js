/**
 * MSMS Dark Industrial Console Design Tokens & Shared Surface Styles
 * Source of truth: DESIGN.md
 */

export const TOKENS = {
  bgCanvas: "#0B0F17",
  bgShell: "#0F141F",
  bgSurface: "#131A27",
  bgElevated: "#1A2334",
  bgWell: "#0D121C",
  bgHover: "#1A2334",

  borderSubtle: "#1E293B",
  borderDefault: "#222D40",
  borderStrong: "#2D3B54",
  borderInput: "#263348",

  textPrimary: "#F1F5F9",
  textSecondary: "#94A3B8",
  textMuted: "#7B8CA6",

  accent: "#38BDF8",
  accentHover: "#0EA5E9",
  accentTint: "rgba(56, 189, 248, 0.12)",
  accentBorder: "rgba(56, 189, 248, 0.32)",

  success: "#22C55E",
  successTint: "rgba(34, 197, 94, 0.12)",
  successBorder: "rgba(34, 197, 94, 0.30)",

  warning: "#F59E0B",
  warningTint: "rgba(245, 158, 11, 0.12)",
  warningBorder: "rgba(245, 158, 11, 0.30)",

  error: "#EF4444",
  errorTint: "rgba(239, 68, 68, 0.12)",
  errorBorder: "rgba(239, 68, 68, 0.30)",

  fontSans: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  fontMono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
};

export const panelSx = {
  background: TOKENS.bgSurface,
  backgroundColor: TOKENS.bgSurface,
  border: `1px solid ${TOKENS.borderDefault}`,
  borderRadius: "10px",
  boxShadow: "none",
  backdropFilter: "none",
  p: "20px",
};

export const wellSx = {
  backgroundColor: TOKENS.bgWell,
  border: `1px solid ${TOKENS.borderSubtle}`,
  borderRadius: "8px",
  p: "12px 14px",
};

export const monoSx = {
  fontFamily: TOKENS.fontMono,
  fontVariantNumeric: "tabular-nums",
};

export const tabularSx = {
  fontVariantNumeric: "tabular-nums",
};

export const filterInputSx = {
  "& .MuiOutlinedInput-root, & .MuiInputBase-root": {
    backgroundColor: TOKENS.bgWell,
    color: TOKENS.textPrimary,
    borderRadius: "8px",
    border: `1px solid ${TOKENS.borderInput}`,
    fontSize: "0.875rem",
    minHeight: "38px",
    boxShadow: "none",
    backdropFilter: "none",
    transition: "border-color 150ms ease",
    "& fieldset": {
      border: "none",
    },
    "&:hover": {
      borderColor: TOKENS.borderStrong,
    },
    "&.Mui-focused": {
      borderColor: TOKENS.accent,
      boxShadow: "none",
    },
  },
  "& .MuiInputBase-input, & .MuiSelect-select": {
    color: TOKENS.textPrimary,
    fontSize: "0.875rem",
    padding: "8px 12px",
  },
  "& .MuiSelect-icon, & .MuiSvgIcon-root": {
    color: TOKENS.textSecondary,
    display: "block",
  },
  "& .MuiInputLabel-root": {
    color: TOKENS.textSecondary,
    fontSize: "0.8125rem",
    "&.Mui-focused": {
      color: TOKENS.accent,
    },
  },
};

export const selectMenuProps = {
  PaperProps: {
    sx: {
      backgroundColor: TOKENS.bgElevated,
      backgroundImage: "none",
      border: `1px solid ${TOKENS.borderStrong}`,
      borderRadius: "8px",
      color: TOKENS.textPrimary,
      mt: 0.5,
      boxShadow: "0 8px 24px rgba(0, 0, 0, 0.45)",
      "& .MuiMenuItem-root": {
        fontSize: "0.875rem",
        color: TOKENS.textPrimary,
        py: 1,
        px: 1.5,
        "&:hover": {
          backgroundColor: "rgba(255, 255, 255, 0.06)",
        },
        "&.Mui-selected": {
          backgroundColor: TOKENS.accentTint,
          color: TOKENS.textPrimary,
          "&:hover": {
            backgroundColor: "rgba(56, 189, 248, 0.18)",
          },
        },
      },
    },
  },
};

export const dialogPaperSx = {
  backgroundColor: TOKENS.bgSurface,
  backgroundImage: "none",
  border: `1px solid ${TOKENS.borderStrong}`,
  borderRadius: "10px",
  color: TOKENS.textPrimary,
  boxShadow: "0 16px 40px rgba(0, 0, 0, 0.55)",
};

export function statusBadgeSx(tone = "neutral") {
  const map = {
    success: {
      color: TOKENS.success,
      backgroundColor: TOKENS.successTint,
      borderColor: TOKENS.successBorder,
    },
    warning: {
      color: TOKENS.warning,
      backgroundColor: TOKENS.warningTint,
      borderColor: TOKENS.warningBorder,
    },
    error: {
      color: TOKENS.error,
      backgroundColor: TOKENS.errorTint,
      borderColor: TOKENS.errorBorder,
    },
    info: {
      color: TOKENS.accent,
      backgroundColor: TOKENS.accentTint,
      borderColor: TOKENS.accentBorder,
    },
    neutral: {
      color: TOKENS.textSecondary,
      backgroundColor: "rgba(148, 163, 184, 0.10)",
      borderColor: TOKENS.borderDefault,
    },
  };
  const t = map[tone] || map.neutral;
  return {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    px: "8px",
    py: "2px",
    borderRadius: "6px",
    border: `1px solid ${t.borderColor}`,
    backgroundColor: t.backgroundColor,
    color: t.color,
    fontSize: "0.75rem",
    fontWeight: 600,
    lineHeight: 1.4,
    whiteSpace: "nowrap",
  };
}

export const sectionTitleSx = {
  fontSize: "0.9375rem",
  fontWeight: 600,
  color: TOKENS.textPrimary,
  letterSpacing: "-0.01em",
  lineHeight: 1.35,
};

export const labelCapsSx = {
  fontSize: "0.6875rem",
  fontWeight: 600,
  color: TOKENS.textMuted,
  textTransform: "uppercase",
  letterSpacing: "0.06em",
  lineHeight: 1.3,
};

export const primaryBtnSx = {
  backgroundColor: TOKENS.accent,
  color: "#082032",
  fontWeight: 600,
  fontSize: "0.8125rem",
  textTransform: "none",
  borderRadius: "8px",
  px: 2,
  py: 0.875,
  minHeight: "36px",
  boxShadow: "none",
  "&:hover": {
    backgroundColor: TOKENS.accentHover,
    boxShadow: "none",
  },
  "&:disabled": {
    backgroundColor: TOKENS.borderDefault,
    color: TOKENS.textMuted,
  },
};

export const secondaryBtnSx = {
  backgroundColor: TOKENS.bgElevated,
  color: TOKENS.textPrimary,
  border: `1px solid ${TOKENS.borderStrong}`,
  fontWeight: 500,
  fontSize: "0.8125rem",
  textTransform: "none",
  borderRadius: "8px",
  px: 2,
  py: 0.875,
  minHeight: "36px",
  boxShadow: "none",
  "&:hover": {
    backgroundColor: "#243047",
    borderColor: "#3B4D6B",
    boxShadow: "none",
  },
  "&:disabled": {
    opacity: 0.5,
  },
};

export const dangerBtnSx = {
  backgroundColor: TOKENS.errorTint,
  color: TOKENS.error,
  border: `1px solid ${TOKENS.errorBorder}`,
  fontWeight: 600,
  fontSize: "0.8125rem",
  textTransform: "none",
  borderRadius: "8px",
  px: 2,
  py: 0.875,
  minHeight: "36px",
  boxShadow: "none",
  "&:hover": {
    backgroundColor: "rgba(239, 68, 68, 0.2)",
    borderColor: TOKENS.error,
    boxShadow: "none",
  },
  "&:disabled": {
    opacity: 0.5,
  },
};

export const apexBaseOptions = {
  chart: {
    background: "transparent",
    foreColor: TOKENS.textSecondary,
    fontFamily: TOKENS.fontSans,
    toolbar: { show: false },
    animations: { enabled: false },
    dropShadow: { enabled: false },
  },
  theme: { mode: "dark" },
  grid: {
    borderColor: TOKENS.borderSubtle,
    strokeDashArray: 3,
  },
  tooltip: {
    theme: "dark",
  },
};
