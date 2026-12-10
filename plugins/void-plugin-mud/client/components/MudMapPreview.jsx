import { Maximize2 } from 'lucide-react';
import ProgressiveMapView from './ProgressiveMapView';

// Small map of what has been discovered (compact: no wheel or drag capture); Open shows the full map
export default function MudMapPreview({ game, map, turn, playerAreaId, onExpand }) {
  return (
    <div className="card space-y-2" data-testid="mud-map-preview">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-bold text-[var(--color-text-primary)]">Map</h3>
        <button type="button" onClick={onExpand} className="btn btn-secondary btn-sm flex items-center gap-1" data-testid="mud-map-expand">
          <Maximize2 className="w-3 h-3" /> Open
        </button>
      </div>
      <ProgressiveMapView game={game} map={map} turn={turn} playerAreaId={playerAreaId} cellSize={4} compact />
    </div>
  );
}
