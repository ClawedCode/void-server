/**
 * Append-only store for plugin statements (ADR 0023): one object file per CID, written once and never rewritten,
 * and a JSON-lines log of where each one came from. A statement that arrives from a second source adds a log
 * line, never a second file. Nothing here deletes a statement: a retraction is a new statement.
 *
 *   data/federation/plugin-statements/objects/<cid>.json   the canonical bytes
 *   data/federation/plugin-statements/log.jsonl            { at, event: "created" | "received", cid, origin }
 *
 * origin is "own" (signed on this server) or "peer:<server id>". Every object is verified before it is
 * written; on load an object is only checked against its CID (it was verified when it was written).
 */
const fs = require('fs');
const path = require('path');
const { writeFileAtomic, withLock } = require('../../../lib/atomic-json');
const { dataPath } = require('../../../utils/data-dir');
const { cidOf } = require('../../federation/records/record-format');
const { verifyStatement } = require('./statement-format');

const OWN = 'own';
const PEER_ORIGIN = /^peer:[A-Za-z0-9_.:-]{1,200}$/;
// Statements held at most; past it, statements from peers are refused (own ones are always kept)
const MAX_HELD = 5000;

const validOrigin = (origin) => origin === OWN || (typeof origin === 'string' && PEER_ORIGIN.test(origin));

const safeParse = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

const createStatementStore = ({ dir = dataPath('federation', 'plugin-statements'), now = () => new Date(), maxHeld = MAX_HELD } = {}) => {
  const objectsDir = path.join(dir, 'objects');
  const logFile = path.join(dir, 'log.jsonl');
  const objectFile = (cid) => path.join(objectsDir, `${cid}.json`);
  const LOCK = `plugin-statements:${path.resolve(dir)}`;

  // cid -> { cid, statement, origins: Set, at }
  const held = new Map();
  let loading = null;

  const readObject = async (cid) => {
    const bytes = await fs.promises.readFile(objectFile(cid)).catch(() => null);
    if (!bytes || cidOf(bytes) !== cid) return null;
    const statement = safeParse(bytes.toString('utf-8'));
    return statement && typeof statement === 'object' ? statement : null;
  };

  const load = () => {
    loading ||= (async () => {
      await fs.promises.mkdir(objectsDir, { recursive: true, mode: 0o700 });
      const text = await fs.promises.readFile(logFile, 'utf8').catch((err) => (err.code === 'ENOENT' ? '' : Promise.reject(err)));
      held.clear();
      for (const line of text.split('\n')) {
        const entry = line ? safeParse(line) : null;
        if (!entry || typeof entry.cid !== 'string' || !validOrigin(entry.origin)) continue;
        const known = held.get(entry.cid);
        if (known) {
          known.origins.add(entry.origin);
          continue;
        }
        const statement = await readObject(entry.cid);
        if (statement) held.set(entry.cid, { cid: entry.cid, statement, origins: new Set([entry.origin]), at: entry.at });
      }
    })().catch((err) => {
      loading = null;
      throw err;
    });
    return loading;
  };

  const appendLine = (line) => fs.promises.appendFile(logFile, `${JSON.stringify(line)}\n`, { mode: 0o600 });

  /**
   * Verify and keep a statement's bytes from `origin`. Resolves { cid, statement, added, newOrigin }, or
   * { error } when the bytes do not verify or the store is full.
   */
  const put = (bytes, origin) => withLock(LOCK, async () => {
    if (!validOrigin(origin)) throw new Error('Invalid statement origin');
    await load();
    const verified = verifyStatement(bytes);
    if (!verified.ok) return { error: verified.error };
    const { cid, statement } = verified;
    const known = held.get(cid);
    if (known?.origins.has(origin)) return { cid, statement, added: false, newOrigin: false };
    if (!known && origin !== OWN && held.size >= maxHeld) return { error: `The store holds ${maxHeld} statements, the most it keeps` };

    const at = now().toISOString();
    if (!known) await writeFileAtomic(objectFile(cid), Buffer.from(bytes), { mode: 0o600 });
    await appendLine({ at, event: origin === OWN ? 'created' : 'received', cid, origin });
    if (known) known.origins.add(origin);
    else held.set(cid, { cid, statement, origins: new Set([origin]), at });
    return { cid, statement, added: !known, newOrigin: true };
  });

  // Every held statement: { cid, statement, origins: string[], at }
  const list = async () => {
    await load();
    return [...held.values()].map(e => ({ cid: e.cid, statement: e.statement, origins: [...e.origins], at: e.at }));
  };

  const get = async (cid) => {
    await load();
    const e = held.get(cid);
    return e ? { cid: e.cid, statement: e.statement, origins: [...e.origins], at: e.at } : null;
  };

  // The stored bytes of a held statement, or null
  const bytesOf = async (cid) => {
    await load();
    if (!held.has(cid)) return null;
    return fs.promises.readFile(objectFile(cid)).catch(() => null);
  };

  // Read the files again (after a snapshot restore changed them)
  const reload = () => withLock(LOCK, () => {
    loading = null;
    return load();
  });

  return { put, list, get, bytesOf, reload, dir };
};

let shared = null;
const getStatementStore = () => (shared ||= createStatementStore());

module.exports = { createStatementStore, getStatementStore, OWN, MAX_HELD };
