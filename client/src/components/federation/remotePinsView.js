// Pure helpers behind remote pins of records on Pinata (the Records tab card and the record history). No React here
// so node --test can import it. `status` is the body of GET /api/federation/records/remote-pins; a job is one of its
// `jobs`.
import { formatDate } from '../../utils/format.js';

// How often the view reads the jobs again while one is active (the server asks Pinata on its own backoff)
export const REMOTE_PIN_POLL_MS = 15000;

const TAG = 'text-xs px-2 py-0.5 rounded border';
const STATES = {
  queued: { label: 'Queued', className: `${TAG} bg-info/10 text-info border-info/30` },
  searching: {
    label: 'Searching',
    className: `${TAG} bg-warning/10 text-warning border-warning/30`,
  },
  pinned: {
    label: 'Pinned on Pinata',
    className: `${TAG} bg-success/10 text-success border-success/30`,
  },
  failed: { label: 'Failed', className: `${TAG} bg-error/10 text-error border-error/30` },
};
const UNKNOWN = {
  label: 'Unknown',
  className: `${TAG} bg-surface text-text-secondary border-border`,
};

export const stateTag = state => STATES[state] ?? UNKNOWN;

export const isActive = job => job?.state === 'queued' || job?.state === 'searching';

export const anyActive = jobs => Array.isArray(jobs) && jobs.some(isActive);

export const jobFor = (status, cid) => status?.jobs?.find(job => job.cid === cid) ?? null;

// What to tell the owner about Pinata before any pin: not set up, or the plan or key cannot pin by CID; else null
export const pinataNotice = status => {
  if (!status) return null;
  if (!status.configured) return { kind: 'setup', text: status.reason };
  if (status.capability?.supported === false)
    return { kind: 'unsupported', text: status.capability.reason };
  return null;
};

// The pin action for one record: hidden (null) without Pinata set up or while a job is active or pinned; Try again
// after a failure or a refusal of the plan (it may have changed), Pin on Pinata otherwise
export const pinAction = (status, job) => {
  if (!status?.configured) return null;
  if (job && job.state !== 'failed') return null;
  const tryAgain = job?.state === 'failed' || status.capability?.supported === false;
  return { label: tryAgain ? 'Try again' : 'Pin on Pinata' };
};

// One line under a job: Pinata's own status, the API it went through and when it was last asked
export const jobDetail = job => {
  const parts = [];
  if (job?.remoteStatus && job.remoteStatus !== job.state)
    parts.push(`Pinata: ${job.remoteStatus}`);
  if (job?.api) parts.push(job.api === 'legacy' ? 'legacy pinByHash' : 'pin by CID');
  if (job?.checkedAt) parts.push(`checked ${formatDate(job.checkedAt)}`);
  else if (job?.requestedAt) parts.push(`asked ${formatDate(job.requestedAt)}`);
  return parts.join(' · ');
};

// Whether the owner must be told to keep a reachable node online for this job: while it is active and this node
// was not publicly reachable when it was asked
export const needsReachableNode = job => isActive(job) && job?.reachability?.status !== 'public';

// A CID typed into the card: trimmed; null when empty
export const typedCid = text => {
  const cid = typeof text === 'string' ? text.trim() : '';
  return cid || null;
};

// The toast after asking for a pin: a new job, one still under way, or a record (or `noun`) Pinata already holds
export const reusedPinMessage = (answer, noun = 'record') => {
  if (!answer?.reused) return `Pinata is looking for the ${noun}`;
  return answer.job?.state === 'pinned'
    ? `Pinata already holds this ${noun}. Use Check again to see whether it still does.`
    : `A remote pin of this ${noun} is already under way`;
};

// The check action for one job: Check now while it is active, Check again once pinned (Pinata may have dropped it
// since); null for a failed job or without Pinata set up
export const checkAction = (status, job) => {
  if (!status?.configured || !job) return null;
  if (isActive(job)) return { label: 'Check now' };
  if (job.state === 'pinned') return { label: 'Check again' };
  return null;
};
