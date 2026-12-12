// Pure helpers of the Devtools page (no React), tested with node:test.

const INDEX_STATES = { A: 'added', D: 'deleted', R: 'renamed', C: 'copied', M: 'modified', T: 'type changed' };

// One word for a git status entry: untracked, conflicted, or what changed (index first, then the worktree)
export const fileState = file => {
  if (file.kind === 'untracked') return 'untracked';
  if (file.kind === 'conflicted') return 'conflicted';
  if (file.kind === 'renamed') return 'renamed';
  const code = file.index !== '.' ? file.index : file.worktree;
  return INDEX_STATES[code] || 'changed';
};

export const stageablePaths = files => files.filter(f => f.unstaged).map(f => f.path);
export const unstageablePaths = files => files.filter(f => f.staged).map(f => f.path);

// The processes matching the query (name, pid or command), the server and its relatives first, then by CPU
export const filterProcesses = (processes, query) => {
  const q = query.trim().toLowerCase();
  const matching = q
    ? processes.filter(
        p =>
          String(p.pid) === q ||
          p.name.toLowerCase().includes(q) ||
          p.command.toLowerCase().includes(q)
      )
    : processes;
  return [...matching].sort((a, b) => Number(Boolean(b.role)) - Number(Boolean(a.role)) || b.cpu - a.cpu);
};

export const ROLE_LABELS = {
  server: 'void-server',
  'pm2-daemon': 'PM2 daemon',
  'server-parent': 'started void-server',
  'server-child': 'child of void-server',
};

export const SESSION_BADGES = {
  running: 'badge-info',
  done: 'badge-success',
  failed: 'badge-danger',
  timeout: 'badge-warning',
  cancelled: 'badge-secondary',
  interrupted: 'badge-warning',
};
