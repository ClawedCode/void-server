/**
 * Cards plugin client entry: exports the page for dynamic loading by the core client.
 */

export const routes = [{ path: '', component: 'CardsPage', title: 'Cards' }];

export const componentMap = {
  CardsPage: () => import('./pages/CardsPage'),
};
