import { useState, useEffect, useCallback, useRef } from 'react';
import toast from 'react-hot-toast';
import { apiFetch, apiJson } from '@void/utils/api';
import { startInterval } from '@void/utils/interval';
import { useWebSocket } from '@void/contexts/WebSocketContext';
import { progressEffect, runOverAfterFetch, runFailure } from '../lib/backgroundRun';

const BASE = '/api/mud/games';
const PROGRESS_EVENT = 'mud:game:progress';

const LIST_STAGES = new Set(['created', 'deleted', 'turn-saved', 'complete', 'stopped', 'turns-deleted']);

export const gameUrl = (gameId, suffix = '') => `${BASE}/${encodeURIComponent(gameId)}${suffix}`;

const send = (method, path, body) => apiJson(path, { method, body });

// How often a background run is re-checked, in case its end event was missed
const RUN_CHECK_MS = 10000;

// The game with its `busy` flag; null when it no longer exists, undefined when the request failed
const fetchGame = id => apiFetch(gameUrl(id)).then(
  res => (res.status === 404 ? null : res.ok ? res.json() : undefined),
  () => undefined
);

// Calls handler(payload) for every mud:game:progress event ({ gameId, stage, turn })
const useGameProgress = handler => {
  const { on, off } = useWebSocket();
  useEffect(() => {
    on(PROGRESS_EVENT, handler);
    return () => off(PROGRESS_EVENT, handler);
  }, [on, off, handler]);
};

// Game list (metadata only) plus create and delete
export function useMudGames() {
  const [games, setGames] = useState([]);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    const data = await apiJson(BASE).catch(err => {
      toast.error(`Failed to load games: ${err.message}`);
      return null;
    });
    if (data) setGames(data.games || []);
    setLoading(false);
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  useGameProgress(useCallback(({ stage }) => {
    if (LIST_STAGES.has(stage)) reload();
  }, [reload]));

  // Resolves to { gameId, metadata } or null (failure toasted)
  const create = async body => {
    const created = await send('POST', BASE, body).catch(err => {
      toast.error(`Create failed: ${err.message}`);
      return null;
    });
    if (created) await reload();
    return created;
  };

  const remove = async gameId => {
    const result = await send('DELETE', gameUrl(gameId)).catch(err => {
      toast.error(`Delete failed: ${err.message}`);
      return null;
    });
    if (result) {
      toast.success('Game deleted');
      await reload();
    }
    return result;
  };

  return { games, loading, create, remove };
}

/**
 * One game: { metadata, map, invitation, invitationResponse, openingNarration, turns }.
 * status is 'idle' | 'generating' | 'error'; `live` mirrors { status, game } synchronously
 * for callers outside React's render cycle (the walkthrough bridge). `live.background` is the id
 * of the game whose auto-play run keeps status 'generating', even while another game is shown.
 */
export default function useMudGame(gameId) {
  const [game, setGameState] = useState(null);
  const [status, setStatusState] = useState('idle');
  const [stage, setStage] = useState(null);
  const [error, setError] = useState(null);
  const [cardVersion, setCardVersion] = useState(0);
  const live = useRef({ gameId, status: 'idle', game: null, background: null, starting: false });

  const setStatus = useCallback(next => {
    live.current.status = next;
    setStatusState(next);
  }, []);

  const reload = useCallback(async () => {
    const id = live.current.gameId;
    if (!id) return null;
    const data = await apiJson(gameUrl(id)).catch(err => {
      toast.error(`Failed to load game: ${err.message}`);
      return null;
    });
    if (data && live.current.gameId === id) {
      live.current.game = data;
      setGameState(data);
    }
    return data;
  }, []);

  const finish = useCallback(async failure => {
    setCardVersion(version => version + 1);
    await reload();
    setError(failure);
    setStatus(failure ? 'error' : 'idle');
  }, [reload, setStatus]);

  // The background run on game `run` is over: finish it on screen, or just free the hook if another game is shown
  const endRun = useCallback((run, failure) => {
    live.current.background = null;
    if (run === live.current.gameId) return finish(failure);
    if (failure) toast.error(`Auto-play stopped: ${failure}`);
    setStatus('idle');
  }, [finish, setStatus]);

  // Re-fetches the background run's game and ends the run if the server no longer holds it
  const checkRun = useCallback(async () => {
    const run = live.current.background;
    if (!run || live.current.starting) return;
    const data = await fetchGame(run);
    if (live.current.background === run && runOverAfterFetch(run, data)) endRun(run, data?.metadata?.lastError || null);
  }, [endRun]);

  useEffect(() => {
    live.current.gameId = gameId;
    live.current.game = null;
    setGameState(null);
    if (live.current.status !== 'generating') {
      setStatus('idle');
      setError(null);
    }
    if (gameId) reload();
    checkRun();
  }, [gameId, reload, setStatus, checkRun]);

  useEffect(() => {
    if (status !== 'generating') return undefined;
    return startInterval(checkRun, RUN_CHECK_MS);
  }, [status, checkRun]);

  // An AI request for one game: status is 'generating' until it settles; failures are toasted
  const generate = useCallback(async (label, request) => {
    if (live.current.status === 'generating') {
      toast.error('Game is busy');
      return null;
    }
    setStatus('generating');
    setStage(null);
    setError(null);
    const outcome = await request().then(data => ({ data }), err => ({ err }));
    if (outcome.err) toast.error(`${label}: ${outcome.err.message}`);
    await finish(outcome.err ? outcome.err.message : null);
    return outcome.data ?? null;
  }, [finish, setStatus]);

  // An edit that saves at once; resolves to the response or null (failure toasted)
  const mutate = useCallback(async (failure, request, success) => {
    const data = await request().catch(err => {
      toast.error(`${failure}: ${err.message}`);
      return null;
    });
    if (data) {
      if (success) toast.success(success);
      setCardVersion(version => version + 1);
      await reload();
    }
    return data;
  }, [reload]);

  useGameProgress(useCallback(event => {
    const run = live.current.background;
    const effect = progressEffect(run, live.current.gameId, event);
    if (effect.viewed) setStage(event.stage);
    if (effect.endsRun) {
      live.current.background = null; // a repeated end event is not handled twice
      fetchGame(run).then(data => endRun(run, runFailure(event.stage, data)));
    } else if (effect.reload) {
      setCardVersion(version => version + 1);
      reload();
    }
  }, [reload, endRun]));

  const url = suffix => gameUrl(live.current.gameId, suffix);

  // Next turn (turn 1 when the game has none yet); `id` targets a game the hook is about to show
  const nextTurn = (id = live.current.gameId) =>
    generate('Turn generation failed', () => send('POST', gameUrl(id, '/next-turn')));

  // Background play until an ending or maxTurns; the run's end arrives as a progress event
  const autoPlay = async maxTurns => {
    if (live.current.status === 'generating') {
      toast.error('Game is busy');
      return null;
    }
    const run = live.current.gameId;
    live.current.background = run;
    live.current.starting = true; // checkRun must not see the game idle before the server takes it
    setStatus('generating');
    setError(null);
    const started = await send('POST', url('/resume'), { maxTurns }).catch(err => {
      toast.error(`Auto-play failed: ${err.message}`);
      // The failure is already toasted, so another game on screen just frees the hook
      if (live.current.background === run) endRun(run, run === live.current.gameId ? err.message : null);
      return null;
    });
    live.current.starting = false;
    return started;
  };

  return {
    game,
    status,
    stage,
    error,
    cardVersion,
    live,
    nextTurn,
    autoPlay,
    regenerateNarration: (turn, rolls) =>
      generate('Narration failed', () => send('POST', url('/regenerate-narration'), { turn, rolls })),
    generateInvitationResponse: () =>
      generate('Invitation response failed', () => send('POST', url('/invitation/response'))),
    generateOpeningNarration: () =>
      generate('Opening narration failed', () => send('POST', url('/opening-narration'))),
    generateAction: turn =>
      generate('Action generation failed', () => send('POST', url('/turn/generate/action'), { turn })),
    generateNarration: (playerAction, turn) =>
      generate('Narration failed', () => send('POST', url('/turn/generate/narration'), { playerAction, turn })),
    rewriteAction: (action, instruction) =>
      generate('Rewrite failed', () => send('POST', url('/turn/rewrite-action'), { action, instruction })),
    saveTurn: (turn, data) => mutate('Save failed', () => send('PUT', url(`/turn/${turn}`), data), `Turn ${turn} saved`),
    deleteTurns: turn => mutate('Delete failed', () => send('DELETE', url(`/turn/${turn}`)), `Deleted turn ${turn} and later`),
    updateArea: (areaId, updates) =>
      mutate('Area update failed', () => send('PUT', url(`/area/${encodeURIComponent(areaId)}`), updates), 'Area updated'),
    setInvitation: text => mutate('Save failed', () => send('PUT', url('/invitation'), { text }), 'Invitation updated'),
    setInvitationResponse: text =>
      mutate('Save failed', () => send('PUT', url('/invitation/response'), { text }), 'Invitation response updated'),
    deleteInvitationResponse: () =>
      mutate('Delete failed', () => send('DELETE', url('/invitation/response')), 'Invitation response deleted'),
    setOpeningNarration: text =>
      mutate('Save failed', () => send('PUT', url('/opening-narration'), { text }), 'Opening narration updated'),
    deleteOpeningNarration: () =>
      mutate('Delete failed', () => send('DELETE', url('/opening-narration')), 'Opening narration deleted'),
    renderTurn: async turn => {
      const result = await mutate('Render failed', () => send('POST', url(`/renders/turn-${turn}`)));
      if (result?.renderError) toast.error(result.renderError);
      else if (result) toast.success(`Turn ${turn} card rendered`);
      return result;
    },
    renderAll: async () => {
      const result = await mutate('Render failed', () => send('POST', url('/renders/generate-all')));
      if (result?.renderError) toast.error(result.renderError);
      else if (result) toast.success(`Rendered ${result.count} cards`);
      return result;
    }
  };
}
