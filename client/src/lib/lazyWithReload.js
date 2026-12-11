import { createElement, lazy } from 'react';
import { loadWithReload } from './chunkReload.js';

// React.lazy for routed pages that recovers from stale chunks after a deploy (see chunkReload.js).
// React.lazy caches a rejected import, so a failed load attaches retryLoad() to its error:
// ErrorBoundary's "Try again" calls it to swap in a fresh lazy component that imports again.
// (Swapping on failure itself would loop: React re-renders once after a render error, and
// that render would start a new import.)
export const lazyWithReload = (importFn, options) => {
  const create = () =>
    lazy(() =>
      loadWithReload(importFn, options).catch(err => {
        if (err && typeof err === 'object' && Object.isExtensible(err)) {
          err.retryLoad = () => {
            current = create();
          };
        }
        throw err;
      })
    );
  let current = create();
  const LazyWithReload = props => createElement(current, props);
  return LazyWithReload;
};
