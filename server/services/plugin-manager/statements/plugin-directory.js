/**
 * Plugin directory (ADR 0023): where plugins are found and what people say about them, without a central server.
 *
 * Sources of plugins: the catalog shipped with void-server (plugins/manifest.json) and signed listings, the
 * owner's own and those pulled from federation peers. What people say: signed reviews, one current review per
 * author and plugin. Both are plugin statements (statement-format.js), kept append-only in statement-store.js.
 *
 * Every statement is shown with who signed it and how it reached this server: "you" for a wallet on this
 * server, else the peers that served it with their trust level now. A statement only blocked peers served, or
 * by an author blocked on the Records tab, is not shown. Reviews are summarised per trust tier, never as one
 * average over everyone.
 *
 * Peers: GET /api/federation/plugin-statements on a verified or trusted peer answers the statements signed by
 * its own wallets, and GET /api/federation/wallet-binding its wallet binding (federation/wallet-binding.js): those
 * wallets and its server key, each signing for the other. A scheduled job (every 6 hours, federation feature) and
 * Refresh pull both from every verified and trusted peer with a direct address; statements by the peer's bound
 * wallets are taken, and by only a couple of authors besides (statement-store.js). Nothing here installs anything: installListing needs the owner's
 * confirmation of exactly what was shown (name, SHA-256 and capabilities), and is only reached from an owner route.
 *
 * The owner's own statements are pinned on the IPFS node, and on Pinata when it is set up (statement-pins.js, ADR
 * 0033). A statement is saved first; its pin never decides whether saving worked.
 */
const { HttpError } = require('../../../lib/http-error');
const { readJson, updateJson } = require('../../../lib/atomic-json');
const { dataPath } = require('../../../utils/data-dir');
const { CAPABILITIES } = require('../../../plugin-loader');
const { isRelayOnly } = require('../../federation/peer-http');
const { isRecordCid } = require('../../federation/records/record-format');
const { buildStatement, verifyStatement, normalizeRepository, archiveFitsRepository, subjectKey, PLUGIN_NAME, VERSION, CAPABILITY, LABEL, ICON, MAX_TEXT, MAX_DESCRIPTION } = require('./statement-format');
const { OWN } = require('./statement-store');
const { within, isOwnEntry, SAVE_WAIT_MS } = require('./statement-pins');
const { verifyBinding, buildBinding, MAX_WALLETS } = require('../../federation/wallet-binding');
const { compareVersions } = require('../../../lib/compare-versions');

const PEER_PATH = '/api/federation/plugin-statements';
const BINDING_PATH = '/api/federation/wallet-binding';
const MAX_BINDING_ANSWER = 16 * 1024;
const PEER_TRUST = ['verified', 'trusted'];
// What a peer route answers at most, and what this server reads of an answer
const MAX_SERVED = 500;
const MAX_SERVED_BYTES = 2 * 1024 * 1024;
const MAX_ANSWER_BYTES = MAX_SERVED_BYTES + 64 * 1024;
const FETCH_TIMEOUT_MS = 30000;
const JOB_ID = 'plugin-directory-pull';
const JOB_EVERY_MS = 6 * 60 * 60 * 1000;
// Trust tiers, best first: a statement's tier is the best of its sources
const TIERS = ['own', 'trusted', 'verified', 'other'];
const tierOfTrust = (level) => (level === 'trusted' || level === 'verified' ? level : 'other');

const isText = (v) => typeof v === 'string';
const trimmedOrNull = (v) => (isText(v) && v.trim() ? v.trim() : null);

// Later statement first: createdAt, then the larger CID, so every server orders the same statements the same way
const newerFirst = (a, b) => b.statement.createdAt.localeCompare(a.statement.createdAt) || b.cid.localeCompare(a.cid);

const createPluginDirectory = ({
  store,
  wallet,
  features,
  peers,
  fetchPeer,
  isAuthorBlocked = async () => false,
  catalog = () => ({ plugins: {} }),
  installed = () => [],
  inspectArchive,
  installFromListing,
  stateFile = dataPath('federation', 'plugin-directory.json'),
  // This server's identity, for its wallet binding: { identity() -> { serverId, publicKey }, sign(message) }
  server = null,
  bindingFile = dataPath('federation', 'wallet-binding.json'),
  // Pins of own statements (statement-pins.js); without it nothing is pinned. Saving waits this long for the pin
  pins = null,
  pinWaitMs = SAVE_WAIT_MS,
  now = () => new Date()
}) => {
  const availability = () => {
    const walletOn = features.isEnabled('wallet');
    const author = walletOn ? wallet.author() : null;
    const reason = !walletOn ? 'The wallet feature is off, so statements cannot be signed.'
      : !author ? 'No wallet is set up, so statements cannot be signed.' : null;
    return { canSign: !reason, reason, author, federation: features.isEnabled('federation') };
  };

  const requireSigner = () => {
    const { canSign, reason, author } = availability();
    if (!canSign) throw new HttpError(409, reason);
    return author;
  };

  // Sign as `signer` (a wallet on this server; the default signing wallet when not given) and store as own
  const sign = async (fields, signer) => {
    const fallback = requireSigner();
    const author = signer || fallback;
    const { bytes } = buildStatement({ ...fields, author, createdAt: now().toISOString() }, (message) => wallet.sign(author, message));
    const stored = await store.put(bytes, OWN);
    if (stored.error) throw new HttpError(500, stored.error);
    // Saved: the pin is waited for a moment only, and whatever it answers the statement stands
    const pin = pins ? await within(pins.pinSaved(stored.cid), pinWaitMs, { local: 'pending', remote: null, error: null }) : null;
    return { cid: stored.cid, statement: stored.statement, pin };
  };

  const subjectOf = (body) => {
    const name = body?.name;
    if (!isText(name) || !PLUGIN_NAME.test(name)) throw new HttpError(400, 'name must be a plugin name (void-plugin-...)');
    const repository = normalizeRepository(body?.repository);
    if (!repository) throw new HttpError(400, 'repository must be an https URL');
    return { name, repository };
  };

  const optionalText = (value, field, max) => {
    if (value !== undefined && value !== null && !isText(value)) throw new HttpError(400, `${field} must be a string`);
    const text = trimmedOrNull(value);
    if (text && text.length > max) throw new HttpError(400, `${field} must be at most ${max} characters`);
    return text;
  };

  /** Sign a review: { name, repository, version, rating (1-5), text }. A later review replaces the author's earlier one. */
  const publishReview = async (body = {}) => {
    const subject = subjectOf(body);
    if (!isText(body.version) || !VERSION.test(body.version)) throw new HttpError(400, 'version must be the version you reviewed, such as 1.2.0');
    if (!Number.isInteger(body.rating) || body.rating < 1 || body.rating > 5) throw new HttpError(400, 'rating must be a whole number from 1 to 5');
    const text = optionalText(body.text, 'text', MAX_TEXT);
    if (!text) throw new HttpError(400, 'A review needs text: say what you used the plugin for and how it went');
    return sign({ kind: 'review', subject, version: body.version, rating: body.rating, text });
  };

  /**
   * Sign a listing of a release archive: { archive, repository, category?, note? }. The archive is downloaded and
   * read here, so the name, version, description and capabilities signed are the ones the archive itself declares.
   */
  const publishListing = async (body = {}) => {
    requireSigner();
    if (!isText(body.archive) || !/^https:\/\//i.test(body.archive.trim())) throw new HttpError(400, 'archive must be the https URL of a release zip');
    const repository = normalizeRepository(body.repository);
    if (!repository) throw new HttpError(400, 'repository must be an https URL');
    const category = body.category === undefined || body.category === null || body.category === '' ? 'plugins' : body.category;
    if (!isText(category) || !LABEL.test(category)) throw new HttpError(400, 'category must be a lower-case label such as media');
    const note = optionalText(body.note, 'note', MAX_TEXT);

    const archive = body.archive.trim();
    if (!archiveFitsRepository(archive, repository)) throw new HttpError(400, 'archive must be a file of the repository: on its host (or codeload.github.com for github.com) and under its path');
    const inspected = await inspectArchive(archive);
    if (!inspected.ok) throw new HttpError(422, inspected.error);
    if (!isText(inspected.name) || !PLUGIN_NAME.test(inspected.name)) throw new HttpError(422, 'The archive\'s manifest.json has no plugin name (void-plugin-...)');
    if (!isText(inspected.version) || !VERSION.test(inspected.version)) throw new HttpError(422, 'The archive\'s manifest.json has no version');
    const icon = isText(inspected.icon) && ICON.test(inspected.icon) ? inspected.icon : 'box';
    const listing = {
      archive,
      sha256: inspected.sha256,
      description: (inspected.description || '').slice(0, MAX_DESCRIPTION),
      capabilities: inspected.capabilities.filter(c => CAPABILITY.test(c)),
      category,
      icon
    };
    const signed = await sign({ kind: 'listing', subject: { name: inspected.name, repository }, version: inspected.version, listing, text: note });
    return { ...signed, warnings: inspected.warnings || [] };
  };

  /** Withdraw one of the owner's statements (and the author's earlier ones of the same kind about the same plugin). */
  const retract = async (cid, body = {}) => {
    if (!isRecordCid(cid)) throw new HttpError(400, 'Not a statement CID');
    const held = await store.get(cid);
    if (!held) throw new HttpError(404, 'Statement not held here');
    const { statement } = held;
    if (!wallet.holds(statement.author)) throw new HttpError(409, 'Only a statement signed by a wallet on this server can be retracted here');
    if (statement.kind === 'retract') throw new HttpError(409, 'A retraction cannot be retracted; publish a new statement instead');
    const note = optionalText(body.note, 'note', MAX_TEXT);
    // The wallet that signed the statement signs its retraction, so it counts in the author's history
    return sign({ kind: 'retract', subject: statement.subject, target: cid, text: note }, statement.author);
  };

  // --- Reading -----------------------------------------------------------------------------------------------

  const peerIndex = () => new Map(peers.all().map(p => [p.serverId, p]));

  // Where a statement came from, as the owner sees it now, and its tier; null when nothing that served it counts
  // bound: whether the author is a wallet the peer's binding names (signed by both), so the peer speaks for itself
  const sourcesOf = (entry, index, own, boundTo) => {
    if (own) return { tier: 'own', via: [] };
    const via = entry.origins.filter(o => o.startsWith('peer:')).map((origin) => {
      const serverId = origin.slice(5);
      const peer = index.get(serverId);
      const bound = Boolean(boundTo[serverId]?.includes(entry.statement.author));
      return { serverId, name: peer?.customName || null, trustLevel: peer ? peer.trustLevel : 'removed', bound };
    });
    const counted = via.filter(v => v.trustLevel !== 'blocked');
    if (!counted.length) return null;
    const tier = TIERS.find(t => counted.some(v => tierOfTrust(v.trustLevel) === t)) || 'other';
    return { tier, via: counted };
  };

  /**
   * Which statements count: for each author, plugin and kind, the newest one that is neither retracted nor older
   * than one the author retracted. Resolves { current: entry[], superseded: Map<cid, count of older ones> }.
   */
  const resolveCurrent = (entries) => {
    const byCid = new Map(entries.map(e => [e.cid, e]));
    const retracted = new Set();
    const retractedUpTo = new Map(); // author|kind|subject -> latest createdAt the author retracted
    for (const e of entries) {
      if (e.statement.kind !== 'retract') continue;
      const target = byCid.get(e.statement.target);
      if (!target || target.statement.author !== e.statement.author || target.statement.kind === 'retract') continue;
      retracted.add(target.cid);
      const key = `${target.statement.author}|${target.statement.kind}|${subjectKey(target.statement.subject)}`;
      if ((retractedUpTo.get(key) || '') < target.statement.createdAt) retractedUpTo.set(key, target.statement.createdAt);
    }
    const groups = new Map();
    for (const e of entries) {
      if (e.statement.kind === 'retract') continue;
      const key = `${e.statement.author}|${e.statement.kind}|${subjectKey(e.statement.subject)}`;
      if (retracted.has(e.cid) || e.statement.createdAt <= (retractedUpTo.get(key) || '')) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(e);
    }
    const current = [];
    const earlier = new Map();
    for (const list of groups.values()) {
      list.sort(newerFirst);
      current.push(list[0]);
      earlier.set(list[0].cid, list.length - 1);
    }
    return { current, earlier, retracted };
  };

  /**
   * One server, one voice. A review's voice is the owner (every wallet on this server), else the peer it came from:
   * its bound wallets are one voice, and the other authors it sent at most one more. For each voice only its newest
   * review of a plugin counts (`counted`); the rest are listed but not summarised.
   */
  const voiceOf = (review) => {
    if (review.own) return 'own';
    const via = [...review.via].sort((a, b) => a.serverId.localeCompare(b.serverId));
    const bound = via.find(v => v.bound);
    return bound ? `${bound.serverId} bound` : `${via[0].serverId} other`;
  };
  const markCounted = (reviews) => {
    const newest = new Map();
    for (const review of reviews) {
      const voice = voiceOf(review);
      const best = newest.get(voice);
      if (!best || review.createdAt > best.createdAt || (review.createdAt === best.createdAt && review.cid > best.cid)) newest.set(voice, review);
    }
    const counted = new Set([...newest.values()]);
    return reviews.map(r => ({ ...r, counted: counted.has(r) }));
  };

  const summarize = (reviews) => TIERS.map((tier) => {
    const ratings = reviews.filter(r => r.tier === tier).map(r => r.rating);
    return ratings.length ? { tier, count: ratings.length, mean: Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10 } : null;
  }).filter(Boolean);

  // An installed plugin takes updates only from listings when it was installed from one, from the same repository
  const updateFacts = (installedPlugin, subject, version, capabilities) => {
    if (!installedPlugin) return { update: false, addedCapabilities: [] };
    const from = installedPlugin.listing;
    const update = Boolean(from && !installedPlugin.builtIn && (!from.repository || from.repository === subject.repository) &&
      compareVersions(version, installedPlugin.version) > 0);
    return { update, addedCapabilities: capabilities.filter(c => !installedPlugin.capabilities.includes(c)) };
  };

  /**
   * The directory: one entry per plugin (name and repository) from the shipped catalog and every listing and
   * review that counts, with who signed each and how it arrived. Also the owner's own statements, so they can be
   * retracted.
   */
  const view = async () => {
    const entries = await store.list();
    const state = await readJson(stateFile, {});
    const boundTo = Object.fromEntries(Object.entries(state.peers || {}).map(([id, p]) => [id, Array.isArray(p.wallets) ? p.wallets : []]));
    const index = peerIndex();
    const blocked = new Map();
    const isBlocked = async (author) => {
      if (!blocked.has(author)) blocked.set(author, await isAuthorBlocked(author));
      return blocked.get(author);
    };
    const { current, earlier } = resolveCurrent(entries);
    const installedByName = new Map(installed().map(p => [p.name, p]));
    const subjects = new Map();
    const subjectEntry = (subject) => {
      const key = subjectKey(subject);
      if (!subjects.has(key)) {
        const plugin = installedByName.get(subject.name);
        subjects.set(key, {
          key,
          name: subject.name,
          repository: subject.repository,
          catalog: null,
          installed: plugin ? { version: plugin.version, builtIn: plugin.builtIn, listing: plugin.listing || null, capabilities: plugin.capabilities || [] } : null,
          listings: [],
          reviews: []
        });
      }
      return subjects.get(key);
    };

    for (const [name, info] of Object.entries(catalog().plugins || {})) {
      const repository = normalizeRepository(info.repository);
      if (!repository || !PLUGIN_NAME.test(name)) continue;
      subjectEntry({ name, repository }).catalog = {
        description: info.description || '',
        version: info.version || null,
        author: info.author || null,
        category: info.category || 'plugins',
        icon: info.icon || 'box'
      };
    }

    for (const e of current) {
      const { statement: s, cid } = e;
      const own = Boolean(wallet.holds(s.author));
      if (!own && await isBlocked(s.author)) continue;
      const sources = sourcesOf(e, index, own, boundTo);
      if (!sources) continue;
      const base = { cid, author: s.author, own, tier: sources.tier, via: sources.via, version: s.version, createdAt: s.createdAt, earlier: earlier.get(cid) || 0 };
      const target = subjectEntry(s.subject);
      if (s.kind === 'listing') {
        target.listings.push({
          ...base,
          archive: s.listing.archive,
          sha256: s.listing.sha256,
          description: s.listing.description,
          capabilities: s.listing.capabilities,
          unknownCapabilities: s.listing.capabilities.filter(c => !CAPABILITIES.includes(c)),
          // Against the installed plugin: whether this listing can update it, and what it asks for beyond it
          ...updateFacts(target.installed, s.subject, s.version, s.listing.capabilities),
          category: s.listing.category,
          icon: s.listing.icon,
          note: s.text
        });
      } else {
        target.reviews.push({ ...base, rating: s.rating, text: s.text });
      }
    }

    const byTier = (a, b) => TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier) || b.createdAt.localeCompare(a.createdAt);
    const plugins = [...subjects.values()].map((p) => {
      p.listings.sort(byTier);
      const reviews = markCounted(p.reviews).sort(byTier);
      return { ...p, reviews, summary: summarize(reviews.filter(r => r.counted)) };
    }).sort((a, b) => a.name.localeCompare(b.name) || a.repository.localeCompare(b.repository));

    const pinState = pins ? await pins.state() : { ipfs: false, pinned: new Set(), remote: null, autoRemote: false };
    // The rule pinning uses: signed on this server or by a wallet on it, so one from a since-removed wallet still shows
    const own = entries.filter(e => isOwnEntry(e, wallet.holds)).sort(newerFirst).map(e => ({
      cid: e.cid,
      pinned: pinState.pinned.has(e.cid),
      kind: e.statement.kind,
      name: e.statement.subject.name,
      repository: e.statement.subject.repository,
      version: e.statement.version,
      rating: e.statement.rating,
      target: e.statement.target,
      createdAt: e.statement.createdAt
    }));
    return {
      ...availability(),
      plugins,
      own,
      pins: { available: Boolean(pins), ipfs: pinState.ipfs, remote: pinState.remote, autoRemote: pinState.autoRemote },
      peers: state.peers || {},
      lastPull: state.lastPull || null
    };
  };

  /**
   * Install a plugin from a listing the owner confirmed, or update one installed from a listing to a newer listed
   * version from the same repository. `confirm` must repeat what the owner was shown: the plugin name, the
   * archive's SHA-256 and the capabilities. Anything else (a stale dialog, a different listing) is refused, so no
   * request installs or updates from a listing without the owner having seen exactly it.
   */
  const installListing = async (cid, confirm) => {
    if (!isRecordCid(cid)) throw new HttpError(400, 'Not a statement CID');
    const { plugins } = await view();
    const listing = plugins.flatMap(p => p.listings.map(l => ({ ...l, name: p.name, repository: p.repository, installed: p.installed }))).find(l => l.cid === cid);
    if (!listing) throw new HttpError(404, 'No current listing with this CID (it may have been retracted or replaced)');
    const caps = Array.isArray(confirm?.capabilities) ? [...confirm.capabilities].sort() : null;
    const confirmed = confirm?.name === listing.name && confirm?.sha256 === listing.sha256 &&
      caps && caps.length === listing.capabilities.length && caps.every((c, i) => c === listing.capabilities[i]);
    if (!confirmed) throw new HttpError(409, 'Confirm the install with the plugin name, SHA-256 and capabilities shown for this listing');
    if (listing.installed && !listing.update) {
      throw new HttpError(409, listing.installed.listing
        ? `${listing.name} ${listing.installed.version} is installed; this listing is not a newer version from the same repository`
        : `${listing.name} is installed from another source; uninstall it first to install it from a listing`);
    }
    const result = await installFromListing({
      name: listing.name,
      repository: listing.repository,
      version: listing.version,
      archive: listing.archive,
      sha256: listing.sha256,
      capabilities: listing.capabilities,
      cid,
      author: listing.author
    }, { update: listing.update });
    return { ...result, listing: { cid, author: listing.author, tier: listing.tier, via: listing.via, addedCapabilities: listing.addedCapabilities } };
  };

  // --- Peers -------------------------------------------------------------------------------------------------

  /** What this server serves to peers: the canonical bytes of statements signed by its own wallets, newest first. */
  const ownStatements = async () => {
    const entries = (await store.list()).filter(e => wallet.holds(e.statement.author)).sort(newerFirst).slice(0, MAX_SERVED);
    const out = [];
    let bytes = 0;
    for (const e of entries) {
      const raw = await store.bytesOf(e.cid);
      if (!raw || bytes + raw.length > MAX_SERVED_BYTES) continue;
      bytes += raw.length;
      out.push(raw.toString('utf-8'));
    }
    return out;
  };

  /**
   * This server's wallet binding: the wallets that signed its own statements (the most recent MAX_WALLETS), bound to
   * its server identity in both directions. Kept in bindingFile and signed again only when the wallets or the server
   * key change. Null without a server identity, a statement signed here or a wallet that can sign.
   */
  const ownBinding = async () => {
    const identity = server?.identity();
    if (!identity) return null;
    const authors = [];
    for (const e of (await store.list()).sort(newerFirst)) {
      const { author } = e.statement;
      if (!authors.includes(author) && wallet.holds(author)) authors.push(author);
    }
    const wallets = authors.slice(0, MAX_WALLETS).sort();
    if (!wallets.length) return null;
    // Signed again only when the wallets wanted or the server change, so a wallet that cannot sign (left out of the
    // binding) does not make every request sign and write a new one
    const kept = await readJson(bindingFile, {});
    const wanted = wallets.join();
    if (kept.serverKey === identity.publicKey && kept.serverId === identity.serverId && kept.wanted === wanted) return kept.binding;
    const binding = buildBinding({
      serverId: identity.serverId,
      serverKey: identity.publicKey,
      wallets,
      createdAt: now().toISOString(),
      signServer: server.sign,
      signWallet: (address, message) => {
        try {
          return wallet.sign(address, message);
        } catch {
          return null;
        }
      }
    });
    await updateJson(bindingFile, {}, () => ({ binding, wanted, serverId: identity.serverId, serverKey: identity.publicKey }));
    return binding;
  };

  // The wallets a peer's binding binds to it, or [] with why not. When the peer does not answer the binding route
  // (down for a moment, or an older server), the wallets of its last binding stand (`known`)
  const peerWallets = async (peer, known) => {
    const answer = await fetchPeer(peer, BINDING_PATH, { timeout: FETCH_TIMEOUT_MS, maxBytes: MAX_BINDING_ANSWER });
    if (!answer.ok) return { wallets: known, bindingError: answer.status ? `HTTP ${answer.status}` : 'The peer did not answer' };
    if (!answer.data?.binding) return { wallets: [] };
    const checked = verifyBinding(answer.data.binding, peer);
    return checked.ok ? { wallets: checked.wallets } : { wallets: [], bindingError: checked.error };
  };

  const pullPeer = async (peer, known) => {
    const { wallets, bindingError } = await peerWallets(peer, known);
    const bound = new Set(wallets);
    // Authors no longer bound count as others again; the peer keeps its bound wallets and a couple of others
    const dropped = await store.limitAuthors(`peer:${peer.serverId}`, bound);
    const answer = await fetchPeer(peer, PEER_PATH, { timeout: FETCH_TIMEOUT_MS, maxBytes: MAX_ANSWER_BYTES });
    if (!answer.ok) return { ok: false, error: answer.status ? `HTTP ${answer.status}` : 'The peer did not answer', wallets, dropped };
    const list = answer.data?.statements;
    if (!Array.isArray(list)) return { ok: false, error: 'The peer\'s answer has no statement list' };
    let received = 0;
    let rejected = 0;
    let skipped = 0;
    let refused = 0;
    for (const text of list.slice(0, MAX_SERVED)) {
      if (!isText(text)) {
        rejected++;
        continue;
      }
      const verified = verifyStatement(Buffer.from(text, 'utf-8'));
      if (!verified.ok) {
        rejected++;
        continue;
      }
      if (await isAuthorBlocked(verified.statement.author)) {
        skipped++;
        continue;
      }
      const stored = await store.put(Buffer.from(text, 'utf-8'), `peer:${peer.serverId}`, { bound });
      if (stored.quota) refused++;
      else if (stored.error) rejected++;
      else if (stored.newOrigin) received++;
    }
    return { ok: true, received, rejected, skipped, refused, dropped, wallets, ...(bindingError && { bindingError }) };
  };

  /** Pull statements from every verified and trusted peer with a direct address. */
  const pull = async ({ signal } = {}) => {
    if (!features.isEnabled('federation')) throw new HttpError(409, 'The federation feature is off, so peers cannot be asked.');
    const all = peers.all();
    // What blocked and removed peers sent stops counting: their sources are dropped before anyone is asked
    const counted = new Set(all.filter(p => p.trustLevel !== 'blocked').map(p => `peer:${p.serverId}`));
    const pruned = await store.prune(origin => counted.has(origin));
    if (pruned) console.log(`🧩 Plugin directory: dropped ${pruned} statement source(s) of blocked or removed peers`);
    const chosen = all.filter(p => PEER_TRUST.includes(p.trustLevel) && !isRelayOnly(p.endpoint));
    const before = (await readJson(stateFile, {})).peers || {};
    const results = {};
    for (const peer of chosen) {
      if (signal?.aborted) break;
      const known = Array.isArray(before[peer.serverId]?.wallets) ? before[peer.serverId].wallets : [];
      const result = await pullPeer(peer, known).catch(err => ({ ok: false, error: err.message }));
      results[peer.serverId] = { at: now().toISOString(), wallets: known, ...result };
      if (result.received) console.log(`🧩 Plugin directory: ${result.received} statement(s) from ${peer.serverId}`);
      if (result.refused) console.log(`⚠️ Plugin directory: ${result.refused} statement(s) from ${peer.serverId} over its quota`);
      if (!result.ok) console.log(`⚠️ Plugin directory: ${peer.serverId}: ${result.error}`);
    }
    const lastPull = now().toISOString();
    await updateJson(stateFile, {}, (state) => {
      const known = new Set(peers.all().map(p => p.serverId));
      const kept = Object.fromEntries(Object.entries(state.peers || {}).filter(([id]) => known.has(id)));
      return { ...state, lastPull, peers: { ...kept, ...results } };
    });
    return { lastPull, pruned, peers: results };
  };

  let jobId = null;
  let jobScheduler = null;
  const start = (scheduler) => {
    if (jobId) return;
    jobScheduler = scheduler;
    jobId = scheduler.register({
      id: JOB_ID,
      name: 'Pull plugin listings and reviews from peers',
      owner: 'core',
      feature: 'federation',
      schedule: { type: 'interval', everyMs: JOB_EVERY_MS },
      run: (ctx) => pull({ signal: ctx.signal })
    }).id;
  };
  const stop = () => {
    if (!jobId) return;
    jobScheduler.unregister(jobId);
    jobId = null;
  };

  // --- Pins ---------------------------------------------------------------------------------------------------

  const requirePins = () => {
    if (!pins) throw new HttpError(409, 'Pinning plugin statements is not available on this server');
    return pins;
  };
  /** Pin every own statement not pinned yet, now (the scheduled job does the same). */
  const pinNow = async () => {
    if (!features.isEnabled('ipfs')) throw new HttpError(409, 'The IPFS feature is off, so statements cannot be pinned.');
    return requirePins().pinMissing();
  };
  /** Turn automatic remote pins of own statements on or off: { autoRemote }. */
  const pinSettings = (body) => requirePins().updateSettings(body);
  /** Ask Pinata to pin one own statement by its CID; { job, reused } as records' remote pins answer. */
  const remotePin = (cid) => requirePins().remotePin(cid);
  /** Ask Pinata now how an own statement's remote pin is doing. */
  const checkRemotePin = (cid) => requirePins().checkRemotePin(cid);

  return { availability, view, publishReview, publishListing, retract, installListing, ownStatements, ownBinding, pull, pinNow, pinSettings, remotePin, checkRemotePin, start, stop };
};

let shared = null;
const getPluginDirectory = () => {
  if (shared) return shared;
  const walletService = require('../../wallet/wallet-service');
  const { defaultSigningWallet } = require('../../federation/memory-signing-service');
  const { getFeatureRegistry } = require('../../feature-registry');
  const { getFederationService } = require('../../federation/federation-service');
  const { peerRequest } = require('../../federation/peer-http');
  const { getStatementStore } = require('./statement-store');
  const config = require('../config');
  const catalogService = require('../catalog');
  const install = require('../install');
  shared = createPluginDirectory({
    store: getStatementStore(),
    wallet: {
      author: defaultSigningWallet,
      holds: (address) => walletService.getWalletGroups().some(group => group.addresses.some(a => a.publicKey === address)),
      sign: (author, message) => {
        const result = walletService.signMessage(author, message);
        if (!result.success) throw new HttpError(409, `The wallet could not sign the statement: ${result.error}`);
        return result.signature;
      }
    },
    features: getFeatureRegistry(),
    peers: { all: () => getFederationService().listPeers({ includeBlocked: true }) },
    fetchPeer: (peer, path, options) => peerRequest(peer.endpoint, path, { ...options, signedBy: getFederationService(), audience: peer.serverId }),
    // One block list per author: an author blocked on the Records tab is not shown here either
    isAuthorBlocked: (author) => require('../../federation/records/record-mirror').getRecordMirror().isBlocked(author),
    catalog: config.loadManifest,
    installed: () => {
      const cfg = config.loadConfig();
      return catalogService.listInstalledPlugins().map(p => ({ ...p, listing: cfg[p.name]?.listing || null }));
    },
    inspectArchive: install.inspectArchive,
    installFromListing: install.installFromListing,
    server: {
      identity: () => getFederationService().identity,
      sign: (message) => getFederationService().sign(message)
    },
    pins: require('./statement-pins').getStatementPins()
  });
  return shared;
};

// Shutdown hook: removes the job without creating the directory
const stop = () => shared?.stop();

module.exports = { createPluginDirectory, getPluginDirectory, stop };
