/**
 * Store for plugin statements (ADR 0023): one object file per CID, written once and never rewritten, and a
 * JSON-lines log of where each one came from. A statement that arrives from a second source adds a log line,
 * never a second file.
 *
 *   data/federation/plugin-statements/objects/<cid>.json   the canonical bytes
 *   data/federation/plugin-statements/log.jsonl            { at, event: "created" | "received" | "dropped", cid, origin }
 *
 * origin is "own" (signed on this server) or "peer:<server id>". Own statements are append-only: nothing here
 * drops one, and a retraction is a new statement. What peers sent is held within quotas, so no peer can crowd out
 * the others:
 *   - authors per peer: a peer serves only what its own wallets signed. Its wallets bound to it now (a wallet
 *     binding both sides signed, see federation/wallet-binding.js; at most 8) are taken, and at most
 *     maxUnboundPerOrigin other authors besides; limitAuthors() holds a peer to that across pulls, so a peer that
 *     binds new wallets every time cannot pile up authors;
 *   - at most maxPerOrigin statements per peer: past it, that peer's oldest statement makes room;
 *   - at most maxPerAuthor statements per author from peers;
 *   - at most maxHeld statements in all: past it, a statement from a peer holding fewer than the peer holding
 *     the most evicts that peer's oldest; one from the peer holding the most is refused.
 * Dropping a source logs a "dropped" line; a statement no source holds any more leaves the store. prune() drops
 * the sources the caller no longer counts (blocked or removed peers). Every object is verified before it is
 * written; on load an object is only checked against its CID.
 */
const fs = require('fs');
const path = require('path');
const { writeFileAtomic, withLock } = require('../../../lib/atomic-json');
const { dataPath } = require('../../../utils/data-dir');
const { cidOf } = require('../../federation/records/record-format');
const { verifyStatement } = require('./statement-format');

const OWN = 'own';
const PEER_ORIGIN = /^peer:[A-Za-z0-9_.:-]{1,200}$/;
const LIMITS = Object.freeze({ maxHeld: 5000, maxPerOrigin: 500, maxUnboundPerOrigin: 2, maxPerAuthor: 200 });
const NONE = new Set();

const validOrigin = (origin) => origin === OWN || (typeof origin === 'string' && PEER_ORIGIN.test(origin));

const safeParse = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

// Older first: createdAt, then the smaller CID
const olderFirst = (a, b) => a.statement.createdAt.localeCompare(b.statement.createdAt) || a.cid.localeCompare(b.cid);

const createStatementStore = ({ dir = dataPath('federation', 'plugin-statements'), now = () => new Date(), ...limits } = {}) => {
  const { maxHeld, maxPerOrigin, maxUnboundPerOrigin, maxPerAuthor } = { ...LIMITS, ...limits };
  const objectsDir = path.join(dir, 'objects');
  const logFile = path.join(dir, 'log.jsonl');
  const objectFile = (cid) => path.join(objectsDir, `${cid}.json`);
  const LOCK = `plugin-statements:${path.resolve(dir)}`;

  // cid -> { cid, statement, origins: Set, at }
  const held = new Map();
  // origin -> Set of cids it holds; origin -> Map(author -> count); author -> count of statements peers hold
  const byOrigin = new Map();
  const authorsOf = new Map();
  const peerHeldBy = new Map();
  let loading = null;

  const bump = (map, key, by) => {
    const n = (map.get(key) || 0) + by;
    if (n > 0) map.set(key, n);
    else map.delete(key);
  };
  const fromPeers = (entry) => [...entry.origins].some(o => o !== OWN);

  const addOrigin = (entry, origin) => {
    const wasPeer = fromPeers(entry);
    entry.origins.add(origin);
    if (!byOrigin.has(origin)) byOrigin.set(origin, new Set());
    byOrigin.get(origin).add(entry.cid);
    if (!authorsOf.has(origin)) authorsOf.set(origin, new Map());
    bump(authorsOf.get(origin), entry.statement.author, 1);
    if (!wasPeer && fromPeers(entry)) bump(peerHeldBy, entry.statement.author, 1);
  };

  const removeOrigin = (entry, origin) => {
    if (!entry.origins.delete(origin)) return;
    byOrigin.get(origin)?.delete(entry.cid);
    if (!byOrigin.get(origin)?.size) byOrigin.delete(origin);
    const authors = authorsOf.get(origin);
    if (authors) {
      bump(authors, entry.statement.author, -1);
      if (!authors.size) authorsOf.delete(origin);
    }
    if (origin !== OWN && !fromPeers(entry)) bump(peerHeldBy, entry.statement.author, -1);
    if (!entry.origins.size) held.delete(entry.cid);
  };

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
      byOrigin.clear();
      authorsOf.clear();
      peerHeldBy.clear();
      for (const line of text.split('\n')) {
        const entry = line ? safeParse(line) : null;
        if (!entry || typeof entry.cid !== 'string' || !validOrigin(entry.origin)) continue;
        const known = held.get(entry.cid);
        if (entry.event === 'dropped') {
          if (known && entry.origin !== OWN) removeOrigin(known, entry.origin);
          continue;
        }
        if (known) {
          addOrigin(known, entry.origin);
          continue;
        }
        const statement = await readObject(entry.cid);
        if (!statement) continue;
        const created = { cid: entry.cid, statement, origins: new Set(), at: entry.at };
        held.set(entry.cid, created);
        addOrigin(created, entry.origin);
      }
    })().catch((err) => {
      loading = null;
      throw err;
    });
    return loading;
  };

  const appendLine = (line) => fs.promises.appendFile(logFile, `${JSON.stringify(line)}\n`, { mode: 0o600 });

  // Drop one peer source of a statement; the object file goes when no source is left
  const drop = async (entry, origin) => {
    await appendLine({ at: now().toISOString(), event: 'dropped', cid: entry.cid, origin });
    removeOrigin(entry, origin);
    if (!held.has(entry.cid)) await fs.promises.rm(objectFile(entry.cid), { force: true });
  };

  // The oldest statement `origin` holds, preferring one no other source holds (dropping it frees a place)
  const oldestOf = (origin) => {
    const entries = [...(byOrigin.get(origin) || [])].map(cid => held.get(cid)).sort(olderFirst);
    return entries.find(e => e.origins.size === 1) || entries[0] || null;
  };

  // The peer holding the most statements, and how many
  const largestPeer = () => {
    let best = null;
    for (const [origin, cids] of byOrigin) {
      if (origin !== OWN && (!best || cids.size > best.count)) best = { origin, count: cids.size };
    }
    return best;
  };

  // Why a new statement from a peer cannot be held, after making room where a quota allows; null when it can be
  const admit = async (statement, origin, known, bound) => {
    const authors = authorsOf.get(origin);
    const unbound = [...(authors?.keys() || [])].filter(a => !bound.has(a));
    if (!bound.has(statement.author) && !authors?.has(statement.author) && unbound.length >= maxUnboundPerOrigin) {
      return `This peer already sent statements by ${maxUnboundPerOrigin} authors not bound to it, the most taken from one peer`;
    }
    if (!known && (peerHeldBy.get(statement.author) || 0) >= maxPerAuthor) {
      return `${maxPerAuthor} statements by this author are held, the most kept for one author`;
    }
    if ((byOrigin.get(origin)?.size || 0) >= maxPerOrigin) await drop(oldestOf(origin), origin);
    if (known || held.size < maxHeld) return null;
    const largest = largestPeer();
    const mine = byOrigin.get(origin)?.size || 0;
    if (!largest || largest.count <= mine + 1) return `The store holds ${maxHeld} statements and this peer already holds its share`;
    const evicted = oldestOf(largest.origin);
    await drop(evicted, largest.origin);
    return held.size < maxHeld ? null : `The store holds ${maxHeld} statements, the most it keeps`;
  };

  /**
   * Verify and keep a statement's bytes from `origin`. `bound`: the wallets bound to that peer (a Set). Resolves
   * { cid, statement, added, newOrigin }, or { error } when the bytes do not verify or a quota refuses them (own
   * statements are always kept).
   */
  const put = (bytes, origin, { bound = NONE } = {}) => withLock(LOCK, async () => {
    if (!validOrigin(origin)) throw new Error('Invalid statement origin');
    await load();
    const verified = verifyStatement(bytes);
    if (!verified.ok) return { error: verified.error };
    const { cid, statement } = verified;
    let known = held.get(cid);
    if (known?.origins.has(origin)) return { cid, statement, added: false, newOrigin: false };
    if (origin !== OWN) {
      const refused = await admit(statement, origin, known, bound);
      if (refused) return { error: refused, quota: true };
      known = held.get(cid);
    }

    const at = now().toISOString();
    if (!known) await writeFileAtomic(objectFile(cid), Buffer.from(bytes), { mode: 0o600 });
    await appendLine({ at, event: origin === OWN ? 'created' : 'received', cid, origin });
    const entry = known || { cid, statement, origins: new Set(), at };
    held.set(cid, entry);
    addOrigin(entry, origin);
    return { cid, statement, added: !known, newOrigin: true };
  });

  /**
   * Hold a peer to its bound wallets (`bound`, at most 8 by the binding format) and maxUnboundPerOrigin other
   * authors, across pulls: authors no longer bound count as others again, and the others past the allowance are
   * dropped as this peer's sources, those whose newest statement is oldest first. So a peer that binds new wallets
   * on every pull never holds more than its current bound wallets and a couple of others. Resolves how many
   * statements were dropped.
   */
  const limitAuthors = (origin, bound) => withLock(LOCK, async () => {
    await load();
    const newest = new Map();
    for (const cid of byOrigin.get(origin) || []) {
      const { author, createdAt } = held.get(cid).statement;
      if (!bound.has(author) && (newest.get(author) || '') < createdAt) newest.set(author, createdAt);
    }
    const over = new Set([...newest].sort((a, b) => b[1].localeCompare(a[1])).slice(maxUnboundPerOrigin).map(([author]) => author));
    let dropped = 0;
    for (const cid of [...(byOrigin.get(origin) || [])]) {
      const entry = held.get(cid);
      if (!over.has(entry.statement.author)) continue;
      await drop(entry, origin);
      dropped++;
    }
    return dropped;
  });

  /** Drop every peer source `keep(origin)` refuses (a blocked or removed peer). Resolves how many were dropped. */
  const prune = (keep) => withLock(LOCK, async () => {
    await load();
    let dropped = 0;
    for (const origin of [...byOrigin.keys()]) {
      if (origin === OWN || keep(origin)) continue;
      for (const cid of [...byOrigin.get(origin)]) {
        await drop(held.get(cid), origin);
        dropped++;
      }
    }
    return dropped;
  });

  const shape = (e) => ({ cid: e.cid, statement: e.statement, origins: [...e.origins], at: e.at });

  // Every held statement: { cid, statement, origins: string[], at }
  const list = async () => {
    await load();
    return [...held.values()].map(shape);
  };

  const get = async (cid) => {
    await load();
    const e = held.get(cid);
    return e ? shape(e) : null;
  };

  // The stored bytes of a held statement, or null
  const bytesOf = async (cid) => {
    await load();
    if (!held.has(cid)) return null;
    return fs.promises.readFile(objectFile(cid)).catch(() => null);
  };

  // How many statements each source holds
  const counts = async () => {
    await load();
    return Object.fromEntries([...byOrigin].map(([origin, cids]) => [origin, cids.size]));
  };

  // Read the files again (after a snapshot restore changed them)
  const reload = () => withLock(LOCK, () => {
    loading = null;
    return load();
  });

  return { put, limitAuthors, prune, list, get, bytesOf, counts, reload, dir };
};

let shared = null;
const getStatementStore = () => (shared ||= createStatementStore());

module.exports = { createStatementStore, getStatementStore, OWN, LIMITS };
