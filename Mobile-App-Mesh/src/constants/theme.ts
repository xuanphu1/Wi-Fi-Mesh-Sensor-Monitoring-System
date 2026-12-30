import { Platform } from 'react-native';

/**
 * MSMS Flat Dark Industrial Console Design Tokens
 * Mirrored 1-to-1 from Dashboard-Mesh/DESIGN.md & surfaceStyles.js
 */
export const TOKENS = {
  bgCanvas: '#0B0F17',
  bgShell: '#0F141F',
  bgSurface: '#131A27',
  bgElevated: '#1A2334',
  bgWell: '#0D121C',
  bgHover: '#1A2334',

  borderSubtle: '#1E293B',
  borderDefault: '#222D40',
  borderStrong: '#2D3B54',
  borderInput: '#263348',

  textPrimary: '#F1F5F9',
  textSecondary: '#94A3B8',
  textMuted: '#7B8CA6',

  accent: '#38BDF8',
  accentHover: '#0EA5E9',
  accentTint: 'rgba(56, 189, 248, 0.12)',
  accentBorder: 'rgba(56, 189, 248, 0.32)',

  success: '#22C55E',
  successTint: 'rgba(34, 197, 94, 0.12)',
  successBorder: 'rgba(34, 197, 94, 0.30)',

  warning: '#F59E0B',
  warningTint: 'rgba(245, 158, 11, 0.12)',
  warningBorder: 'rgba(245, 158, 11, 0.30)',

  error: '#EF4444',
  errorTint: 'rgba(239, 68, 68, 0.12)',
  errorBorder: 'rgba(239, 68, 68, 0.30)',

  neutralTint: 'rgba(148, 163, 184, 0.10)',
  fontMono: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }) as string,
};

export const COLORS = {
  // Structural surfaces (Flat Dark Industrial — zero blur, zero neon glow)
  background: TOKENS.bgCanvas,
  shell: TOKENS.bgShell,
  surface: TOKENS.bgSurface,
  surfaceLight: TOKENS.bgElevated,
  surfaceWell: TOKENS.bgWell,
  glassBackground: TOKENS.bgSurface,
  glassBorder: TOKENS.borderDefault,
  border: TOKENS.borderDefault,
  borderSubtle: TOKENS.borderSubtle,
  borderStrong: TOKENS.borderStrong,
  borderInput: TOKENS.borderInput,

  // Disciplined semantic accents (matching Web DESIGN.md)
  primary: TOKENS.accent,
  primaryTint: TOKENS.accentTint,
  primaryBorder: TOKENS.accentBorder,
  primaryNeon: TOKENS.accent,
  secondary: TOKENS.textSecondary,
  success: TOKENS.success,
  successDark: TOKENS.successTint,
  successBorder: TOKENS.successBorder,
  warning: TOKENS.warning,
  warningDark: TOKENS.warningTint,
  warningBorder: TOKENS.warningBorder,
  error: TOKENS.error,
  errorDark: TOKENS.errorTint,
  errorBorder: TOKENS.errorBorder,
  info: TOKENS.accent,

  // Typography
  text: TOKENS.textPrimary,
  textMain: TOKENS.textPrimary,
  textMuted: TOKENS.textMuted,
};

export const SIZES = {
  base: 8,
  small: 12,
  font: 14,
  medium: 15,
  large: 16,
  xl: 20,
  extraLarge: 20,
  radius: 10,
  cardRadius: 10,
  wellRadius: 8,
};

// Flat design: zero neon shadow blooms on cards/panels
export const SHADOWS = {
  glowPrimary: {
    shadowColor: 'transparent',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0,
    shadowRadius: 0,
    elevation: 0,
  },
  glowSuccess: {
    shadowColor: 'transparent',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0,
    shadowRadius: 0,
    elevation: 0,
  },
  floating: {
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.4,
    shadowRadius: 16,
    elevation: 6,
  },
};

export const MONO_TEXT = {
  fontFamily: TOKENS.fontMono,
  fontVariant: ['tabular-nums' as const],
};

// Legacy exports mapped cleanly to Flat Dark Industrial so settings sub-pages match automatically
export const colors = {
  bg: TOKENS.bgCanvas,
  surface: TOKENS.bgSurface,
  surfaceMuted: TOKENS.bgWell,
  text: TOKENS.textPrimary,
  muted: TOKENS.textSecondary,
  border: TOKENS.borderDefault,
  primary: TOKENS.accent,
  primarySoft: TOKENS.accentTint,
  accent: TOKENS.warning,
  success: TOKENS.success,
  danger: TOKENS.error,
  info: TOKENS.accent,
};

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
};
