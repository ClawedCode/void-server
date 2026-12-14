// Owner quality signals about AI replies: data/ai/quality.jsonl, append-only, one JSON line per signal.
//
// Kinds:
//   rating         the owner marked a chat reply useful (value 'up') or a miss ('down'), or took the mark back
//                  ('none'). A later line for the same reply supersedes an earlier one; no line is ever removed.
//   branched-from  the owner forked the conversation at this reply: kept it as a place to continue from.
//   re-asked       the owner forked back to before the question this reply answered, to ask again.
//
// A line names the chat, the reply, when the reply was written, and the preset and model that wrote it. Message
// text is never written here.
const { dataPath } = require('../../utils/data-dir');
const { createLedger } = require('./usage-ledger');
const { getBranchMessages } = require('../chat-tree');

const KINDS = Object.freeze(['rating', 'branched-from', 're-asked']);
const RATINGS = Object.freeze(['up', 'down', 'none']);
const ID_MAX = 128;

const str = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : undefined);

// The preset and model that wrote a stored chat reply (a configured fallback may have answered for the chat's preset).
const replyAuthor = (msg) => ({
  preset: str(msg?.servedBy, 64) || str(msg?.provider, 64),
  model: str(msg?.model, 128),
});

// Whitelist: only these fields reach the file, whatever the caller passes.
const buildSignalLine = (input = {}) => {
  if (!KINDS.includes(input.kind)) return null;
  if (input.kind === 'rating' && !RATINGS.includes(input.value)) return null;
  const line = {
    ts: str(input.ts, 40) || new Date().toISOString(),
    kind: input.kind,
    value: input.kind === 'rating' ? input.value : undefined,
    chatId: str(input.chatId, ID_MAX),
    messageId: str(input.messageId, ID_MAX),
    replyTs: str(input.replyTs, 40),
    preset: str(input.preset, 64),
    model: str(input.model, 128),
  };
  if (!line.chatId || !line.messageId) return null;
  return Object.fromEntries(Object.entries(line).filter(([, v]) => v !== undefined));
};

// A signal about one stored reply
const signalFor = (kind, chatId, msg, extra = {}) => ({
  kind,
  chatId,
  messageId: msg.id,
  replyTs: msg.timestamp,
  ...replyAuthor(msg),
  ...extra,
});

/**
 * The signals a fork at forkPointMessageId gives, read from the chat before the branch is added: the fork point
 * itself when it is a reply (branched-from), and the reply that followed it on the branch being left, two steps
 * on (fork point -> the owner's next question -> its reply), which the owner is about to ask again (re-asked).
 */
const forkSignals = (chat, chatId, forkPointMessageId) => {
  const forkPoint = chat?.messages?.[forkPointMessageId];
  if (!forkPoint) return [];
  const signals = [];
  if (forkPoint.role === 'assistant') signals.push(signalFor('branched-from', chatId, forkPoint));

  const path = getBranchMessages(chat, chat.activeBranchId);
  const at = path.findIndex((m) => m.id === forkPointMessageId);
  const [question, reply] = at === -1 ? [] : [path[at + 1], path[at + 2]];
  if (question?.role === 'user' && reply?.role === 'assistant') signals.push(signalFor('re-asked', chatId, reply));
  return signals;
};

const createQualitySignals = ({ file = dataPath('ai', 'quality.jsonl'), ...ledgerDeps } = {}) => {
  const ledger = createLedger({ file, ...ledgerDeps });
  // Never throws (the ledger logs a failed write): a lost signal must not fail the chat action it describes.
  const record = (input) => {
    const line = buildSignalLine(input);
    return line ? ledger.record(line) : Promise.resolve();
  };
  // One after another, so the lines land in the order given
  const recordAll = async (inputs) => {
    for (const input of inputs) await record(input);
  };
  // Every line, whatever its date: a reply's signals are placed in time by replyTs, not by when they were given.
  const readAll = () => ledger.read({ from: -Infinity, to: Infinity });
  return { record, recordAll, readAll };
};

// The app-wide signal log at data/ai/quality.jsonl.
const qualitySignals = createQualitySignals();

module.exports = { RATINGS, buildSignalLine, signalFor, forkSignals, createQualitySignals, qualitySignals };
