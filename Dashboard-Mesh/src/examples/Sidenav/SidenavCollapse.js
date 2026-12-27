import PropTypes from "prop-types";
import Collapse from "@mui/material/Collapse";
import ListItem from "@mui/material/ListItem";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Box from "@mui/material/Box";
import Icon from "@mui/material/Icon";

import {
  collapseItem,
  collapseIconBox,
  collapseIcon,
  collapseText,
} from "examples/Sidenav/styles/sidenavCollapse";

function SidenavCollapse({ icon, name, children, active, open, ...rest }) {
  return (
    <>
      <ListItem component="li" disablePadding sx={{ px: 1.5, py: 0.25 }}>
        <Box {...rest} sx={(theme) => collapseItem(theme, { active })}>
          <ListItemIcon sx={(theme) => collapseIconBox(theme, { active })}>
            {typeof icon === "string" ? (
              <Icon sx={(theme) => collapseIcon(theme, { active })}>{icon}</Icon>
            ) : (
              icon
            )}
          </ListItemIcon>
          <ListItemText primary={name} sx={(theme) => collapseText(theme, { active })} />
        </Box>
      </ListItem>
      {children && (
        <Collapse in={open} unmountOnExit>
          {children}
        </Collapse>
      )}
    </>
  );
}

SidenavCollapse.defaultProps = {
  active: false,
  children: null,
  open: false,
};

SidenavCollapse.propTypes = {
  icon: PropTypes.node.isRequired,
  name: PropTypes.string.isRequired,
  children: PropTypes.node,
  active: PropTypes.bool,
  open: PropTypes.bool,
};

export default SidenavCollapse;
