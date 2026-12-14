import { useCallback, useEffect, useState } from 'react';
import { apiJson } from '../utils/api';

// The audio engines of this server (GET /api/audio/engines): { engines, error, reload }. engines is null
// while loading and stays null when the list could not be read (error says why); callers then leave
// decisions to the server, which answers for itself.
export const useAudioEngines = () => {
  const [state, setState] = useState({ engines: null, error: null });

  const reload = useCallback(async () => {
    const next = await apiJson('/api/audio/engines').then(
      body => ({ engines: body.engines, error: null }),
      error => ({ engines: null, error })
    );
    setState(next);
    return next.engines;
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  return { ...state, reload };
};
