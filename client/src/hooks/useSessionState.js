import { useEffect, useState } from 'react';
import { session } from '../utils/storage';

/**
 * useState that survives navigating away and back in this tab (sessionStorage, via utils/storage).
 * For UI state such as the selected tab or a list's filters; not for data or anything secret.
 * key is namespaced under `ui:`; values must be JSON.
 *
 *   const [tab, setTab] = useSessionState('plugins:tab', 'installed');
 */
export const useSessionState = (key, initial) => {
  const [value, setValue] = useState(() => session.get(`ui:${key}`, initial));
  useEffect(() => {
    session.set(`ui:${key}`, value);
  }, [key, value]);
  return [value, setValue];
};
