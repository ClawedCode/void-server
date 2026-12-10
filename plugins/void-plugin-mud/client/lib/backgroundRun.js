/**
 * Background (auto-play) run bookkeeping for useMudGame, kept pure so it can be tested.
 * `run` is the id of the game whose background run the hook is waiting on, or null.
 */

// Progress stages after which the game on disk has changed
export const CHANGED_STAGES = new Set(['turn-saved', 'complete', 'stopped', 'failed', 'updated', 'turns-deleted']);
// Stages that end a background run
export const END_STAGES = new Set(['stopped', 'failed', 'complete']);

/**
 * What a mud:game:progress event means for the hook:
 * - endsRun: the background run (whichever game it is on) is over
 * - viewed: the event is about the game on screen (its stage is shown)
 * - reload: the game on screen changed on disk
 */
export const progressEffect = (run, viewedId, { gameId, stage }) => {
  const endsRun = run !== null && run === gameId && END_STAGES.has(stage);
  const viewed = gameId === viewedId;
  return { endsRun, viewed, reload: viewed && !endsRun && CHANGED_STAGES.has(stage) };
};

/**
 * Whether a re-fetch of the run's game (GET /games/:id, which carries `busy`) shows the run is over,
 * e.g. after a missed end event. data: the game, null when it no longer exists, undefined when unknown.
 */
export const runOverAfterFetch = (run, data) =>
  run !== null && (data === null || (data?.metadata?.gameId === run && data.busy === false));

// Error to show for a run whose end event arrived: the game's lastError (or a default) when it failed
export const runFailure = (stage, data) =>
  stage === 'failed' ? data?.metadata?.lastError || 'Generation failed' : null;
