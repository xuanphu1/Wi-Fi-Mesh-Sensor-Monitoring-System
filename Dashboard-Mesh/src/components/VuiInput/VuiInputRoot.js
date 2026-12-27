import InputBase from "@mui/material/InputBase";
import { styled } from "@mui/material/styles";

export default styled(InputBase)(({ theme, ownerState }) => {
  const { palette, functions, typography } = theme;
  const { size, error, success, disabled } = ownerState;

  const { inputColors } = palette;
  const { pxToRem } = functions;
  const { size: fontSize } = typography;

  let borderColorValue = "#263348";
  if (error) borderColorValue = inputColors.error;
  else if (success) borderColorValue = inputColors.success;

  let focusedBorderColorValue = "#38BDF8";
  if (error) focusedBorderColorValue = inputColors.error;
  else if (success) focusedBorderColorValue = inputColors.success;

  const smallStyles = () => ({
    fontSize: fontSize.xs,
    padding: `${pxToRem(4)} ${pxToRem(10)}`,
  });

  const mediumStyles = () => ({
    padding: `${pxToRem(7)} ${pxToRem(12)}`,
  });

  const largeStyles = () => ({
    padding: `${pxToRem(10)} ${pxToRem(14)}`,
  });

  return {
    pointerEvents: disabled ? "none" : "auto",
    backgroundColor: disabled ? "#1A2334" : "#0D121C",
    color: "#F1F5F9",
    borderRadius: "8px",
    border: `1px solid ${borderColorValue}`,
    boxShadow: "none",
    transition: "border-color 150ms ease",
    ...(size === "small" && smallStyles()),
    ...(size === "medium" && mediumStyles()),
    ...(size === "large" && largeStyles()),
    "& input::placeholder": {
      color: "#64748B",
      opacity: 1,
      fontSize: "0.8125rem",
    },
    "&:hover": {
      borderColor: error || success ? borderColorValue : "#2D3B54",
    },
    "&.Mui-focused": {
      borderColor: focusedBorderColorValue,
      boxShadow: "none",
      outline: 0,
    },
    "&.MuiInputBase-multiline": {
      padding: `${pxToRem(8)} ${pxToRem(12)}`,
    },
  };
});
