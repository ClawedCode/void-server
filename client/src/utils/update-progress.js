// Pure helpers for the update progress panel: reading the status that GET /api/version/update/status
// returns (written by scripts/update.js) and deciding when the page should reload.
import { createStorage } from './storage.js';

const FINAL_STATES = ['succeeded', 'refused', 'failed'];

export const isFinal = status => !!status && FINAL_STATES.includes(status.state);

// The status belongs to the run this page started (or any run when no id is known yet).
export const isRun = (status, id) => !!status && (!id || status.id === id);

export const shortCommit = commit => (commit ? String(commit).slice(0, 7) : '');

// "v0.18.0 (abc1234)" or "" when unknown.
export const describeVersion = side => {
  if (!side?.version && !side?.commit) return '';
  const version = side.version ? `v${side.version}` : '';
  const commit = shortCommit(side.commit);
  return commit ? `${version} (${commit})`.trim() : version;
};

// One heading for the panel.
export const headline = status => {
  if (!status) return 'Starting update…';
  if (status.state === 'succeeded') {
    return status.result?.outcome === 'up-to-date' ? 'Already up to date' : 'Update complete';
  }
  if (status.state === 'refused') {
    return status.result?.manualUpdateRequired ? 'Manual update required' : 'Update refused';
  }
  if (status.state === 'failed') return 'Update failed';
  const step = status.steps?.find(s => s.id === status.currentStep);
  return step ? `${step.label}…` : 'Starting update…';
};

/**
 * Whether to reload the page: the run succeeded with an update, the server now reports a version other
 * than the one the run started from, and this run has not reloaded the page already.
 */
export const shouldReload = ({ status, serverVersion, reloadedId }) =>
  status?.state === 'succeeded' &&
  status.result?.outcome === 'updated' &&
  !!serverVersion &&
  serverVersion !== status.from?.version &&
  reloadedId !== status.id;

const RELOAD_KEY = 'void:update-reloaded';

// The id of the run this tab already reloaded for (sessionStorage; null when unknown or unavailable).
const areaOf = storage => createStorage(() => storage ?? globalThis.sessionStorage).raw;

export const reloadedRun = storage => areaOf(storage).get(RELOAD_KEY);

export const markReloaded = (id, storage) => areaOf(storage).set(RELOAD_KEY, id);
