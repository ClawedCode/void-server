import { Download, Package } from 'lucide-react';
import NavIcon from '../NavIcon';
import { Spinner } from '../ui';

// Plugins from the manifest that are not installed yet
const AvailablePluginsTab = ({ availablePlugins, installing, handleInstall }) => (
  <div className="space-y-4">
    {availablePlugins.length === 0 ? (
      <div className="card text-center py-12">
        <Package className="w-12 h-12 mx-auto mb-4 text-[var(--color-text-secondary)]" />
        <p className="text-[var(--color-text-secondary)]">All plugins are installed</p>
        <p className="text-sm text-[var(--color-text-secondary)] mt-2">
          Or install a plugin from a custom URL using the button above
        </p>
      </div>
    ) : (
      availablePlugins.map(plugin => {
        return (
          <div
            key={plugin.name}
            className="card hover:border-[var(--color-primary)] transition-colors"
          >
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex flex-1 min-w-64 items-center gap-4">
                <div className="w-12 h-12 shrink-0 rounded-lg bg-[var(--color-background)] flex items-center justify-center">
                  <NavIcon name={plugin.icon} className="w-6 h-6 text-[var(--color-primary)]" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-semibold text-[var(--color-text-primary)]">
                    {plugin.name.replace('void-plugin-', '')}
                  </h3>
                  <p className="text-sm text-[var(--color-text-secondary)] mt-1 max-w-md">
                    {plugin.description}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 mt-2">
                    {plugin.category && (
                      <span className="badge badge-secondary">{plugin.category}</span>
                    )}
                    {plugin.author && (
                      <span className="text-xs text-[var(--color-text-secondary)]">
                        by {plugin.author}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <button
                onClick={() => handleInstall(plugin)}
                disabled={installing === plugin.name}
                className="btn btn-primary flex items-center gap-2"
              >
                {installing === plugin.name ? (
                  <>
                    <Spinner size={16} inline />
                    Installing...
                  </>
                ) : (
                  <>
                    <Download className="w-4 h-4" />
                    Install
                  </>
                )}
              </button>
            </div>
          </div>
        );
      })
    )}
  </div>
);

export default AvailablePluginsTab;
