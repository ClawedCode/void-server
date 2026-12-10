import { useMemo } from 'react';
import MapView from './mapview/MapView';
import { discoveredAreaIds, discoveredLevel } from '../lib/gameView';

/**
 * Map of the areas discovered up to `turn` (start area plus every area a turn ended in),
 * drawn from `map` (the game map at that turn) with the hero marked. Other MapView props
 * (onAreaSelect, selectedAreaId, onAreaOpen, compact, cellSize, ...) pass through.
 */
export default function ProgressiveMapView({ game, map, turn, playerAreaId, ...mapViewProps }) {
  const level = useMemo(() => discoveredLevel(map?.level, discoveredAreaIds(game, turn)), [game, map, turn]);

  if (!level || Object.keys(level.areas).length === 0) {
    return (
      <div className="flex items-center justify-center rounded border border-[var(--color-border)] p-6 text-sm text-[var(--color-text-secondary)]">
        No map discovered yet
      </div>
    );
  }

  return <MapView level={level} playerAreaId={playerAreaId} {...mapViewProps} />;
}
