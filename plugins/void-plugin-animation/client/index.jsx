/**
 * Animation plugin client entry: exports the page for dynamic loading by the core client.
 */

export const routes = [{ path: '', component: 'AnimationPage', title: 'Animation' }];

export const componentMap = {
  AnimationPage: () => import('./pages/AnimationPage'),
};
