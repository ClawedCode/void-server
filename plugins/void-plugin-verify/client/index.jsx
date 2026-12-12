/**
 * Verify Plugin Client Entry Point
 *
 * Exports all client components for dynamic loading by void-server-core.
 */

// Pages under the mount path ("" is the mount path itself)
export const routes = [
  {
    path: '',
    component: 'VerifyMessagePage',
    title: 'Verify Signature'
  }
];

// Component map for dynamic loading
export const componentMap = {
  VerifyMessagePage: () => import('./pages/VerifyMessagePage')
};
