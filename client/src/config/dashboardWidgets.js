// Core dashboard widgets, in default order. Plugins add theirs through manifest "widgets" (docs/PLUGINS.md);
// client/src/lib/dashboardLayout.js merges both into one registry keyed core:<id> / <plugin>:<id>.
// The components are mapped by id in client/src/components/dashboard/coreWidgets.jsx.
export const CORE_WIDGETS = [
  { id: 'hero', title: 'Welcome', defaultSize: 'lg', description: 'Banner and greeting' },
  {
    id: 'services',
    title: 'Service status',
    defaultSize: 'lg',
    description: 'Neo4j, local AI and IPFS',
  },
  {
    id: 'health',
    title: 'System health',
    defaultSize: 'lg',
    description: 'Every subsystem, warnings and version',
  },
  {
    id: 'exposure',
    title: 'Network exposure',
    defaultSize: 'md',
    description: 'Who can reach the server, HTTPS, sign-in and warnings',
  },
  { id: 'ready', title: 'Ready to explore', defaultSize: 'md', description: 'Chat readiness' },
  { id: 'tips', title: 'Getting started', defaultSize: 'sm', description: 'Where to go first' },
];
