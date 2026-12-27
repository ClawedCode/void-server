// Receives the signed memories the treasury published to the relay hub, without the owner fetching them.
//
// The relay client triggers a run when it registers with the hub (so on every connect and reconnect) and on
// relay:memories-updated. A run pages GET /api/federation/memories/since/<cursor> with the relay session and hands
// each page to memory-sync-service.receivePublished(), which verifies every record and holds it in the review
// inbox. The cursor (data/federation/published-memories.json) moves only after a whole page is stored; a run that
// fails or finds the inbox full is tried again with a growing delay. A low-frequency reconciliation also catches
// missed notices and memories loaded when the hub recovers its database. Nothing is sent to the hub but the request,
// and received records are only ever data.

const { dataPath } = require('../../utils/data-dir');
const { readJson, writeJsonAtomic } = require('../../lib/atomic-json');
const { relayRequest } = require('./peer-http');
const { getRelayUrl } = require('./bootstrap-nodes');
const { getMemorySyncService } = require('./memory-sync-service');
const { FEDERATION_MAX_MEMORY_IMPORT_SIZE } = require('../../middleware/body-parser');

// The $CLAWED treasury (public, on chain): published memories are taken in only when it signed them
const TREASURY_SIGNER = 'HHj6pCU5Y7ThymSAwqJmJrvAb9YvmEyf8ghr2jFFyv13';
const treasurySigner = () => process.env.FEDERATION_TREASURY_SIGNER || TREASURY_SIGNER;

const PAGE_SIZE = 50;
const RETRY_MIN_MS = 30 * 1000;
const RETRY_MAX_MS = 15 * 60 * 1000;
const RECONCILE_MS = 5 * 60 * 1000;
// Verified content hashes remembered, so a memory the hub sends again is not held again
const MAX_REMEMBERED = 10000;

class PublishedMemoryReader {
  /**
   * @param {Object} deps
   * @param {Object} deps.client - The relay client: isConnected, isAuthenticated, sessionToken and renewSession()
   * @param {Object} [deps.sync] - The memory sync service
   * @param {string} [deps.file] - Where the cursor is kept
   * @param {number} [deps.retryMs] - The first retry delay
   * @param {number} [deps.reconcileMs] - Delay between successful reads
   */
  constructor({ client, sync, file = dataPath('federation', 'published-memories.json'), retryMs = RETRY_MIN_MS, reconcileMs = RECONCILE_MS }) {
    this.client = client;
    this.sync = sync;
    this.file = file;
    this.retryMs = retryMs;
    this.reconcileMs = reconcileMs;
    this.delay = retryMs;
    this.running = null;
    this.again = false;
    this.stopped = true;
    this.timer = null;
  }

  log(message) {
    console.log(message);
  }

  canRead() {
    return !this.stopped && this.client.isConnected && this.client.isAuthenticated && Boolean(this.client.sessionToken);
  }

  /** Read what is new. One run at a time: a trigger during a run makes it read once more. */
  trigger() {
    this.stopped = false;
    clearTimeout(this.timer);
    if (!this.canRead()) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.run().finally(() => { this.running = null; });
    return this.running;
  }

  /** The relay connection ended: no further pages or retries until the next trigger */
  stop() {
    this.stopped = true;
    this.again = false;
    clearTimeout(this.timer);
  }

  async run() {
    let complete;
    do {
      this.again = false;
      complete = await this.readNew().catch(err => {
        this.log(`⚠️ Published memories not read: ${err.message}`);
        return false;
      });
    } while (this.again && this.canRead());

    if (!this.canRead()) return;
    const wait = complete ? this.reconcileMs : this.delay;
    this.delay = complete ? this.retryMs : Math.min(this.delay * 2, RETRY_MAX_MS);
    this.timer = setTimeout(() => {
      if (this.canRead()) this.trigger();
    }, wait);
    this.timer.unref?.();
  }

  // Where this hub was read up to for this signer. Another hub or signer starts from the beginning.
  async loadState(signer) {
    const hub = getRelayUrl();
    const state = await readJson(this.file, null);
    if (state?.hub !== hub || state.signer !== signer) return { hub, signer, cursor: 0, received: [] };
    return { ...state, received: Array.isArray(state.received) ? state.received : [] };
  }

  async requestPage(cursor) {
    const ask = () => relayRequest(`/api/federation/memories/since/${cursor}?limit=${PAGE_SIZE}`, {
      headers: { Authorization: `Bearer ${this.client.sessionToken}` },
      timeout: 60000,
      maxBytes: FEDERATION_MAX_MEMORY_IMPORT_SIZE
    });
    const response = await ask();
    if (response.status !== 401 || !this.canRead()) return response;
    // The session ran out while connected: sign in again, once
    await this.client.renewSession();
    return this.canRead() ? ask() : response;
  }

  // Resolves true once everything the hub holds is stored (or there is no session: registering triggers again)
  async readNew() {
    if (!this.canRead()) return true;
    const sync = this.sync || getMemorySyncService();
    const signer = treasurySigner();
    const state = await this.loadState(signer);
    let known = null;

    while (this.canRead()) {
      const response = await this.requestPage(state.cursor);
      if (!this.canRead()) return true;
      if (!response.ok) throw new Error(`The hub answered ${response.status || response.error}`);
      const { success, memories, cursor, hasMore } = response.data || {};
      if (!success || !Array.isArray(memories)) throw new Error('The hub sent no list of memories');
      if (memories.length === 0) return true;
      if (!Number.isSafeInteger(cursor) || cursor <= state.cursor) throw new Error('The hub sent no newer cursor');

      known ||= new Set([...await sync.getExistingContentHashes(), ...state.received]);
      const result = await sync.receivePublished(memories, { signer, known });

      state.received = [...new Set([...state.received, ...result.stored])].slice(-MAX_REMEMBERED);
      // A full inbox leaves the cursor where it is, so what did not fit is asked for again
      if (!result.full) state.cursor = cursor;
      await writeJsonAtomic(this.file, state);

      if (result.held) this.log(`📥 Held ${result.held} published memories for review in the memory inbox`);
      for (const { id, error } of result.rejected) this.log(`❌ Published memory ${JSON.stringify(id)} refused: ${error}`);
      if (result.full) return false;
      if (!hasMore) return true;
    }
    return true;
  }
}

module.exports = { PublishedMemoryReader, TREASURY_SIGNER };
