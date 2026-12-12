// Coloured pill for a trust level, health or connection state
const StatusBadge = ({ status, label }) => {
  const config = {
    connected: { color: 'text-success', bg: 'bg-success/10' },
    healthy: { color: 'text-success', bg: 'bg-success/10' },
    seen: { color: 'text-warning', bg: 'bg-warning/10' },
    verified: { color: 'text-info', bg: 'bg-info/10' },
    trusted: { color: 'text-highlight', bg: 'bg-highlight/10' },
    unknown: { color: 'text-text-secondary', bg: 'bg-text-secondary/10' },
    blocked: { color: 'text-error', bg: 'bg-error/10' },
    offline: { color: 'text-error', bg: 'bg-error/10' },
  };
  const { color, bg } = config[status] || config.unknown;

  return (
    <span className={`px-2 py-0.5 rounded text-xs font-medium ${color} ${bg}`}>
      {label || status}
    </span>
  );
};

export default StatusBadge;
