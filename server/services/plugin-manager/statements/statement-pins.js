/**
 * Pins of the owner's own plugin statements (ADR 0033): each is added to the local IPFS node as a CID v1 raw block
 * under the CID it already has (the record CID scheme, ADR 0023), so a listing or review can be fetched by CID from
 * anywhere with no format change. On Pinata a statement is pinned by its CID, never re-uploaded, with the remote pin
 * job model records use (ADR 0016; records/record-remote-pin.js): on the owner's click per statement, as records are,
 * and automatically only when the owner turned on "Pin my statements on Pinata automatically" (off by default;
 * Pinata being set up for the IPFS page sends nothing by itself).
 *
 * Only the owner's own statements are pinned: signed on this server, or by a wallet on it. What peers sent is never
 * pinned here. Pinning never blocks saving: a statement is stored first, and a pin that fails is tried again by a
 * scheduled job (every 15 minutes, IPFS feature) and after a snapshot restore. As with own records, an own
 * statement is never unpinned: a retracted or replaced one stays pinned, and the IPFS unpin paths refuse it
 * (ipfs-service's assertUnpinnable). The store, wallet, IPFS calls and remote pins are injected;
 * getStatementPins() wires the real ones.
 */
const { HttpError } = require('../../../lib/http-error');
const { readJson, updateJson } = require('../../../lib/atomic-json');
const { dataPath } = require('../../../utils/data-dir');
const { cidDigest, cidOf, isRecordCid } = require('../../federation/records/record-format');
const { OWN } = require('./statement-store');

// The pin registry source and type of every statement this server pins
const STATEMENT_PIN_SOURCE = 'void-plugin-statement';
const STATEMENT_PIN_TYPE = 'plugin-statement';
const STATEMENT_UNPIN_REFUSAL = 'This CID is a plugin statement signed on this server and cannot be unpinned. Signed statements are permanent: retract it instead.';
const STATEMENT_REUPLOAD_REFUSAL = 'This CID is a plugin statement signed on this server. Re-uploading it would give it another CID: Pinata pins it by its CID instead.';
const JOB_ID = 'plugin-statement-pins';
const JOB_EVERY_MS = 15 * 60 * 1000;
const ADD_TIMEOUT_MS = 10000;
// How long saving a statement waits for its pin before answering; the pin carries on in the background
const SAVE_WAIT_MS = 3000;
// New remote pins asked for in one run at most; the rest wait for the next
const MAX_REMOTE_PER_RUN = 10;

const errorText = (err) => err?.message || String(err);

// Own: signed on this server, or by a wallet on it (`holds`)
const isOwnEntry = (entry, holds) => entry.origins.includes(OWN) || Boolean(holds(entry.statement.author));

// The remote pins' lookup of a held statement: only an own one is held for a remote pin, never what peers sent
const ownStatementLookup = (store, holds) => async (cid) => {
  const entry = await store.get(cid);
  return entry && isOwnEntry(entry, holds) ? { kind: entry.statement.kind, source: 'own' } : null;
};

// The owner's settings: { autoRemote } (off by default)
const DEFAULT_SETTINGS = Object.freeze({ autoRemote: false });

function createStatementPins({ store, wallet, ipfs, remote = null, features, settingsFile = dataPath('federation', 'plugin-statement-pins.json'), log = console.log }) {
  const isOwn = (entry) => isOwnEntry(entry, wallet.holds);

  const settings = async () => ({ ...DEFAULT_SETTINGS, ...(await readJson(settingsFile, {})) });
  /** Change the settings: { autoRemote: boolean }. Resolves the settings saved. */
  const updateSettings = async (body = {}) => {
    if (typeof body?.autoRemote !== 'boolean') throw new HttpError(400, 'autoRemote must be true or false');
    return updateJson(settingsFile, {}, (current) => ({ ...DEFAULT_SETTINGS, ...current, autoRemote: body.autoRemote }));
  };
  const ownEntries = async () => (await store.list()).filter(isOwn);

  // Every pin runs one at a time, so a save and the scheduled run never add the same statement twice at once
  let queue = Promise.resolve();
  const serial = (work) => {
    const run = queue.then(work);
    queue = run.catch(() => {});
    return run;
  };

  // Add one own statement's bytes to the node and note the pin; rejects when the node refuses it or gives another CID
  const pinLocal = async (cid) => {
    const bytes = await store.bytesOf(cid);
    if (!bytes) throw new Error('its file could not be read');
    // Only the exact bytes the CID names go to the node
    if (cidOf(bytes) !== cid) throw new Error('its file does not match its CID');
    const reported = await ipfs.addBlock(bytes, cid, { timeout: ADD_TIMEOUT_MS });
    if (reported !== cid) {
      // Not the statement: the block the node took is removed again (not an own statement, so the guard allows it)
      await ipfs.removeBlock(reported).catch((err) => log(`❌ IPFS pinned ${reported} instead of statement ${cid}, and unpinning it failed: ${errorText(err)}`));
      throw new Error(`IPFS returned a different CID (${reported})`);
    }
    await ipfs.notePin(cid, bytes.length);
  };

  // Ask Pinata on its own to pin an own statement by its CID: only when the owner turned automatic remote pins on,
  // Pinata is set up, its key is not known to be refused (or rejected) and no job for it exists (a failed job waits
  // for the owner's Try again). Resolves the job, or null when nothing was asked
  const pinRemote = async (cid, status, auto) => {
    if (!auto || !remote || !status?.configured || status.capability?.supported === false) return null;
    if (status.jobs.some((job) => job.cid === cid)) return null;
    return (await remote.pin(cid)).job;
  };

  const remoteStatus = () => (remote ? remote.status() : Promise.resolve(null));

  const pinSavedOnce = async (cid) => {
    if (!features.isEnabled('ipfs')) return { local: 'off', remote: null, error: null };
    const entry = await store.get(cid);
    if (!entry || !isOwn(entry)) return { local: 'not-own', remote: null, error: null };
    const local = await pinLocal(cid).then(() => null, (err) => errorText(err));
    if (local) {
      log(`⚠️ Plugin statement ${cid} is saved but not pinned on IPFS yet (${local}); it is tried again later`);
      return { local: 'failed', remote: null, error: local };
    }
    log(`📌 Pinned plugin statement ${cid} on IPFS`);
    const job = await Promise.all([remoteStatus(), settings()]).then(([status, { autoRemote }]) => pinRemote(cid, status, autoRemote)).catch((err) => {
      log(`⚠️ Plugin statement ${cid} was not pinned on Pinata: ${errorText(err)}`);
      return null;
    });
    return { local: 'pinned', remote: job?.state ?? null, error: null };
  };

  /**
   * Pin a statement just saved: locally, then on Pinata when automatic remote pins are on. Never rejects: anything
   * that throws (the store, the wallet, the node) is answered as a failed pin. Resolves
   * { local: 'pinned' | 'failed' | 'off' | 'not-own', remote: job state or null, error }.
   */
  const pinSaved = (cid) => serial(() => pinSavedOnce(cid)).catch((err) => {
    log(`⚠️ Plugin statement ${cid} is saved but not pinned on IPFS yet (${errorText(err)}); it is tried again later`);
    return { local: 'failed', remote: null, error: errorText(err) };
  });

  // The CIDs of statements this server pinned, from the pin registry
  const pinnedCids = async () => new Set((await ipfs.listPins()).filter((p) => p?.source === STATEMENT_PIN_SOURCE).map((p) => p.cid));

  /**
   * Pin every own statement the pin registry does not list (every one with `all`, after a restore onto a node that
   * may hold none), then ask Pinata for those pinned with no remote job yet (at most MAX_REMOTE_PER_RUN). Stops
   * pinning at the first local failure (the node is likely down) and asking Pinata at the first refusal. Resolves
   * { pinned, failed, remote, skipped }.
   */
  const pinMissing = ({ all = false, signal } = {}) => serial(async () => {
    if (!features.isEnabled('ipfs')) return { pinned: 0, failed: null, remote: 0, skipped: 'The IPFS feature is off' };
    const own = await ownEntries();
    if (!own.length) return { pinned: 0, failed: null, remote: 0, skipped: null };
    const pinned = all ? new Set() : await pinnedCids();
    let count = 0;
    let failed = null;
    for (const { cid } of own) {
      if (signal?.aborted || pinned.has(cid)) continue;
      const error = await pinLocal(cid).then(() => null, (err) => errorText(err));
      if (error) {
        failed = { cid, error };
        log(`⚠️ Plugin statement ${cid} could not be pinned on IPFS: ${error}`);
        break;
      }
      pinned.add(cid);
      count++;
    }
    if (count) log(`📌 Pinned ${count} plugin statement(s) on IPFS`);

    let asked = 0;
    const { autoRemote } = await settings();
    const status = autoRemote ? await remoteStatus().catch(() => null) : null;
    for (const { cid } of own) {
      if (!autoRemote || signal?.aborted || asked >= MAX_REMOTE_PER_RUN || !pinned.has(cid)) continue;
      const job = await pinRemote(cid, status, autoRemote).catch((err) => {
        log(`⚠️ Plugin statement ${cid} was not pinned on Pinata: ${errorText(err)}`);
        return false;
      });
      if (job === false) break;
      if (job) asked++;
    }
    return { pinned: count, failed, remote: asked, skipped: null };
  });

  /** After a snapshot restore (the store already read again): pin every own statement again, in the background. */
  const afterRestore = () => {
    pinMissing({ all: true }).catch((err) => log(`❌ Pinning plugin statements again after the restore failed: ${errorText(err)}`));
  };

  // Any spelling of an own statement's CID names the same block; a non-CID is not one
  const isOwnCid = async (token) => {
    const digest = typeof token === 'string' ? cidDigest(token) : null;
    if (digest === null) return false;
    return (await ownEntries()).some((e) => cidDigest(e.cid) === digest);
  };

  /**
   * What the directory shows: whether IPFS is on, which own statements are pinned, Pinata's remote pins and whether
   * statements go to Pinata automatically.
   */
  const state = async () => {
    const ipfsOn = features.isEnabled('ipfs');
    const pinned = ipfsOn ? await pinnedCids().catch(() => new Set()) : new Set();
    const status = await remoteStatus().catch(() => null);
    const { autoRemote } = await settings().catch(() => DEFAULT_SETTINGS);
    return { ipfs: ipfsOn, pinned, remote: status, autoRemote };
  };

  let jobId = null;
  let jobScheduler = null;
  const start = (scheduler) => {
    if (jobId) return;
    jobScheduler = scheduler;
    jobId = scheduler.register({
      id: JOB_ID,
      name: 'Pin own plugin statements on IPFS',
      owner: 'core',
      feature: 'ipfs',
      schedule: { type: 'interval', everyMs: JOB_EVERY_MS },
      run: (ctx) => pinMissing({ signal: ctx.signal })
    }).id;
    remote?.start();
  };
  const stop = () => {
    remote?.stop();
    if (!jobId) return;
    jobScheduler.unregister(jobId);
    jobId = null;
  };

  const requireRemote = () => {
    if (!remote) throw new HttpError(409, 'Remote pinning is not available on this server');
    return remote;
  };
  // An own statement's remote pin, asked by the owner (Pin on Pinata, Try again) or checked now
  const remotePin = (cid) => requireRemote().pin(cid);
  const checkRemotePin = (cid) => requireRemote().checkNow(cid);

  return { pinSaved, pinMissing, afterRestore, isOwnCid, isOwn, state, settings, updateSettings, remotePin, checkRemotePin, start, stop };
}

// Resolves what `promise` resolves, or `fallback` once `ms` have passed (the promise carries on)
const within = (promise, ms, fallback) => new Promise((resolve) => {
  const timer = setTimeout(() => resolve(fallback), ms);
  timer.unref?.();
  // A rejection answers the fallback too, so nothing waiting here is left with an unhandled rejection
  promise.then((value) => {
    clearTimeout(timer);
    resolve(value);
  }, () => {
    clearTimeout(timer);
    resolve(fallback);
  });
});

// The remote pin subject of own plugin statements (records/record-remote-pin.js)
const STATEMENT_REMOTE_SUBJECT = Object.freeze({
  noun: 'plugin statement',
  isCid: isRecordCid,
  notCid: 'Not a statement CID',
  notConfigured: 'Pinata is not set up. Turn it on and add a JWT on the IPFS page to pin your plugin statements remotely.',
  unsupported: 'This Pinata plan or API key does not support pinning by CID. It needs a paid Pinata plan and a key allowed to pin by CID (scope org:files:write, or the legacy pinByHash endpoint). Statements are never re-uploaded instead: that would give them another CID.',
  notHeld: 'This server holds no plugin statement of its own with this CID. Only your own statements are pinned remotely.',
  noJob: 'No remote pin of this statement was asked for.',
  gaveUp: 'Pinata did not pin the statement within a day. Make sure your IPFS node is reachable, then try again.',
  gone: 'Pinata no longer holds the statement. Pin it again to bring it back.',
  pinName: (cid) => `void-plugin-statement-${cid}`,
  pinnedTitle: 'Plugin statement pinned on Pinata',
  failedTitle: 'Remote pin of a plugin statement failed',
  pinnedBody: (cid) => `Pinata now holds your plugin statement ${cid} under the same CID.`,
  failedBody: (job) => `Plugin statement ${job.cid}: ${job.error}`,
  rememberRejectedKey: true,
  notifySource: 'core:plugins',
  dedupPrefix: 'plugin-statement-remote-pin-',
  link: '/plugins',
  jobId: 'plugin-statement-remote-pins',
  jobName: 'Check remote pins of plugin statements',
  feature: 'ipfs'
});

// What the owner is told about reaching a statement: only this node holds it on IPFS (peers keep statements in
// their own store, not on IPFS)
const STATEMENT_REACH = Object.freeze({
  public: 'Pinata fetches the statement from the IPFS network. Your node is publicly reachable: keep it online until the pin lands (Pinata searches for up to a day).',
  private: 'Pinata fetches the statement from the IPFS network, and only your node holds it there. Your IPFS node is not publicly reachable, so the pin may not land: forward port 4001 (TCP and UDP) to this node and keep it online until the pin lands (Pinata searches for up to a day).'
});

let shared = null;
function getStatementPins() {
  if (shared) return shared;
  const ipfsService = require('../../ipfs-service');
  const walletService = require('../../wallet/wallet-service');
  const { getFeatureRegistry } = require('../../feature-registry');
  const { getNotifications } = require('../../notifications');
  const { dataPath } = require('../../../utils/data-dir');
  const { createRemotePins, nodeReachability } = require('../../federation/records/record-remote-pin');
  const { getStatementStore } = require('./statement-store');
  const store = getStatementStore();
  const holds = (address) => walletService.getWalletGroups().some((group) => group.addresses.some((a) => a.publicKey === address));
  const remote = createRemotePins({
    subject: STATEMENT_REMOTE_SUBJECT,
    lookup: ownStatementLookup(store, holds),
    pinataConfig: async () => (await ipfsService.loadConfig()).pinata ?? {},
    reachability: () => nodeReachability(STATEMENT_REACH),
    notify: (notification) => getNotifications().notify(notification),
    file: dataPath('federation', 'plugin-statement-remote-pins.json')
  });
  shared = createStatementPins({
    store,
    wallet: { holds },
    ipfs: {
      addBlock: (bytes, cid, options) => ipfsService.addRecordBlock(bytes, cid, options),
      removeBlock: (cid) => ipfsService.unpin(cid),
      listPins: () => ipfsService.listPins(),
      notePin: async (cid, size) => ipfsService.addPinsToRegistry([{
        ...(await ipfsService.recordPin(cid, size)),
        name: `plugin-statement-${cid}`,
        type: STATEMENT_PIN_TYPE,
        source: STATEMENT_PIN_SOURCE
      }])
    },
    remote,
    features: getFeatureRegistry()
  });
  return shared;
}

// Shutdown hook: removes the jobs without creating the service
const stop = () => shared?.stop();

module.exports = {
  createStatementPins,
  getStatementPins,
  isOwnEntry,
  ownStatementLookup,
  stop,
  within,
  STATEMENT_REMOTE_SUBJECT,
  STATEMENT_PIN_SOURCE,
  STATEMENT_UNPIN_REFUSAL,
  STATEMENT_REUPLOAD_REFUSAL,
  SAVE_WAIT_MS
};
