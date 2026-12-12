import { ShieldOff, Trash2 } from 'lucide-react';

// Confirmation for blocking or deleting a peer; confirmAction is { type: 'block'|'delete', peer }
const ConfirmPeerActionModal = ({
  confirmAction,
  setConfirmAction,
  confirmBlockPeer,
  confirmDeletePeer,
}) => {
  if (!confirmAction) return null;

  return (
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50"
      onClick={() => setConfirmAction(null)}
    >
      <div
        className="bg-void-bg-secondary border border-void-border rounded-lg p-6 max-w-md w-full"
        onClick={e => e.stopPropagation()}
      >
        <h3 className="text-lg font-medium text-void-fg-primary mb-2">
          {confirmAction.type === 'block' ? 'Block Peer' : 'Delete Peer'}
        </h3>
        <p className="text-void-fg-muted mb-4">
          {confirmAction.type === 'block' ? (
            <>
              Are you sure you want to block <strong>{confirmAction.peer.serverId}</strong>? This
              will prevent communication with this peer.
            </>
          ) : (
            <>
              Are you sure you want to delete <strong>{confirmAction.peer.serverId}</strong>? This
              will remove this peer from your federation network.
            </>
          )}
        </p>
        <div className="flex justify-end gap-2">
          <button
            onClick={() => setConfirmAction(null)}
            className="px-4 py-2 text-sm bg-void-bg-tertiary hover:bg-void-bg-elevated rounded-lg border border-void-border transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={confirmAction.type === 'block' ? confirmBlockPeer : confirmDeletePeer}
            className={`px-4 py-2 text-sm text-on-primary rounded-lg transition-colors flex items-center gap-2 ${
              confirmAction.type === 'block'
                ? 'bg-warning hover:bg-warning/85'
                : 'bg-error hover:bg-error/85'
            }`}
          >
            {confirmAction.type === 'block' ? (
              <>
                <ShieldOff className="w-4 h-4" />
                Block
              </>
            ) : (
              <>
                <Trash2 className="w-4 h-4" />
                Delete
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ConfirmPeerActionModal;
