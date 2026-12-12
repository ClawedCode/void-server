/**
 * ASCII Plugin Client Entry Point
 *
 * Exports all client components for dynamic loading by void-server-core.
 */

// Pages under the mount path ("" is the mount path itself)
export const routes = [
  {
    path: '',
    component: 'AsciiGeneratorPage',
    title: 'ASCII Generator'
  }
];

// Component map for dynamic loading
export const componentMap = {
  AsciiGeneratorPage: () => import('./pages/AsciiGeneratorPage')
};
