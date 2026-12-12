/**
 * MUD Plugin Client Entry
 *
 * Exports App, which owns all nested routes under the plugin's mount path, and componentMap, which
 * holds the dashboard widgets named in manifest.json "widgets".
 */

export const App = () => import('./App');

// App above is a loader, not a component, so this entry never takes part in fast refresh
// eslint-disable-next-line react-refresh/only-export-components
export const componentMap = {
  MudSummaryWidget: () => import('./widgets/MudSummaryWidget'),
};
