// Pure helpers behind the Federation Canons tab: CID lists typed by the owner, labels for a version's status and a
// record's import outcome, and the steward line. No React here so node --test can import it.

import { formatTokens, formatTokenText } from './burnView.js';

// Classes shared by the Canons forms: 44 px touch targets on narrow screens
export const FIELD = 'form-input block w-full text-sm mt-1 min-h-[44px] sm:min-h-0';
export const SELECT = 'mt-1 [&>[role=combobox]]:min-h-[44px] sm:[&>[role=combobox]]:min-h-0';
export const BTN = 'btn btn-secondary min-h-[44px] sm:min-h-0 disabled:opacity-50';
export const COPY =
  'shrink-0 min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 flex items-center justify-center';
export const PRIMARY = 'btn btn-primary min-h-[44px] sm:min-h-0 disabled:opacity-50';

// How a subscription takes new records
export const MODE_OPTIONS = [
  { value: 'review', label: 'Review each record in the inbox' },
  { value: 'auto', label: 'Accept records automatically' },
];

// A record or canon CID as the server checks it: CIDv1 raw sha2-256 in base32
const CID = /^bafkrei[a-z2-7]{52}$/;
export const isCid = text => typeof text === 'string' && CID.test(text);

// A CID shortened for a row: the start and the end
export const shortCid = cid =>
  typeof cid === 'string' && cid.length > 20 ? `${cid.slice(0, 12)}…${cid.slice(-6)}` : cid || '';

// CIDs typed one per line (or separated by spaces or commas): the valid ones in order without repeats, and the rest
export const parseCidList = text => {
  const tokens = String(text || '')
    .split(/[\s,]+/)
    .map(t => t.trim())
    .filter(Boolean);
  const cids = [];
  const invalid = [];
  for (const token of tokens) {
    if (!isCid(token)) invalid.push(token);
    else if (!cids.includes(token)) cids.push(token);
  }
  return { cids, invalid };
};

// "1 of 1 steward signs" / "2 of 3 stewards sign"
export const stewardLine = (threshold, stewards) => {
  const n = Array.isArray(stewards) ? stewards.length : 0;
  if (!n || !threshold) return 'No stewards';
  return `${threshold} of ${n} steward${n === 1 ? '' : 's'} sign${threshold === 1 ? 's' : ''} each change`;
};

const VERSION_STATUS = {
  current: 'Current',
  superseded: 'Earlier',
  pending: 'Waiting for signatures',
  stale: 'Stale',
  counted: 'Signed',
  held: 'Held: the canon forked',
  branch: 'On a conflicting branch',
  orphaned: 'Does not follow',
};
export const versionStatusLabel = status => VERSION_STATUS[status] || status;

// What happened to a record of a subscribed canon on this server
const OUTCOMES = {
  'in-canon': 'In your memories',
  accepted: 'In your memories',
  held: 'Waiting in the inbox',
  pending: 'Waiting in the inbox',
  local: 'You already have it',
  own: 'Your own record',
  withdrawn: 'Withdrawn by its author',
  'not-root': 'Not a published record root',
  decided: 'You approved or dismissed it recently',
  blocked: 'Its author is blocked here',
  invalid: 'Not a valid record',
  full: 'Inbox full, tried again later',
  error: 'Could not fetch, tried again later',
};
export const outcomeLabel = outcome => (outcome ? OUTCOMES[outcome] || outcome : 'Not tried yet');

// How a subscription reads in a row
export const subscriptionLine = sub => {
  if (!sub?.active)
    return sub?.unsubscribedAt ? 'Unsubscribed: its memories are out of recall' : 'Not subscribed';
  const mode =
    sub.mode === 'auto' ? 'records accepted automatically' : 'each record reviewed in the inbox';
  return `Subscribed, ${mode}`;
};

// A proposal's weights as short text, e.g. "Support 2 · Burned 1,000 (verified on mainnet-beta)". A weight that
// names a network says where it was verified; one with an exact decimal `amount` is shown from that, not the number.
export const weightLine = (weights, weighers) =>
  (weighers || [])
    .filter(w => weights?.[w.id])
    .map(w => {
      const { value, detail } = weights[w.id];
      const where = detail?.network ? ` (verified on ${detail.network})` : '';
      const shown =
        typeof detail?.amount === 'string' ? formatTokenText(detail.amount) : formatTokens(value);
      return `${w.label} ${shown}${where}`;
    })
    .join(' · ');

// One branch of a fork as short text: where it leads, who signed its first version, and its date (shown only)
export const branchLine = branch => {
  const { tip, signers, createdAt } = branch;
  const who = (signers || []).map(shortCid).join(', ');
  const records = `${tip.records} record${tip.records === 1 ? '' : 's'}`;
  const date = createdAt ? ` · dated ${new Date(createdAt).toLocaleString()}` : '';
  return `Leads to version ${tip.seq} (${records}) · signed by ${who || 'nobody'}${date}`;
};
