import { useCallback, useEffect, useRef, useState } from 'react';
import { createVisibleRefetch } from '../lib/visibleRefetch';

/**
 * Data that refreshes while the page is looked at. The one way views poll (lint bans setInterval
 * and startInterval in pages, components and plugin clients); prefer a socket event (useSocketEvent)
 * when the server announces the change, and call refetch from its handler.
 *
 *   const { data, error, loading, refetch } = useVisibleRefetch(
 *     signal => apiJson('/api/jobs', { signal }),
 *     { intervalMs: 15_000, enabled: open, deps: [jobId] }
 *   );
 *
 * - fetchFn(signal) runs at once, then every intervalMs (omit it to fetch once plus on refetch()).
 * - Only while the tab is visible; one fetch runs when it is shown again.
 * - Calls never overlap; refetch() during a call runs once more after it.
 * - Unmounting, enabled turning false or a deps change aborts the call in flight (signal).
 * - Errors keep the last data and stretch the interval (bounded); a success resets it.
 * fetchFn may change between renders (the latest is used); deps restart the fetching.
 */
export const useVisibleRefetch = (
  fetchFn,
  { intervalMs = null, enabled = true, deps = [] } = {}
) => {
  const fetchRef = useRef(fetchFn);
  useEffect(() => {
    fetchRef.current = fetchFn;
  });
  const controllerRef = useRef(null);
  const [state, setState] = useState(() => ({ data: undefined, error: null, loading: enabled }));

  useEffect(() => {
    if (!enabled) return undefined;
    const controller = createVisibleRefetch({
      fetchFn: signal => fetchRef.current(signal),
      intervalMs,
      onChange: setState,
    });
    controllerRef.current = controller;
    controller.start();
    return () => {
      controller.stop();
      controllerRef.current = null;
      setState(current => (current.loading ? { ...current, loading: false } : current));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deps is the caller's list
  }, [enabled, intervalMs, ...deps]);

  const refetch = useCallback(() => controllerRef.current?.refetch() ?? Promise.resolve(), []);

  return { ...state, refetch };
};
