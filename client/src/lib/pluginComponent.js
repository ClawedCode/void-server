// Finds a component in a plugin's client module (virtual:plugins) by name, the way plugin pages are found:
// a componentMap loader first (lazy-loaded), then a direct function export. Inherited properties
// (constructor, toString) never count.
//
//   findPluginComponent(module, 'SummaryWidget') -> { load } | { component } | null
export const findPluginComponent = (module, name) => {
  const map = module?.componentMap;
  if (map && Object.hasOwn(map, name) && typeof map[name] === 'function')
    return { load: map[name] };
  if (module && Object.hasOwn(module, name) && typeof module[name] === 'function') {
    return { component: module[name] };
  }
  return null;
};
