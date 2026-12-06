import { useMemo } from "react";
import PropTypes from "prop-types";
import { Table as MuiTable } from "@mui/material";
import TableBody from "@mui/material/TableBody";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import TableCell from "@mui/material/TableCell";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";

import VuiAvatar from "components/VuiAvatar";
import { TOKENS } from "assets/theme/surfaceStyles";

function Table({ columns, rows }) {
  const renderColumns = useMemo(
    () =>
      columns.map(({ name, label, align, width }) => (
        <TableCell
          key={name}
          align={align || "left"}
          sx={{
            width: width || "auto",
            py: 1.25,
            px: 2,
            fontSize: "0.6875rem",
            fontWeight: 600,
            color: TOKENS.textMuted,
            textTransform: "uppercase",
            letterSpacing: "0.06em",
            backgroundColor: TOKENS.bgShell,
            borderBottom: `1px solid ${TOKENS.borderDefault}`,
            whiteSpace: "nowrap",
          }}
        >
          {(label || name).toUpperCase()}
        </TableCell>
      )),
    [columns]
  );

  const renderRows = useMemo(
    () =>
      rows.map((row, rowIndex) => {
        const rowKey = row.id || row._key || row.mac || `row-${rowIndex}`;

        return (
          <TableRow
            key={rowKey}
            sx={{
              transition: "background-color 120ms ease",
              "&:hover": {
                backgroundColor: TOKENS.bgHover,
              },
              "&:last-of-type td": {
                borderBottom: "none",
              },
            }}
          >
            {columns.map(({ name, align }) => {
              const cellValue = row[name];
              const cellKey = `${rowKey}-${name}`;

              if (Array.isArray(cellValue)) {
                return (
                  <TableCell
                    key={cellKey}
                    align={align || "left"}
                    sx={{
                      py: 1.25,
                      px: 2,
                      borderBottom: `1px solid ${TOKENS.borderSubtle}`,
                    }}
                  >
                    <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
                      <VuiAvatar src={cellValue[0]} name={cellValue[1]} variant="rounded" size="sm" />
                      <Typography
                        component="span"
                        sx={{
                          fontSize: "0.8125rem",
                          fontWeight: 500,
                          color: TOKENS.textPrimary,
                          whiteSpace: "nowrap",
                        }}
                      >
                        {cellValue[1]}
                      </Typography>
                    </Box>
                  </TableCell>
                );
              }

              return (
                <TableCell
                  key={cellKey}
                  align={align || "left"}
                  sx={{
                    py: 1.25,
                    px: 2,
                    fontSize: "0.8125rem",
                    color: TOKENS.textPrimary,
                    fontVariantNumeric: "tabular-nums",
                    borderBottom: `1px solid ${TOKENS.borderSubtle}`,
                    verticalAlign: "middle",
                  }}
                >
                  {cellValue}
                </TableCell>
              );
            })}
          </TableRow>
        );
      }),
    [columns, rows]
  );

  return (
    <TableContainer
      sx={{
        width: "100%",
        overflowX: "auto",
        border: `1px solid ${TOKENS.borderSubtle}`,
        borderRadius: "8px",
        backgroundColor: TOKENS.bgSurface,
      }}
    >
      <MuiTable size="small" sx={{ borderCollapse: "separate", borderSpacing: 0 }}>
        <TableHead>
          <TableRow>{renderColumns}</TableRow>
        </TableHead>
        <TableBody>{renderRows}</TableBody>
      </MuiTable>
    </TableContainer>
  );
}

Table.defaultProps = {
  columns: [],
  rows: [],
};

Table.propTypes = {
  columns: PropTypes.arrayOf(PropTypes.object),
  rows: PropTypes.arrayOf(PropTypes.object),
};

export default Table;
