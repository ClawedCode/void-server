import { createElement } from 'react';
import { Box } from 'lucide-react';
import * as LucideIcons from 'lucide-react';

// Convert kebab-case to PascalCase for lucide-react imports
const kebabToPascal = str =>
  str
    .split('-')
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');

// Dynamic icon lookup from lucide-react
const getIcon = iconName => (iconName && LucideIcons[kebabToPascal(iconName)]) || Box;

// A nav or palette icon by lucide name in kebab-case (manifest and plugin `nav` icons); Box when unknown.
const NavIcon = ({ name, ...props }) => createElement(getIcon(name), props);

export default NavIcon;
