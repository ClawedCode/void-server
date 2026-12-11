// Lucide icons by name, without bundling the whole icon set into the entry chunk.
// Names are lucide's kebab-case names as the nav manifest, plugin manifests and the icon picker use
// them; PascalCase names and lucide-react's export aliases (HomeIcon, LucideHome) resolve too.
// Icons the app names up front are imported statically (here, and the picker's list via
// registerIcons); any other name loads its own small chunk through lucide's dynamic import map on
// first use. A name lucide doesn't know resolves to Box. Plain logic (no React) so it can be tested
// under node; NavIcon.jsx renders it.
import {
  BoxIcon,
  BracesIcon,
  BrainIcon,
  CatIcon,
  ClapperboardIcon,
  FileCodeIcon,
  FileTextIcon,
  FilmIcon,
  GlobeIcon,
  HardDriveIcon,
  HomeIcon,
  ImageIcon,
  MessageSquareIcon,
  MusicIcon,
  NetworkIcon,
  SettingsIcon,
  VideoIcon,
  WalletIcon,
  ZapIcon,
} from 'lucide-react';

export const kebabToPascal = name =>
  String(name)
    .split('-')
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');

// One key per icon: no lucide icon name starts with "lucide" or ends with "icon", so the alias
// prefix and suffix can always be dropped.
const iconKey = name =>
  kebabToPascal(name)
    .replace(/^Lucide(?=[A-Z0-9])/, '')
    .replace(/(?<=.)Icon$/, '');

const known = new Map();

// Adds statically imported icons (an object of lucide-react exports, keyed by export name).
export const registerIcons = components => {
  for (const [name, component] of Object.entries(components)) known.set(iconKey(name), component);
};

// The icons src/config/navManifest.js and src/lib/nav.js name: the sidebar renders them at once.
registerIcons({
  BoxIcon,
  BracesIcon,
  BrainIcon,
  CatIcon,
  ClapperboardIcon,
  FileCodeIcon,
  FileTextIcon,
  FilmIcon,
  GlobeIcon,
  HardDriveIcon,
  HomeIcon,
  ImageIcon,
  MessageSquareIcon,
  MusicIcon,
  NetworkIcon,
  SettingsIcon,
  VideoIcon,
  WalletIcon,
  ZapIcon,
});

// The icon for a name if it needs no loading (Box for an empty name), otherwise undefined.
export const getIcon = name => (name ? known.get(iconKey(name)) : BoxIcon);

const importLucideMap = () =>
  import('lucide-react/dynamicIconImports.mjs').then(module => module.default);

let loaders;
const pending = new Map();

// Loads the icon for a name (Box when lucide has no such icon) and remembers it for getIcon.
// A failed fetch resolves to Box without remembering it, so the next use tries again.
export const loadIcon = (name, importMap = importLucideMap) => {
  const ready = getIcon(name);
  if (ready) return Promise.resolve(ready);
  const key = iconKey(name);
  if (!pending.has(key)) {
    loaders ??= importMap().then(
      map => new Map(Object.entries(map).map(([kebab, load]) => [iconKey(kebab), load]))
    );
    const loading = loaders
      .then(map => {
        const load = map.get(key);
        return load ? load().then(module => module.default) : BoxIcon;
      })
      .then(
        icon => {
          known.set(key, icon);
          return icon;
        },
        () => {
          loaders = undefined;
          return BoxIcon;
        }
      )
      .finally(() => pending.delete(key));
    pending.set(key, loading);
  }
  return pending.get(key);
};
