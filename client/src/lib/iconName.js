// Lucide icon names: kebab-case (as manifests and the icon picker write them), PascalCase, and
// lucide-react's export aliases (HomeIcon, LucideHome) all normalise to one key. No imports, so the
// build-time plugin discovery (vite-plugin-discover-plugins.js) can use it too.
export const kebabToPascal = name =>
  String(name)
    .split('-')
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');

// One key per icon: no lucide icon name starts with "lucide" or ends with "icon", so the alias
// prefix and suffix can always be dropped.
export const iconKey = name =>
  kebabToPascal(name)
    .replace(/^Lucide(?=[A-Z0-9])/, '')
    .replace(/(?<=.)Icon$/, '');
