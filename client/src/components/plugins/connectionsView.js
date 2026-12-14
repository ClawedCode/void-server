// Plain view logic for the Plugins page Connections tab (no React, so unit tests can import it under Node).

export const shortName = name => String(name || '').replace(/^void-plugin-/, '');

const RUN_LABELS = {
  sent: { label: 'sent', className: 'badge-success' },
  empty: { label: 'nothing to add', className: 'badge-secondary' },
  timeout: { label: 'timed out', className: 'badge-warning' },
  error: { label: 'failed', className: 'badge-danger' },
  'over-budget': { label: 'over budget', className: 'badge-warning' },
  off: { label: 'off', className: 'badge-secondary' },
};

/** Badge text and class for a provider's last run (or a chat debug entry), with tokens and time when known */
export function runSummary(run) {
  if (!run) return { label: 'not run yet', className: 'badge-secondary', detail: '' };
  const known = RUN_LABELS[run.status] || { label: run.status, className: 'badge-secondary' };
  const parts = [];
  if (run.tokens) parts.push(`${run.tokens} tok`);
  if (run.truncated) parts.push('cut to fit');
  if (typeof run.durationMs === 'number') parts.push(`${run.durationMs} ms`);
  if (run.error) parts.push(run.error);
  return { ...known, detail: parts.join(' · ') };
}

/** Providers grouped by plugin, in name order: [{ plugin, inTree, allowed, providers }] */
export function groupProviders(providers = []) {
  const groups = new Map();
  for (const p of providers) {
    if (!groups.has(p.plugin)) {
      groups.set(p.plugin, {
        plugin: p.plugin,
        inTree: p.inTree,
        allowed: p.allowed,
        providers: [],
      });
    }
    groups.get(p.plugin).providers.push(p);
  }
  return [...groups.values()].sort((a, b) => a.plugin.localeCompare(b.plugin));
}

/** A bus link's state: live, waiting for a handler or listener, or broken (the other side does not declare it) */
export function linkState(link) {
  if (!link.declared) {
    return {
      label: link.kind === 'request' ? 'not provided' : 'not emitted',
      className: 'badge-danger',
      hint:
        link.kind === 'request'
          ? `${shortName(link.target)} is not loaded or does not provide ${link.name}`
          : `${shortName(link.source)} is not loaded or does not emit ${link.name}`,
    };
  }
  if (!link.live) {
    return {
      label: link.kind === 'request' ? 'no handler' : 'not listening',
      className: 'badge-warning',
      hint: 'Declared on both sides, but the plugin has not registered its code for it',
    };
  }
  return { label: 'live', className: 'badge-success', hint: '' };
}

/** "livecode → cards.render" for a request, "livecode.session-opened → discord" for an event */
export const linkLabel = link =>
  link.kind === 'request'
    ? `${shortName(link.source)} → ${shortName(link.target)}.${link.name}`
    : `${shortName(link.source)}.${link.name} → ${shortName(link.target)}`;

/** Counters as one line: "3 calls · 1 error (timeout)" */
export function linkCounters(link) {
  const noun = link.kind === 'request' ? 'call' : 'delivery';
  const plural = n => (n === 1 ? noun : noun === 'delivery' ? 'deliveries' : `${noun}s`);
  const parts = [`${link.calls} ${plural(link.calls)}`];
  if (link.errors)
    parts.push(
      `${link.errors} error${link.errors === 1 ? '' : 's'}${link.lastError ? ` (${link.lastError})` : ''}`
    );
  if (link.dropped) parts.push(`${link.dropped} dropped`);
  return parts.join(' · ');
}
