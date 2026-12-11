import React, { useContext } from 'react';
import WebSocketContext from '../../contexts/WebSocketContext';

const STATES = {
  connected: { label: 'Connected', badge: 'badge-success', dot: 'bg-success animate-pulse' },
  connecting: { label: 'Connecting...', badge: 'badge-warning', dot: 'bg-warning animate-pulse' },
  disconnected: { label: 'Offline', badge: 'badge-danger', dot: 'bg-error' },
};

// Socket.IO connection badge. Reads the WebSocketProvider's state unless `status` is passed.
function ConnectionStatus({
  status,
  showLabel = true,
  className = '',
  testId = 'connection-status',
}) {
  const context = useContext(WebSocketContext);
  const state = status ?? context?.connectionStatus ?? 'disconnected';
  const view = STATES[state] || STATES.disconnected;
  return (
    <div
      role="status"
      aria-live="polite"
      className={`badge ${view.badge} ${className}`}
      title={view.label}
      data-testid={testId}
      data-status={state}
    >
      <span aria-hidden="true" className={`w-2 h-2 rounded-full ${view.dot}`} />
      <span className={showLabel ? 'text-sm' : 'sr-only'}>{view.label}</span>
    </div>
  );
}

export default ConnectionStatus;
