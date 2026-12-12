/**
 * Vocals plugin client entry: exports the page for dynamic loading by the core client.
 */

export const routes = [{ path: '', component: 'VocalsPage', title: 'Vocals' }];

export const componentMap = {
  VocalsPage: () => import('./pages/VocalsPage'),
};
