import { useId, useRef } from 'react';
import { Download, Link as LinkIcon, RotateCw } from 'lucide-react';
import { Modal } from '../ui';

// Install a plugin from a git repository URL
const InstallUrlModal = ({
  installUrl,
  setInstallUrl,
  installing,
  onClose,
  handleInstallFromUrl,
}) => {
  const id = useId();
  const inputRef = useRef(null);

  return (
    <Modal
      open
      onClose={onClose}
      title="Install Plugin from URL"
      icon={<LinkIcon className="w-5 h-5" />}
      initialFocusRef={inputRef}
      testId="install-url-modal"
      footer={
        <>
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
        </>
      }
    >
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
          ref={inputRef}
        />
        <p className="text-xs text-[var(--color-text-secondary)] mt-1">
          Enter the full URL to a git repository containing a void-server plugin
        </p>
      </div>
    </Modal>
  );
};

export default InstallUrlModal;
