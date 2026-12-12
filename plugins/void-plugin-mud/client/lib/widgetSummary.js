// What the MUD dashboard widget shows, from GET /games and GET /balance/runs (both newest first): the
// active world (the newest game still in progress, else the newest game) and the last play-through.
const list = value => (Array.isArray(value) ? value : []);

export const widgetSummary = ({ games, runs } = {}) => {
  const all = list(games);
  const game = all.find(g => g.outcome === 'incomplete') || all[0] || null;
  const latest = list(runs)[0] || null;
  return {
    world: game && {
      gameId: game.gameId,
      theme: game.theme,
      outcome: game.outcome,
      turns: game.turnCount ?? 0,
      inProgress: game.outcome === 'incomplete',
      at: game.generatedAt
    },
    run: latest && {
      id: latest.id,
      worldName: latest.world?.name || latest.world?.id || 'Unknown world',
      policy: latest.policy,
      outcome: latest.outcome,
      steps: latest.steps,
      stepsToCompletion: latest.stepsToCompletion ?? null,
      softlocks: list(latest.softlocks).length,
      at: latest.createdAt
    }
  };
};
