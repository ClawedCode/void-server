/**
 * Token Gate Service
 *
 * Provides token-based access control for federation features:
 * - Balance verification via Solana RPC (Helius)
 * - Tiered access levels based on $CLAWED holdings
 * - Caching for performance (balance checks are expensive)
 */

const nacl = require('tweetnacl');
const bs58Pkg = require('bs58');
const bs58 = bs58Pkg.default || bs58Pkg; // v6+ exposes .default in CJS
const { Connection, PublicKey } = require('@solana/web3.js');
const { getAssociatedTokenAddress, getAccount, TokenAccountNotFoundError, TokenInvalidAccountOwnerError } = require('@solana/spl-token');
const { createTtlCache } = require('../../lib/ttl-cache');
const { HttpError } = require('../../lib/http-error');

// $CLAWED token configuration
const CLAWED_TOKEN = {
  mint: 'ELusVXzUPHyAuPB3M7qemr2Y2KshiWnGXauK17XYpump',
  symbol: 'CLAWED',
  decimals: 6
};

// Access tiers (in whole tokens, not raw units)
const ACCESS_TIERS = {
  INITIATE: 0,            // No tokens required
  SEEKER: 100000,         // 100K tokens - basic access
  DISCIPLE: 500000,       // 500K tokens - read federation memories
  ACOLYTE: 1000000,       // 1M tokens - write to federation
  ASCENDED: 10000000,     // 10M tokens - full access + governance
  ARCHITECT: 100000000    // 100M tokens - network admin
};

// Feature gates mapped to tiers
// Note: Tiers gate relay authentication and memory sync access, not write access.
// Publishing memories to federation will use a pay-to-publish model (spend CLAWED).
const FEATURE_GATES = {
  'federation:relay_auth': 'DISCIPLE',      // Authenticate with void-mud relay
  'federation:sync_memories': 'DISCIPLE',   // Receive federated memory backlog
  'federation:read_memories': 'DISCIPLE',   // Read shared memories
  'federation:write_memories': 'ACOLYTE',   // Write/import shared memories
  'federation:sync_peers': 'DISCIPLE',      // Sync with peers
  'federation:admin': 'ARCHITECT'           // Network administration
};

const CACHE_TTL_MS = 60000; // a balance read is reused for 1 minute
const FAILURE_TTL_MS = 10000; // a failed read is reused for 10 seconds, so a refused RPC is not asked again at once
const LAST_KNOWN_TTL_MS = 60 * 60 * 1000; // a last known balance stands in for a failed read for 1 hour at most
const RPC_TIMEOUT_MS = 8000; // one RPC request; web3.js sets no limit of its own
const MAX_WALLETS = 1000; // wallets whose balance (and last balance read) are kept
const NOT_A_WALLET = 'Not a wallet address: it cannot own a token account';
const BALANCE_UNREADABLE = 'The $CLAWED balance could not be read from the Solana RPC; try again later';

// RPC connection (lazy initialized)
let connection = null;

/**
 * Get or create Solana connection
 */
// An explicit RPC URL, else Helius when a key is set, else the public mainnet RPC
const rpcUrlFromEnv = (env) => env.SOLANA_RPC_URL ||
  (env.HELIUS_API_KEY ? `https://mainnet.helius-rpc.com/?api-key=${env.HELIUS_API_KEY}` : 'https://api.mainnet-beta.solana.com');

// No automatic retries on 429 (each would wait and ask again, holding the request), and a time limit on
// every request: a failed read falls back to the last known balance at once instead
function rpcConnection(url, { timeoutMs = RPC_TIMEOUT_MS } = {}) {
  return new Connection(url, {
    commitment: 'confirmed',
    disableRetryOnRateLimit: true,
    fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) })
  });
}

function getConnection() {
  if (connection) return connection;

  connection = rpcConnection(rpcUrlFromEnv(process.env));
  return connection;
}

// No token account for the mint is a balance of 0. Anything else (the RPC did not answer, refused,
// rate-limited) is a failed read, never a 0.
const noTokenAccount = (err) => err instanceof TokenAccountNotFoundError || err instanceof TokenInvalidAccountOwnerError;

/**
 * The $CLAWED balance of a wallet from the chain, in whole tokens. Rejects when the RPC cannot be read.
 */
async function fetchClawedBalance(publicKey, conn = getConnection()) {
  const mintPubkey = new PublicKey(CLAWED_TOKEN.mint);

  // Working out the token account asks no RPC: it fails only for an address that is not a wallet (not
  // base58 Ed25519, or off the curve like a program address). That is permanent, so a 400, not a failed read
  const tokenAccount = await Promise.resolve()
    .then(() => getAssociatedTokenAddress(mintPubkey, new PublicKey(publicKey)))
    .catch(() => {
      throw new HttpError(400, NOT_A_WALLET);
    });

  const accountInfo = await getAccount(conn, tokenAccount).catch((err) => {
    if (noTokenAccount(err)) return null;
    throw err;
  });

  const rawBalance = accountInfo ? Number(accountInfo.amount) : 0;
  return rawBalance / Math.pow(10, CLAWED_TOKEN.decimals);
}

/**
 * Balance reads that fail to the last known balance, never to zero: a failed read must not lower a tier
 * or revoke a feature. A read that answers is reused for ttlMs; a failed one for failureTtlMs (so a refused
 * RPC is not asked again on every request), and answers the last known balance for that wallet, marked
 * stale, while that is at most lastKnownTtlMs old, else rejects with 503. Concurrent reads of one wallet
 * share one RPC call. A balance becomes last known only when the caller says so (`remember`): after a
 * wallet proof, and for this server's own relay wallet, never for an anonymous lookup, so no caller can
 * fill the list and push out the entries that matter.
 * read(publicKey, { remember }) resolves { balance, at, stale }.
 */
function createBalanceReader({ fetchBalance, ttlMs = CACHE_TTL_MS, failureTtlMs = FAILURE_TTL_MS, lastKnownTtlMs = LAST_KNOWN_TTL_MS, maxSize = MAX_WALLETS, now = Date.now, log = console.log }) {
  const cache = createTtlCache({ maxSize, now });
  const lastKnown = new Map(); // public key -> { balance, at }, oldest first

  const remember = (publicKey, { balance, at }) => {
    lastKnown.delete(publicKey);
    lastKnown.set(publicKey, { balance, at });
    while (lastKnown.size > maxSize) lastKnown.delete(lastKnown.keys().next().value);
  };

  // A failed read settles as { failed: true } (kept failureTtlMs); a wallet that is not one rejects (400)
  const load = async (publicKey) => {
    const fetched = await fetchBalance(publicKey).then((balance) => ({ balance }), (err) => ({ err }));
    if (!fetched.err) return { balance: fetched.balance, at: new Date(now()).toISOString() };
    if (fetched.err.status === 400) throw fetched.err;
    // The error's code or name only: its message can carry the RPC URL, and with it an API key
    log(`⚠️ $CLAWED balance read failed (${fetched.err?.code || fetched.err?.name || 'error'})`);
    return { failed: true };
  };

  const read = async (publicKey, { remember: keep = false } = {}) => {
    const result = await cache.getOrSet(publicKey, (r) => (r.failed ? failureTtlMs : ttlMs), () => load(publicKey));
    if (!result.failed) {
      if (keep) remember(publicKey, result);
      return { balance: result.balance, at: result.at, stale: false };
    }
    const known = lastKnown.get(publicKey);
    if (known && now() - Date.parse(known.at) <= lastKnownTtlMs) return { ...known, stale: true };
    throw new HttpError(503, BALANCE_UNREADABLE);
  };
  return { read };
}

const balances = createBalanceReader({ fetchBalance: (publicKey) => fetchClawedBalance(publicKey) });

/**
 * The $CLAWED balance of a wallet: { balance, at, stale }. stale is true when the RPC could not be read and
 * the last known balance (at most an hour old) is answered instead; rejects with 503 when there is none,
 * and 400 for an address that is not a wallet. `remember` makes a balance read the last known one: pass it
 * only after a wallet proof or for this server's own relay wallet.
 */
function readClawedBalance(publicKey, options) {
  return balances.read(publicKey, options);
}

/**
 * Get access tier for a balance
 * @param {number} balance - Token balance in whole tokens
 * @returns {string} Tier name
 */
function getTierForBalance(balance) {
  if (balance >= ACCESS_TIERS.ARCHITECT) return 'ARCHITECT';
  if (balance >= ACCESS_TIERS.ASCENDED) return 'ASCENDED';
  if (balance >= ACCESS_TIERS.ACOLYTE) return 'ACOLYTE';
  if (balance >= ACCESS_TIERS.DISCIPLE) return 'DISCIPLE';
  if (balance >= ACCESS_TIERS.SEEKER) return 'SEEKER';
  return 'INITIATE';
}

/**
 * Check if a wallet has access to a feature
 * @param {string} publicKey - Solana wallet public key
 * @param {string} feature - Feature to check (e.g., 'federation:read_memories')
 * @returns {Promise<{allowed: boolean, tier: string, balance: number, required: number}>}
 */
async function checkAccess(publicKey, feature, { remember = false } = {}) {
  const requiredTier = FEATURE_GATES[feature];

  if (!requiredTier) {
    return { allowed: false, tier: 'UNKNOWN', balance: 0, required: 0, requiredTier: null, error: 'Unknown feature' };
  }

  const { balance, stale } = await readClawedBalance(publicKey, { remember });
  const tier = getTierForBalance(balance);
  const requiredBalance = ACCESS_TIERS[requiredTier];

  const tierOrder = Object.keys(ACCESS_TIERS);
  const currentTierIndex = tierOrder.indexOf(tier);
  const requiredTierIndex = tierOrder.indexOf(requiredTier);

  const allowed = currentTierIndex >= requiredTierIndex;

  return {
    allowed,
    tier,
    balance,
    stale,
    required: requiredBalance,
    requiredTier
  };
}

// Wallet ownership proof. A wallet address is public, so naming one proves nothing: the caller asks for
// a challenge for its wallet, signs the returned message with the wallet key (Ed25519, the signature
// base58-encoded, which is what a Solana wallet's signMessage produces) and sends challenge + signature.
// A challenge is single-use, expires, and names the wallet and the server that issued it.
const walletChallenges = createTtlCache({ maxSize: 1000 });
const WALLET_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]+$/;

/**
 * Issue a challenge for a wallet to sign
 * @param {string} wallet - Solana wallet address (base58)
 * @param {string} audience - This server's ID, shown in the signed message
 * @returns {Promise<{challenge: string, message: string, expiresAt: number}>}
 */
async function createWalletChallenge(wallet, audience) {
  const challenge = bs58.encode(nacl.randomBytes(32));
  const message = `void-server wallet proof\nserver: ${audience}\nwallet: ${wallet}\nchallenge: ${challenge}`;
  await walletChallenges.getOrSet(challenge, WALLET_CHALLENGE_TTL_MS, () => ({ wallet, message }));
  return { challenge, message, expiresAt: Date.now() + WALLET_CHALLENGE_TTL_MS };
}

/**
 * Verify that the caller holds the wallet's key: `signature` must sign the message of an unused
 * challenge issued for that wallet. The challenge is spent by the attempt, valid or not.
 * @returns {Promise<boolean>}
 */
async function verifyWalletProof(wallet, challenge, signature) {
  if (![wallet, challenge, signature].every(v => typeof v === 'string' && BASE58.test(v))) return false;

  const issued = await walletChallenges.getOrSet(challenge, 0, () => null);
  walletChallenges.delete(challenge);
  if (!issued || issued.wallet !== wallet) return false;

  const publicKey = bs58.decode(wallet);
  const signatureBytes = bs58.decode(signature);
  if (publicKey.length !== nacl.sign.publicKeyLength || signatureBytes.length !== nacl.sign.signatureLength) return false;
  return nacl.sign.detached.verify(Buffer.from(issued.message), signatureBytes, publicKey);
}

/**
 * Express middleware for token-gated routes: the caller proves it holds a wallet (see
 * createWalletChallenge), and that wallet's balance must reach the feature's tier.
 * @param {string} feature - Feature to gate
 * @param {Object} options - Options
 * @param {boolean} options.bypass - Bypass check if no wallet provided
 */
function requireTokens(feature, options = {}) {
  const gate = async (req, res, next) => {
    // Get wallet from header, query, or body
    const walletAddress = req.headers['x-wallet-address'] ||
      req.query.wallet ||
      req.body?.walletAddress;

    if (!walletAddress) {
      if (options.bypass) {
        // Allow without wallet but mark as ungated
        req.tokenGate = { bypassed: true, tier: 'INITIATE' };
        return next();
      }
      return res.status(401).json({
        success: false,
        error: 'Wallet address required',
        hint: 'Provide wallet in X-Wallet-Address header or wallet query param'
      });
    }

    if (!isValidWallet(walletAddress)) {
      return res.status(400).json({ success: false, error: 'Invalid wallet address format' });
    }

    const challenge = req.headers['x-wallet-challenge'] || req.body?.walletChallenge;
    const signature = req.headers['x-wallet-signature'] || req.body?.walletSignature;
    if (!challenge || !signature) {
      return res.status(401).json({
        success: false,
        error: 'Wallet ownership proof required',
        hint: 'POST /api/federation/token-gate/challenge with the wallet, sign the returned message with the wallet key, then send X-Wallet-Challenge and X-Wallet-Signature (base58)'
      });
    }

    if (!await verifyWalletProof(walletAddress, challenge, signature)) {
      return res.status(401).json({
        success: false,
        error: 'Invalid wallet ownership proof',
        hint: 'The challenge is single-use and expires; request a new one'
      });
    }

    // The caller proved it holds the wallet: its balance may stand in for a failed read later
    const result = await checkAccess(walletAddress, feature, { remember: true });

    if (!result.allowed) {
      return res.status(403).json({
        success: false,
        error: result.error || 'Insufficient $CLAWED balance',
        details: {
          feature,
          required: result.required,
          requiredTier: result.requiredTier,
          current: result.balance,
          currentTier: result.tier,
          token: CLAWED_TOKEN.symbol,
          mint: CLAWED_TOKEN.mint
        }
      });
    }

    // Attach token gate info to request
    req.tokenGate = {
      wallet: walletAddress,
      tier: result.tier,
      balance: result.balance,
      feature
    };

    next();
  };
  gate.tokenFeature = feature; // read by scripts/federation-access-table.js
  return gate;
}

/**
 * Get token gate configuration for client
 */
function getConfig() {
  return {
    token: CLAWED_TOKEN,
    tiers: ACCESS_TIERS,
    features: FEATURE_GATES
  };
}

/**
 * Verify a wallet address is valid
 * @param {string} address - Address to verify
 * @returns {boolean}
 */
function isValidWallet(address) {
  if (!address || typeof address !== 'string') return false;
  // Solana addresses are 32-44 characters base58
  if (address.length < 32 || address.length > 44) return false;
  // Check for valid base58 characters
  return BASE58.test(address);
}

module.exports = {
  CLAWED_TOKEN,
  FEATURE_GATES,
  readClawedBalance,
  createBalanceReader,
  LAST_KNOWN_TTL_MS,
  fetchClawedBalance,
  getTierForBalance,
  checkAccess,
  createWalletChallenge,
  verifyWalletProof,
  requireTokens,
  getConfig,
  isValidWallet,
  rpcUrlFromEnv,
  rpcConnection
};
