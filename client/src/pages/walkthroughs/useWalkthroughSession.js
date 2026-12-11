import { useCallback, useEffect, useState } from 'react';
import { apiJson } from '../../utils/api';
import { useWebSocket } from '../../contexts/WebSocketContext';

const POLL_MS = 2500;

// Loads a session and its scenario, then keeps the session fresh from the
// `walkthrough:session` socket event, with polling as a fallback when the socket is not authenticated.
export const useWalkthroughSession = sessionId => {
  const { socket } = useWebSocket();
  const [session, setSession] = useState(null);
  const [scenario, setScenario] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setSession(null);
    setScenario(null);
    setError(null);
    apiJson(`/api/walkthroughs/sessions/${sessionId}`)
      .then(async data => {
        const sc = await apiJson(`/api/walkthroughs/scenarios/${data.session.scenarioId}`);
        if (cancelled) return;
        setSession(data.session);
        setScenario(sc.scenario);
      })
      .catch(err => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  useEffect(() => {
    if (!socket) return undefined;
    const onSession = payload => {
      if (payload?.id !== sessionId) return;
      if (payload.deleted) setError('Session was deleted');
      else setSession(payload);
    };
    socket.on('walkthrough:session', onSession);
    return () => socket.off('walkthrough:session', onSession);
  }, [socket, sessionId]);

  const loaded = session !== null;
  useEffect(() => {
    if (!loaded) return undefined;
    // Plain setInterval on purpose: walkthrough runs drive pages in background tabs, so this poll must
    // keep going while the tab is hidden (startInterval would pause it).
    // eslint-disable-next-line no-restricted-globals -- must keep polling in a hidden tab (see above)
    const timer = setInterval(() => {
      apiJson(`/api/walkthroughs/sessions/${sessionId}`)
        .then(data => setSession(data.session))
        .catch(() => null);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [sessionId, loaded]);

  // Accepts a session object (e.g. from an API response) so the UI updates without waiting for the socket.
  const update = useCallback(next => next && setSession(next), []);

  return { session, scenario, error, update };
};

export const totalSteps = scenario =>
  (scenario?.phases || []).reduce((sum, phase) => sum + (phase.steps?.length || 0), 0);
