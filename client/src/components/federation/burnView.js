// Pure helpers behind record burns (ADR 0027): amounts, the burn badge of a record, its endorsements (burns by other
// wallets backing it, ADR 0036), the confirmation rows and the burn settings check. No React here so node --test can
// import it.

export const CLAWED_MINT = 'ELusVXzUPHyAuPB3M7qemr2Y2KshiWnGXauK17XYpump';
export const KINDS = ['publish', 'patch', 'invalidate', 'annotate'];
export const KIND_LABELS = {
  publish: 'Publish',
  patch: 'Patch',
  invalidate: 'Withdrawal',
  annotate: 'Note',
};
export const NETWORKS = ['mainnet-beta', 'devnet', 'testnet', 'localnet'];
const AMOUNT = /^\d{1,12}(\.\d{1,12})?$/;
const BASE58_KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

// 1,000 or 1,234.5; up to 6 decimals
export const formatTokens = amount =>
  Number.isFinite(amount) ? amount.toLocaleString('en-US', { maximumFractionDigits: 6 }) : '0';

// An exact decimal amount as text ('1250.5') with grouping and every decimal kept: '1,250.5'
export const formatTokenText = text => {
  const [whole, frac] = String(text).split('.');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${frac ? `.${frac}` : ''}`;
};

// What the burned token is called: $CLAWED for its mint, else a short form of the mint
export const tokenLabel = mint =>
  !mint || mint === CLAWED_MINT ? '$CLAWED' : `tokens of ${mint.slice(0, 4)}…${mint.slice(-4)}`;

// The badge for a record's burn weight (GET history `burns[cid]`): tone is success, warning or muted
export const burnBadge = (weight, mint) => {
  if (!weight) return null;
  const token = tokenLabel(mint);
  if (weight.verified) {
    return weight.meetsMinimum
      ? {
          tone: 'success',
          label: `Burned ${formatTokens(weight.amount)} ${token}`,
          title: 'Verified on chain',
        }
      : {
          tone: 'muted',
          label: `Burned ${formatTokens(weight.amount)} ${token}`,
          title: `Verified on chain, under the ${formatTokens(weight.minimum)} minimum for this kind of record`,
        };
  }
  if (weight.pending?.length) {
    return {
      tone: 'warning',
      label: 'Burn pending',
      title: 'A burn is waiting to be finalized on chain',
    };
  }
  return { tone: 'muted', label: 'Unburned', title: 'No verified burn for this record' };
};

// The endorsement badge of a record's burn weight: what other wallets burned to back it (ADR 0036), apart from the
// author's burn. null when no wallet backed it (or the server sent no endorsements: an older server).
export const endorsementBadge = (weight, mint) => {
  const backing = weight?.endorsements;
  if (!backing?.wallets) return null;
  const wallets = `${backing.wallets} ${backing.wallets === 1 ? 'wallet' : 'wallets'}`;
  return {
    tone: 'muted',
    label: `Backed ${formatTokens(backing.amount)} ${tokenLabel(mint)} by ${wallets}`,
    title:
      "Burned by other wallets to back this record, verified on chain. Backing orders records after their author's own burn; it never counts toward the author's minimum.",
  };
};

// The wallets of this server a record by `author` can be backed from (GET burns/settings `wallet.addresses`), while
// burning is on. None for a record a wallet here signed: that one is burned for as its author, never backed.
export const backingWallets = (overview, author) => {
  const addresses = overview?.wallet?.addresses;
  if (overview?.settings?.burning !== true || !Array.isArray(addresses) || !author) return [];
  if (addresses.some(a => a.publicKey === author)) return [];
  return addresses;
};

// Exactly what a burn will do, as the confirmation shows it
export const quoteRows = quote => {
  const token = tokenLabel(quote.mint);
  return [
    ...(quote.backing ? [['Backing a record by', quote.author]] : []),
    ['Amount to burn', `${quote.amount} ${token}`],
    ['Token mint', quote.mint],
    ['From wallet', quote.wallet],
    ['Network', quote.network],
    ['Memo', quote.memo],
    ['Balance now', `${formatTokens(quote.balance)} ${token}`],
    ['Balance after', `${formatTokens(quote.balanceAfter)} ${token}`],
  ];
};

// The confirmation the burn route needs: the four values the owner saw, unchanged
export const confirmOf = quote => ({
  amount: quote.amount,
  mint: quote.mint,
  wallet: quote.wallet,
  network: quote.network,
});

// null when the amount text can be sent as a burn amount, else a sentence
export const amountProblem = (text, minimum) => {
  const value = String(text ?? '').trim();
  if (!AMOUNT.test(value) || !(Number(value) > 0)) return 'Enter an amount above 0.';
  if (minimum !== undefined && Number(value) < Number(minimum)) {
    return `The minimum for this record is ${minimum}.`;
  }
  return null;
};

// null when the burn settings draft can be saved, else a sentence for the owner
export const burnSettingsProblem = draft => {
  if (!draft || typeof draft !== 'object') return 'The settings are missing.';
  if (!NETWORKS.includes(draft.network)) return 'Choose a network.';
  if (!BASE58_KEY.test(draft.mint || '')) return 'The mint must be a base58 address.';
  for (const kind of KINDS) {
    if (amountProblem(draft.amounts?.[kind])) {
      return `The ${KIND_LABELS[kind].toLowerCase()} amount must be a number above 0.`;
    }
  }
  return null;
};

// What the burn dialog does with the answer to POST .../burn ({ body } or { err } from apiJson). Only a 409 (an
// expired or used quote, changed settings, another network) asks for a new quote: nothing was signed. Any other
// refusal (400, 401, 403, 404) is shown as is: nothing was signed either. Every other failure (a 5xx, a dropped
// connection) may have come after the transaction was sent, so the owner is told a burn may be pending and how to
// check it, never handed a fresh quote as if nothing happened.
const REFUSED = new Set([400, 401, 403, 404]);
export const burnOutcome = ({ body, err }) => {
  if (err) {
    if (err.status === 409) return { kind: 'requote', message: err.message };
    if (REFUSED.has(err.status)) return { kind: 'refused', message: err.message };
    return { kind: 'unknown', message: err.message, tx: err.data?.tx ?? null, explorerUrl: null };
  }
  const { state, sent, tx, explorerUrl } = body;
  if (sent === 'failed' || state === 'failed') return { kind: 'failed', tx };
  if (state === 'verified') return { kind: 'verified', tx, explorerUrl };
  if (sent === 'unknown') return { kind: 'unknown', message: null, tx, explorerUrl };
  return { kind: 'sent', tx, explorerUrl };
};

// The burn badge of a memory inbox item (GET /api/memories/inbox `recordBurns`): only a record item has one. None
// when the server sent no burns (an older server) or none for that record; "Burn unknown" when the ledger could not
// be read.
export const inboxBurnBadge = (item, recordBurns) => {
  const cid = item?.kind === 'record' ? item.source?.cid : null;
  if (!cid || !recordBurns) return null;
  if (recordBurns.error) return { tone: 'muted', label: 'Burn unknown', title: recordBurns.error };
  const badge = burnBadge(recordBurns.weights?.[cid], recordBurns.mint);
  if (!badge || badge.label !== 'Unburned') return badge;
  return {
    ...badge,
    title: 'No verified burn: an unburned record is still valid, it just ranks lower',
  };
};
