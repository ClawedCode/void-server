import { AlertTriangle, Hammer, RotateCw } from 'lucide-react';
import { Spinner } from '../ui';

// Client-rebuild progress, or the restart prompt once changes are waiting for a restart
const PluginStatusBanners = ({ rebuilding, pendingChanges, restarting, handleRestart }) => (
  <>
    {/* Rebuilding Banner (Docker auto-rebuild) */}
    {rebuilding && (
      <div className="mb-4 p-4 bg-info/10 border border-info rounded-lg flex items-center gap-3">
        <Hammer className="w-5 h-5 text-info animate-pulse" />
        <div>
          <p className="font-medium text-info">Rebuilding Client Bundle</p>
          <p className="text-sm text-[var(--color-text-secondary)]">
            Building plugin "{rebuilding}" into the client... This may take a minute.
          </p>
        </div>
        <Spinner size={20} inline className="text-info ml-auto" />
      </div>
    )}

    {/* Restart Required Banner */}
    {pendingChanges.length > 0 && !rebuilding && (
      <div className="mb-4 p-4 bg-warning/10 border border-warning rounded-lg flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <AlertTriangle className="w-5 h-5 text-warning" />
          <div>
            <p className="font-medium text-warning">Restart Required</p>
            <p className="text-sm text-[var(--color-text-secondary)]">
              {pendingChanges.length} change(s) will take effect after restart
            </p>
          </div>
        </div>
        <button
          onClick={handleRestart}
          disabled={restarting}
          className="btn btn-primary flex items-center gap-2"
        >
          <RotateCw className={`w-4 h-4 ${restarting ? 'animate-spin' : ''}`} />
          {restarting ? 'Restarting...' : 'Restart Now'}
        </button>
      </div>
    )}
  </>
);

export default PluginStatusBanners;
