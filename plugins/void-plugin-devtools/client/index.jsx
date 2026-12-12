/**
 * Devtools plugin client entry: exports the page for dynamic loading by the core client.
 */

export const routes = [{ path: '', component: 'DevtoolsPage', title: 'Devtools' }];

export const componentMap = {
  DevtoolsPage: () => import('./pages/DevtoolsPage'),
};
