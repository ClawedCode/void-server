/**
 * MUD Plugin Client Entry
 *
 * Exports App, which owns all nested routes under the plugin's mount path.
 */

export const App = () => import('./App');
