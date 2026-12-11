import { useEffect, useRef, useSyncExternalStore } from 'react';
import { shortcuts } from './registry';

/**
 * Registers a keyboard shortcut while the component is mounted. It is listed in the
 * `?` help overlay under `scope`. handler may change between renders without re-registering.
 *
 *   useShortcut('g m', () => navigate('/memories'), { description: 'Go to Memories', scope: 'Navigation' });
 */
export const useShortcut = (keys, handler, { description, scope = 'Global' } = {}) => {
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });
  useEffect(
    () =>
      shortcuts.register({ keys, description, scope, handler: event => handlerRef.current(event) }),
    [keys, description, scope]
  );
};

/**
 * `/` focuses (and selects) this page's search box. The latest mounted search box wins.
 *
 *   const searchRef = useRef(null);
 *   useSearchShortcut(searchRef, 'Search memories');
 *   <input ref={searchRef} ... />
 */
export const useSearchShortcut = (inputRef, description = 'Focus the search box') =>
  useShortcut(
    '/',
    () => {
      inputRef.current?.focus();
      inputRef.current?.select?.();
    },
    { description, scope: 'This page' }
  );

// Every registered shortcut (for the help overlay).
export const useShortcutList = () =>
  useSyncExternalStore(shortcuts.subscribe, shortcuts.getSnapshot);
