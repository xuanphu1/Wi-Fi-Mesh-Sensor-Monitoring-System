import colors from "assets/theme/base/colors";

const { info } = colors;

export default {
  html: {
    scrollBehavior: "smooth",
    backgroundColor: "#0B0F17",
    color: "#F1F5F9",
    height: "100%",
    colorScheme: "dark",
  },
  body: {
    backgroundColor: "#0B0F17",
    backgroundImage: "none",
    color: "#F1F5F9",
    fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    minHeight: "100vh",
    height: "auto",
    WebkitFontSmoothing: "antialiased",
    MozOsxFontSmoothing: "grayscale",
    scrollbarWidth: "thin",
    scrollbarColor: "#2D3B54 #0B0F17",
  },
  "#root": {
    minHeight: "100vh",
    height: "auto",
    backgroundColor: "#0B0F17",
  },
  "*": {
    boxSizing: "border-box",
    scrollbarWidth: "thin",
    scrollbarColor: "#2D3B54 #0B0F17",
  },
  "*::-webkit-scrollbar": {
    width: "8px",
    height: "8px",
  },
  "*::-webkit-scrollbar-track": {
    background: "#0B0F17",
  },
  "*::-webkit-scrollbar-thumb": {
    background: "#263348",
    borderRadius: "4px",
  },
  "*::-webkit-scrollbar-thumb:hover": {
    background: "#3B4D6B",
  },
  "*::-webkit-scrollbar-corner": {
    background: "transparent",
  },
  "*, *::before, *::after": {
    margin: 0,
    padding: 0,
  },
  "a, a:link, a:visited": {
    textDecoration: "none",
    color: "inherit",
  },
  "a.link, .link, a.link:link, .link:link, a.link:visited, .link:visited": {
    color: "#94A3B8",
    transition: "color 150ms ease",
  },
  "a.link:hover, .link:hover, a.link:focus, .link:focus": {
    color: info.main,
  },
  "*:focus-visible": {
    outline: "2px solid #38BDF8",
    outlineOffset: "2px",
  },
  ".mono-data": {
    fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    fontVariantNumeric: "tabular-nums",
  },
  "@media (prefers-reduced-motion: reduce)": {
    "*, *::before, *::after": {
      animationDuration: "0.01ms !important",
      animationIterationCount: "1 !important",
      transitionDuration: "0.01ms !important",
      scrollBehavior: "auto !important",
    },
  },
};
