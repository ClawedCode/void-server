// Pure helpers for the system health card (GET /api/system/health). Theme classes only.

const STATUS_VIEW = {
  ok: { label: 'OK', text: 'text-success', bg: 'bg-success/10' },
  warn: { label: 'Warning', text: 'text-warning', bg: 'bg-warning/10' },
  fail: { label: 'Failing', text: 'text-error', bg: 'bg-error/10' },
  // A subsystem whose optional feature is turned off (Settings › Features): neither healthy nor failing
  disabled: { label: 'Disabled', text: 'text-text-tertiary', bg: 'bg-surface-raised' },
};

// Unknown statuses render as failing so they are never mistaken for healthy.
export const statusView = status => STATUS_VIEW[status] || STATUS_VIEW.fail;

// Dismissed warnings and disabled subsystems are counted on their own.
export const countByStatus = (subsystems = []) =>
  (subsystems || []).reduce(
    (counts, s) => {
      if (s.status === 'warn' && s.dismissed) counts.dismissed += 1;
      else if (counts[s.status] !== undefined) counts[s.status] += 1;
      else counts.fail += 1;
      return counts;
    },
    { ok: 0, warn: 0, fail: 0, dismissed: 0, disabled: 0 }
  );

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export const summaryText = report => {
  const subsystems = report?.subsystems || [];
  if (!subsystems.length) return 'No subsystems reported';
  const { warn, fail, dismissed, disabled } = countByStatus(subsystems);
  const off = disabled ? `${disabled} disabled` : null;
  if (!warn && !fail && !dismissed) {
    return [`All ${subsystems.length - disabled} subsystems OK`, off].filter(Boolean).join(', ');
  }
  return [
    fail && `${fail} failing`,
    warn && plural(warn, 'warning'),
    dismissed && `${dismissed} dismissed`,
    off,
  ]
    .filter(Boolean)
    .join(', ');
};

export const versionLabel = version => {
  if (!version?.version) return '';
  return [
    `v${version.version}`,
    version.shortCommit && `· ${version.shortCommit}`,
    version.branch && `(${version.branch})`,
  ]
    .filter(Boolean)
    .join(' ');
};

export const dismissPath = id => `/api/system/health/dismiss/${encodeURIComponent(id)}`;

export const methodsLabel = (methods = []) => (methods.includes('*') ? 'ANY' : methods.join(', '));
