/**
 * Blender studio plugin client entry: exports the page for dynamic loading by the core client.
 */

export const routes = [{ path: '', component: 'BlenderPage', title: 'Blender' }];

export const componentMap = {
  BlenderPage: () => import('./pages/BlenderPage'),
};
