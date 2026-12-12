import { Trash2 } from 'lucide-react';

// Confirmation before uninstalling a plugin
const UninstallPluginModal = ({ plugin, onClose, handleUninstall }) => (
  <div
    className="fixed inset-0 bg-black/80 z-[100] flex items-center justify-center p-4"
    onClick={onClose}
  >
    <div
      className="bg-[var(--color-surface)] border border-error rounded-lg w-full max-w-sm"
      onClick={e => e.stopPropagation()}
    >
      <div className="p-6 text-center">
        <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-error/10 flex items-center justify-center">
          <Trash2 className="w-8 h-8 text-error" />
        </div>
        <h2 className="text-xl font-semibold text-[var(--color-text-primary)] mb-2">
          Uninstall {plugin.navConfig?.navTitle || plugin.name}?
        </h2>
        <p className="text-[var(--color-text-secondary)] mb-6">
          This will remove the plugin and require a server restart.
        </p>
        <div className="flex gap-3">
          <button onClick={onClose} className="flex-1 btn btn-secondary">
            Cancel
          </button>
          <button
            onClick={() => handleUninstall(plugin)}
            className="flex-1 btn bg-error hover:bg-error/85 text-on-primary flex items-center justify-center gap-2"
          >
            <Trash2 className="w-4 h-4" />
            Uninstall
          </button>
        </div>
      </div>
    </div>
  </div>
);

export default UninstallPluginModal;
