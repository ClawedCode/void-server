import { createElement, useEffect, useReducer } from 'react';
import { Box } from 'lucide-react';
import * as pluginNavIcons from 'virtual:plugin-icons';
import { getIcon, loadIcon, registerIcons } from '../lib/icons';

// The nav icons the plugins discovered at build time name (vite-plugin-discover-plugins.js), so the
// sidebar renders them without loading lucide's dynamic icon map.
registerIcons(pluginNavIcons);

// A lucide icon by name in kebab-case (manifest and plugin `nav` icons, the icon picker); Box while
// an icon outside the static set loads, and when lucide has no icon of that name.
const NavIcon = ({ name, ...props }) => {
  const [, loaded] = useReducer(count => count + 1, 0);
  useEffect(() => {
    if (getIcon(name)) return undefined;
    let mounted = true;
    loadIcon(name).then(() => mounted && loaded());
    return () => {
      mounted = false;
    };
  }, [name]);
  return createElement(getIcon(name) || Box, props);
};

export default NavIcon;
