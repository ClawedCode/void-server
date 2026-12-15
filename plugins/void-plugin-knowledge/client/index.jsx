/**
 * Knowledge plugin client entry: exports the page for dynamic loading by the core client.
 */

export const routes = [{ path: '', component: 'KnowledgePage', title: 'Knowledge' }];

export const componentMap = {
  KnowledgePage: () => import('./pages/KnowledgePage'),
};
