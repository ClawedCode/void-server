import React from 'react';

// An adapter's state from GET /api/imagegen/adapters: off, ready, or unavailable (with the reason as a tooltip).
const HealthBadge = ({ adapter }) => {
  const testId = `imagegen-health-${adapter.id}`;
  if (!adapter.enabled) {
    return (
      <span className="badge badge-secondary" data-testid={testId}>
        Off
      </span>
    );
  }
  if (!adapter.health) return null;
  return adapter.health.ok ? (
    <span className="badge badge-success" title={adapter.health.detail} data-testid={testId}>
      Ready
    </span>
  ) : (
    <span className="badge badge-danger" title={adapter.health.error} data-testid={testId}>
      Unavailable
    </span>
  );
};

export default HealthBadge;
