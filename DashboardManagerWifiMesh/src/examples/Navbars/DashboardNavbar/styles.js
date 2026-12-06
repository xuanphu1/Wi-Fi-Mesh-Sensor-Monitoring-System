// Retained as clean lightweight helpers for any external imports.
export const navbar = () => ({
  backgroundColor: "#0F141F",
  borderBottom: "1px solid #1E293B",
  boxShadow: "none",
});

export const navbarContainer = () => ({
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
});

export const navbarRow = () => ({
  display: "flex",
  alignItems: "center",
});

export const navbarIconButton = () => ({
  color: "#F1F5F9",
});

export const navbarMobileMenu = ({ breakpoints }) => ({
  color: "#F1F5F9",
  [breakpoints.up("xl")]: {
    display: "none",
  },
});
