function collapseItem(theme, { active }) {
  return {
    backgroundColor: active ? "rgba(56, 189, 248, 0.12)" : "transparent",
    border: active ? "1px solid rgba(56, 189, 248, 0.24)" : "1px solid transparent",
    color: active ? "#F1F5F9" : "#94A3B8",
    display: "flex",
    alignItems: "center",
    width: "100%",
    padding: "8px 12px",
    borderRadius: "8px",
    cursor: "pointer",
    userSelect: "none",
    whiteSpace: "nowrap",
    transition: "background-color 150ms ease, color 150ms ease, border-color 150ms ease",
    "&:hover": {
      backgroundColor: active ? "rgba(56, 189, 248, 0.16)" : "rgba(255, 255, 255, 0.04)",
      color: "#F1F5F9",
    },
  };
}

function collapseIconBox(theme, { active }) {
  return {
    minWidth: "24px",
    width: "24px",
    height: "24px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    color: active ? "#38BDF8" : "#7B8CA6",
    marginRight: "10px",
    "& svg": {
      color: "inherit",
    },
  };
}

const collapseIcon = (theme, { active }) => ({
  color: active ? "#38BDF8" : "#7B8CA6",
  fontSize: "16px",
});

function collapseText(theme, { active }) {
  return {
    margin: 0,
    "& .MuiListItemText-primary": {
      fontWeight: active ? 600 : 500,
      fontSize: "0.875rem",
      lineHeight: 1.35,
      color: active ? "#F1F5F9" : "#94A3B8",
    },
  };
}

export { collapseItem, collapseIconBox, collapseIcon, collapseText };
