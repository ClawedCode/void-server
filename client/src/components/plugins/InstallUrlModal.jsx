import { useId } from 'react';
import { Download, Link as LinkIcon, RotateCw, X } from 'lucide-react';

// Install a plugin from a git repository URL
const InstallUrlModal = ({
  installUrl,
  setInstallUrl,
  installing,
  onClose,
  handleInstallFromUrl,
}) => {
  const id = useId();

  return (
    <div
      className="fixed inset-0 bg-black/80 z-[100] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-lg w-full max-w-lg"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-4 border-b border-[var(--color-border)]">
          <h2 className="text-lg font-semibold text-[var(--color-text-primary)] flex items-center gap-2">
            <LinkIcon className="w-5 h-5" />
            Install Plugin from URL
          </h2>
          <button
            onClick={onClose}
            className="p-2 text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <div className="form-group">
            <label htmlFor={id} className="form-label">
              Git Repository URL
            </label>
            <input
              id={id}
              type="url"
              value={installUrl}
              onChange={e => setInstallUrl(e.target.value)}
              placeholder="https://github.com/org/void-plugin-example.git"
              className="form-input"
              autoFocus
            />
            <p className="text-xs text-[var(--color-text-secondary)] mt-1">
              Enter the full URL to a git repository containing a void-server plugin
            </p>
          </div>
        </div>

        <div className="flex justify-end gap-3 p-4 border-t border-[var(--color-border)]">
          <button onClick={onClose} className="btn btn-secondary">
            Cancel
          </button>
          <button
            onClick={handleInstallFromUrl}
            disabled={!installUrl.trim() || installing === 'url'}
            className="btn btn-primary flex items-center gap-2"
          >
            {installing === 'url' ? (
              <>
                <RotateCw className="w-4 h-4 animate-spin" />
                Installing...
              </>
            ) : (
              <>
                <Download className="w-4 h-4" />
                Install Plugin
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};

export default InstallUrlModal;
