import { ArrowUpCircle, Box, Settings, ToggleLeft, ToggleRight, Trash2 } from 'lucide-react';
import NavIcon from '../NavIcon';
import { Spinner } from '../ui';

// Installed plugins with enable toggle, update, configure and uninstall actions
const InstalledPluginsTab = ({
  installedPlugins,
  pluginUpdates,
  togglingPlugin,
  updatingPlugin,
  setActiveTab,
  handleToggle,
  handlePluginUpdate,
  openEditModal,
  handleUninstall,
}) => (
  <div data-testid="plugins" className="space-y-4">
    {installedPlugins.length === 0 ? (
      <div className="card text-center py-12">
        <Box className="w-12 h-12 mx-auto mb-4 text-[var(--color-text-secondary)]" />
        <p className="text-[var(--color-text-secondary)]">No plugins installed</p>
        <button onClick={() => setActiveTab('available')} className="btn btn-secondary mt-4">
          Browse Available Plugins
        </button>
      </div>
    ) : (
      installedPlugins.map(plugin => {
        const isDisabled = plugin.enabled === false;

        return (
          <div
            key={plugin.name}
            data-testid={`plugin-${plugin.name}`}
            className={`card ${isDisabled ? 'opacity-60' : ''}`}
          >
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex flex-1 min-w-64 items-center gap-4">
                <div
                  className={`w-12 h-12 shrink-0 rounded-lg flex items-center justify-center ${
                    isDisabled ? 'bg-[var(--color-border)]' : 'bg-[var(--color-background)]'
                  }`}
                >
                  <NavIcon
                    name={plugin.navConfig?.navIcon}
                    className={`w-6 h-6 ${
                      isDisabled
                        ? 'text-[var(--color-text-secondary)]'
                        : 'text-[var(--color-primary)]'
                    }`}
                  />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-semibold text-[var(--color-text-primary)]">
                      {plugin.navConfig?.navTitle || plugin.name.replace('void-plugin-', '')}
                    </h3>
                    <span className="badge badge-secondary text-xs font-mono">
                      v{plugin.version || '?'}
                    </span>
                    {pluginUpdates[plugin.name] && (
                      <span className="badge bg-[var(--color-primary)]/20 text-[var(--color-primary)] text-xs flex items-center gap-1">
                        <ArrowUpCircle className="w-3 h-3" />v
                        {pluginUpdates[plugin.name].latestVersion} available
                      </span>
                    )}
                    <span className={`badge ${isDisabled ? 'badge-secondary' : 'badge-success'}`}>
                      {isDisabled ? 'disabled' : 'enabled'}
                    </span>
                    {plugin.loaded && <span className="badge badge-info">loaded</span>}
                    {plugin.builtIn && (
                      <span className="badge badge-primary text-xs">built-in</span>
                    )}
                    {plugin.capabilities?.map(capability => (
                      <span
                        key={capability}
                        data-testid={`plugin-capability-${plugin.name}-${capability}`}
                        className="badge badge-secondary text-xs font-mono"
                      >
                        {capability}
                      </span>
                    ))}
                  </div>
                  <p className="text-sm text-[var(--color-text-secondary)] mt-1">
                    Mount:{' '}
                    <code className="text-[var(--color-primary)] break-all">
                      {plugin.mountPath}
                    </code>
                  </p>
                  {plugin.description && (
                    <p className="text-sm text-[var(--color-text-secondary)] mt-1 max-w-md">
                      {plugin.description}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* Enable/Disable Toggle */}
                <button
                  data-testid={`plugin-toggle-${plugin.name}`}
                  role="switch"
                  aria-checked={!isDisabled}
                  onClick={() => handleToggle(plugin)}
                  disabled={togglingPlugin === plugin.name}
                  className={`touch-target p-2 rounded-lg transition-colors ${
                    isDisabled
                      ? 'text-[var(--color-text-secondary)] hover:text-success'
                      : 'text-success hover:text-[var(--color-text-secondary)]'
                  }`}
                  title={isDisabled ? 'Enable' : 'Disable'}
                >
                  {togglingPlugin === plugin.name ? (
                    <Spinner size={20} inline />
                  ) : isDisabled ? (
                    <ToggleLeft className="w-5 h-5" />
                  ) : (
                    <ToggleRight className="w-5 h-5" />
                  )}
                </button>

                {/* Update - show if update available */}
                {pluginUpdates[plugin.name] && (
                  <button
                    onClick={() => handlePluginUpdate(plugin)}
                    disabled={updatingPlugin === plugin.name}
                    className="btn btn-primary flex items-center gap-2"
                  >
                    {updatingPlugin === plugin.name ? (
                      <>
                        <Spinner size={16} inline />
                        Updating...
                      </>
                    ) : (
                      <>
                        <ArrowUpCircle className="w-4 h-4" />
                        Update
                      </>
                    )}
                  </button>
                )}

                {/* Configure */}
                <button
                  onClick={() => openEditModal(plugin)}
                  className="btn btn-secondary flex items-center gap-2"
                >
                  <Settings className="w-4 h-4" />
                  Configure
                </button>

                {/* Uninstall - hidden for built-in plugins */}
                {!plugin.builtIn && (
                  <button
                    onClick={() => handleUninstall(plugin)}
                    className="touch-target p-2 text-[var(--color-text-secondary)] hover:text-error transition-colors"
                    title="Uninstall"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })
    )}
  </div>
);

export default InstalledPluginsTab;
