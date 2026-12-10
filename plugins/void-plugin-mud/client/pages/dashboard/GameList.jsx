import { useState } from 'react';
import { Swords, Trash2 } from 'lucide-react';
import ThemeBadge from '../../components/library/ThemeBadge';

const OUTCOME_BADGE = { victory: 'badge-success', death: 'badge-danger', incomplete: 'badge-secondary' };

const GameRow = ({ game, nameOf, onOpen, onDelete }) => {
  const [confirming, setConfirming] = useState(false);
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 p-4" data-testid={`mud-game-${game.gameId}`}>
      <button type="button" onClick={() => onOpen(game.gameId)} className="min-w-0 flex-1 space-y-1 text-left">
        <div className="flex flex-wrap items-center gap-2">
          <ThemeBadge theme={game.theme} />
          <span className={`badge ${OUTCOME_BADGE[game.outcome] || 'badge-secondary'}`}>{game.outcome}</span>
          <span className="font-mono text-xs text-[var(--color-text-secondary)]">{new Date(game.generatedAt).toLocaleString()}</span>
        </div>
        <div className="text-sm text-[var(--color-text-primary)]">
          {nameOf(game.hostPlayerId)} hosting {nameOf(game.playerPlayerId)} · {game.turnCount} turns
        </div>
        {game.lastError && <div className="truncate text-xs text-[var(--color-warning)]">{game.lastError}</div>}
      </button>
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => onOpen(game.gameId)} className="btn btn-secondary">Open</button>
        {confirming ? (
          <>
            <button type="button" onClick={() => onDelete(game.gameId)} className="btn btn-danger">Delete game</button>
            <button type="button" onClick={() => setConfirming(false)} className="btn btn-secondary">Cancel</button>
          </>
        ) : (
          <button type="button" onClick={() => setConfirming(true)} aria-label={`Delete ${game.gameId}`} className="btn btn-secondary text-[var(--color-error)]">
            <Trash2 className="w-4 h-4" />
          </button>
        )}
      </div>
    </li>
  );
};

// Games newest first, with their players, turn count and outcome
export default function GameList({ games, loading, nameOf, onOpen, onDelete }) {
  return (
    <div className="card p-0" data-testid="mud-game-list">
      <div className="border-b border-[var(--color-border)] p-4">
        <h2 className="font-mono text-[var(--color-primary)]">Games ({games.length})</h2>
      </div>
      {loading && <p className="p-4 text-[var(--color-text-secondary)]">Loading games...</p>}
      {!loading && games.length === 0 && (
        <div className="p-8 text-center text-[var(--color-text-secondary)]">
          <Swords className="mx-auto mb-3 w-10 h-10 opacity-50" />
          <p>No games yet</p>
        </div>
      )}
      <ul className="divide-y divide-[var(--color-border)]">
        {games.map(game => <GameRow key={game.gameId} game={game} nameOf={nameOf} onOpen={onOpen} onDelete={onDelete} />)}
      </ul>
    </div>
  );
}
