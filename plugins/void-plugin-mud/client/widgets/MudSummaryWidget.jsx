import { Link } from 'react-router-dom';
import { FlaskConical, Swords } from 'lucide-react';
import { useVisibleRefetch } from '@void/hooks/useVisibleRefetch';
import { apiJson } from '@void/utils/api';
import { pluginApiPath } from '@void/utils/pluginApi';
import { Spinner } from '@void/components/ui';
import ThemeBadge from '../components/library/ThemeBadge';
import { OUTCOME_BADGE } from '../lib/worldLab';
import { widgetSummary } from '../lib/widgetSummary';

// Dashboard widget (manifest "widgets"): the active world and the last play-through, read from the
// plugin's own routes. The dashboard passes the loaded plugin, so links and API paths follow its mount path.

const GAME_BADGE = { victory: 'badge-success', death: 'badge-danger', incomplete: 'badge-secondary' };

const when = iso => (iso ? new Date(iso).toLocaleString() : '');

export default function MudSummaryWidget({ plugin }) {
  const base = plugin.mountPath;
  const apiPath = pluginApiPath(base);
  const { data, error, loading } = useVisibleRefetch(
    signal =>
      Promise.all([
        apiJson(`${apiPath}/games`, { signal }),
        apiJson(`${apiPath}/balance/runs`, { signal }),
      ]).then(([games, runs]) => widgetSummary({ games: games.games, runs: runs.runs })),
    { intervalMs: 60_000, deps: [base] }
  );

  if (loading && !data) return <Spinner label="Loading MUD summary" />;
  if (!data) {
    return (
      <p className="text-sm text-text-secondary" data-testid="mud-widget-error">
        MUD summary unavailable{error?.message ? `: ${error.message}` : ''}
      </p>
    );
  }

  const { world, run } = data;
  return (
    <div className="space-y-4 text-sm" data-testid="mud-widget">
      <div className="space-y-1" data-testid="mud-widget-world">
        <p className="text-xs uppercase tracking-wide text-text-tertiary flex items-center gap-1">
          <Swords className="w-3 h-3" aria-hidden="true" />
          {world?.inProgress === false ? 'Latest game' : 'Active world'}
        </p>
        {world ? (
          <Link
            to={`${base}/game/${encodeURIComponent(world.gameId)}`}
            className="flex flex-wrap items-center gap-2 text-text-primary hover:text-primary"
          >
            <ThemeBadge theme={world.theme} />
            <span className={`badge ${GAME_BADGE[world.outcome] || 'badge-secondary'}`}>{world.outcome}</span>
            <span>
              {world.turns} turn{world.turns === 1 ? '' : 's'}
            </span>
            <span className="text-xs text-text-tertiary">{when(world.at)}</span>
          </Link>
        ) : (
          <p className="text-text-secondary">
            No games yet. <Link to={base} className="text-primary hover:underline">Start one</Link>
          </p>
        )}
      </div>

      <div className="space-y-1" data-testid="mud-widget-run">
        <p className="text-xs uppercase tracking-wide text-text-tertiary flex items-center gap-1">
          <FlaskConical className="w-3 h-3" aria-hidden="true" />
          Last play-through
        </p>
        {run ? (
          <Link to={`${base}/world?tab=balance`} className="block space-y-1 text-text-primary hover:text-primary">
            <span className="flex flex-wrap items-center gap-2">
              <span className={`badge ${OUTCOME_BADGE[run.outcome] || 'badge-secondary'}`}>{run.outcome}</span>
              <span className="font-medium">{run.worldName}</span>
            </span>
            <span className="block text-xs text-text-secondary">
              {run.policy} · {run.stepsToCompletion ?? run.steps} steps
              {run.stepsToCompletion === null ? ' (not completed)' : ''} · {run.softlocks} softlock
              {run.softlocks === 1 ? '' : 's'} · {when(run.at)}
            </span>
          </Link>
        ) : (
          <p className="text-text-secondary">
            No play-throughs yet.{' '}
            <Link to={`${base}/world?tab=balance`} className="text-primary hover:underline">
              Run one in the world lab
            </Link>
          </p>
        )}
      </div>
    </div>
  );
}
