/**
 * Fine-tune plugin client entry: exports the page for dynamic loading by the core client.
 */

export const routes = [{ path: '', component: 'FinetunePage', title: 'Fine-tune' }];

export const defaultNav = { section: null, title: 'Fine-tune', icon: 'graduation-cap' };

export const componentMap = {
  FinetunePage: () => import('./pages/FinetunePage'),
};
