/**
 * Prompt History
 * Version history for prompt templates and variables.
 *
 * Every save writes a snapshot to data/prompts/history/<kind>/<id>/<timestamp>.json (atomically).
 * At most MAX_VERSIONS are kept per item; the oldest are pruned. The first save of an item that has
 * no history yet also keeps the state it replaced (reason "baseline"), so that state can be restored.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { dataPath } = require('../utils/data-dir');
const { writeJsonAtomicSync, readJsonSync } = require('../lib/atomic-json');
const { isSafeId, resolveInside } = require('../lib/safe-path');
const { hashItem, KINDS } = require('../lib/prompt-defaults');
const { lineDiff } = require('../lib/line-diff');

const HISTORY_ROOT = dataPath('prompts', 'history');
const MAX_VERSIONS = 50;
// Version ids are the snapshot's timestamp with ":" and "." made file-name safe.
const VERSION_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;
// The field holding each kind's main text, shown as plain lines in diffs.
const BODY_FIELD = { templates: 'template', variables: 'content' };

const versionFromMs = (ms) => new Date(ms).toISOString().replace(/[:.]/g, '-');
const msFromVersion = (version) => Date.parse(version.replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, 'T$1:$2:$3.$4Z'));

function assertKind(kind) {
  if (!KINDS.includes(kind)) throw new Error(`Unknown prompt history kind "${kind}"`);
}

// Ids are user-chosen; one that is not a safe file name gets a stable hashed directory name instead.
function itemDir(kind, id) {
  assertKind(kind);
  const name = isSafeId(id, 120) ? id : `id-${crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, 32)}`;
  return resolveInside(HISTORY_ROOT, kind, name);
}

// Version ids, oldest first.
function versionIds(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.json') && VERSION_PATTERN.test(f.slice(0, -5)))
    .map(f => f.slice(0, -5))
    .sort();
}

function writeSnapshot(kind, id, dir, item, meta) {
  const last = versionIds(dir).at(-1);
  // Strictly increasing, so two saves in the same millisecond keep their order.
  const ms = Math.max(Date.now(), last ? msFromVersion(last) + 1 : 0);
  const version = versionFromMs(ms);
  const snapshot = {
    version,
    kind,
    id,
    savedAt: new Date(ms).toISOString(),
    ...meta,
    hash: hashItem(item),
    item
  };
  writeJsonAtomicSync(path.join(dir, `${version}.json`), snapshot);
  return snapshot;
}

function pruneVersions(kind, id, max = MAX_VERSIONS) {
  const dir = itemDir(kind, id);
  const ids = versionIds(dir);
  const extra = ids.slice(0, Math.max(0, ids.length - max));
  for (const version of extra) fs.rmSync(path.join(dir, `${version}.json`), { force: true });
  return extra.length;
}

const summary = ({ item, ...meta }) => meta;

/**
 * Record a saved item. options: reason (create, update, reset, revert, default-upgrade),
 * previous (the item before this save, kept as a baseline when there is no history yet),
 * revertedFrom (version id). Returns the new version's summary.
 */
function recordVersion(kind, id, item, { reason = 'update', previous, revertedFrom } = {}) {
  const dir = itemDir(kind, id);
  if (previous && versionIds(dir).length === 0) writeSnapshot(kind, id, dir, previous, { reason: 'baseline' });
  const snapshot = writeSnapshot(kind, id, dir, item, { reason, ...(revertedFrom && { revertedFrom }) });
  pruneVersions(kind, id);
  return summary(snapshot);
}

/** Version summaries (no item), newest first. */
function listVersions(kind, id) {
  const dir = itemDir(kind, id);
  return versionIds(dir).reverse().map(version => summary(readJsonSync(path.join(dir, `${version}.json`))));
}

/** A full snapshot, or null when the version id is malformed or unknown. */
function getVersion(kind, id, version) {
  if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) return null;
  const file = path.join(itemDir(kind, id), `${version}.json`);
  return fs.existsSync(file) ? readJsonSync(file) : null;
}

/**
 * An item as text for diffing: one "field: value" line per field (timestamps left out), then the
 * main text (template or content) as its own lines.
 */
function itemToText(kind, item) {
  const body = BODY_FIELD[kind];
  const fields = Object.keys(item || {})
    .filter(key => key !== body && key !== 'createdAt' && key !== 'updatedAt')
    .sort()
    .map(key => `${key}: ${JSON.stringify(item[key])}`);
  return [...fields, `----- ${body} -----`, String(item?.[body] ?? '')].join('\n');
}

/**
 * Line diff between two versions. Either side may be "current", which diffs against currentItem.
 * Returns { from, to, lines } or null when a version is unknown.
 */
function diffVersions(kind, id, from, to, currentItem) {
  const resolve = (v) => (v === 'current' ? currentItem || null : getVersion(kind, id, v)?.item || null);
  const fromItem = resolve(from);
  const toItem = resolve(to);
  if (!fromItem || !toItem) return null;
  return { from, to, lines: lineDiff(itemToText(kind, fromItem), itemToText(kind, toItem)) };
}

module.exports = {
  recordVersion,
  listVersions,
  getVersion,
  diffVersions
};
