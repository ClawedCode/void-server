// Pure helpers for the Discord page (unit-tested in tests/client-view.test.js).

export const API = '/api/discord';

const FAILURES = {
  auth_failed: 'Discord refused the bot token. Replace it with a valid token from the Developer Portal.',
  disallowed_intents:
    'Turn on the Message Content intent for the bot in the Developer Portal, then save the token again.',
  invalid_intents: 'Discord rejected the requested intents.',
  websocket_unavailable: 'This Node.js has no built-in WebSocket; run void-server on Node 22 or newer.',
};

/** { label, tone: success|info|warning|error, hint } for the connection badge. */
export const connectionView = connection => {
  if (!connection) return { label: 'Loading', tone: 'info', hint: '' };
  const { state, code, user } = connection;
  if (state === 'connected') {
    return { label: `Connected as ${user?.name || 'the bot'}`, tone: 'success', hint: '' };
  }
  if (state === 'connecting' || state === 'reconnecting') {
    return { label: state === 'connecting' ? 'Connecting' : 'Reconnecting', tone: 'info', hint: '' };
  }
  if (state === 'stopped') {
    return {
      label: 'Disconnected: worker not running',
      tone: 'error',
      hint: 'The plugin worker is stopped. Check Settings › Features (Plugin workers) and the worker status below.',
    };
  }
  if (code === 'no_token') {
    return {
      label: 'Disconnected: no bot token',
      tone: 'warning',
      hint: 'Nothing connects to Discord until you set a bot token below.',
    };
  }
  if (code === 'disabled') {
    return {
      label: 'Disconnected: bot is off',
      tone: 'warning',
      hint: 'Turn the bot on below. It sees nothing until it is on and has a channel allowlist.',
    };
  }
  if (state === 'failed') {
    return {
      label: 'Connection failed',
      tone: 'error',
      hint: FAILURES[code] || `Discord closed the connection (${code}).`,
    };
  }
  return { label: 'Disconnected', tone: 'warning', hint: '' };
};

export const workerView = worker => {
  if (!worker || worker.state === 'stopped') return { label: 'Worker stopped', tone: 'warning' };
  if (worker.state === 'crashed') {
    const tail = worker.gaveUp
      ? `, gave up after ${worker.restarts} restart${worker.restarts === 1 ? '' : 's'}`
      : ', restarting';
    return { label: `Worker crashed (${worker.lastErrorCode || 'error'})${tail}`, tone: 'error' };
  }
  return { label: `Worker ${worker.state}`, tone: worker.state === 'running' ? 'success' : 'info' };
};

const SNOWFLAKE = /^\d{17,20}$/;

/** Unique Discord ids from text (one per line or comma separated) and the entries that are not ids. */
export const parseIdList = text => {
  const entries = String(text || '')
    .split(/[\n,]/)
    .map(s => s.trim())
    .filter(Boolean);
  return {
    ids: [...new Set(entries.filter(e => SNOWFLAKE.test(e)))],
    invalid: entries.filter(e => !SNOWFLAKE.test(e)),
  };
};

const CODE_LABELS = {
  seen: 'Seen (not addressed)',
  'reply.sent': 'Reply sent',
  'reply.dry-run': 'Reply (dry run)',
  'unprompted.sent': 'Unprompted message sent',
  'unprompted.dry-run': 'Unprompted message (dry run)',
  'unprompted.quiet': 'Unprompted: chose silence',
  'guard.in.injection': 'Injection signals in the message',
  'guard.in.deny': 'Guardian blocked the message',
  'guard.in.unparseable': 'Guardian answer unreadable (silence)',
  'guard.in.error': 'Guardian unavailable (silence)',
  'guard.out.deny': 'Guardian blocked the draft',
  'guard.out.unparseable': 'Guardian answer on draft unreadable (silence)',
  'guard.out.error': 'Guardian unavailable for draft (silence)',
  'policy.withheld': 'Output policy withheld the draft',
  'draft.empty': 'Empty draft (silence)',
  'draft.error': 'Draft failed',
  'skip.rate-limited': 'Rate limited',
  'skip.guarded-cooldown': 'Guarded person, cooling down',
  'spam.blocked': 'Repeated spam, fingerprint blocked',
  'drop.blocked-text': 'Blocked fingerprint',
  'send.error': 'Send failed',
};

export const describeCode = code => CODE_LABELS[code] || code;

export const codeTone = code => {
  if (/^(reply|unprompted)\.(sent|dry-run)$/.test(code)) return 'badge-success';
  if (/^(guard|policy|spam|drop)\./.test(code) || code === 'send.error') return 'badge-danger';
  if (/^(skip|draft)\./.test(code) || code === 'unprompted.quiet') return 'badge-warning';
  return 'badge-secondary';
};

export const formatWhen = value => {
  if (value === null || value === undefined || value === '') return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
};

export const ARCHIVE_FILTERS = [
  { value: '', label: 'All events' },
  { value: 'reply.', label: 'Replies' },
  { value: 'unprompted.', label: 'Unprompted' },
  { value: 'guard.', label: 'Guardian' },
  { value: 'policy.', label: 'Output policy' },
  { value: 'spam.', label: 'Spam' },
  { value: 'skip.', label: 'Skipped' },
  { value: 'seen', label: 'Seen' },
];
