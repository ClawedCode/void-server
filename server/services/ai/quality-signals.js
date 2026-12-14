// Owner quality signals about AI replies: data/ai/quality.jsonl, append-only, one JSON line per signal.
//
// Kinds:
//   rating         the owner marked a chat reply useful (value 'up') or a miss ('down'), or took the mark back
//                  ('none'). A later line for the same reply supersedes an earlier one.
//   branched-from  the owner forked the conversation at this reply: kept it as a place to continue from.
//   re-asked       the owner forked back to before the question this reply answered, to ask again.
//
// A line names the chat, the reply, when the reply was written, and the preset and model that wrote it. Message
// text is never written here.
//
// Lines are only appended. Reports read the file incrementally: what was appended since the last read, kept in
// memory as the newest signal per reply and kind. Past COMPACT_BYTES the whole file is moved to
// quality-<UTC stamp>.jsonl beside it, kept as the full history, and quality.jsonl starts again with just the
// newest signal per reply and kind, so the report stays the same and no judgment is lost.
const fs = require('fs');
const path = require('path');
const { dataPath } = require('../../utils/data-dir');
const { withLock, writeFileAtomic } = require('../../lib/atomic-json');
const { getBranchMessages } = require('../chat-tree');
const { foldSignal } = require('./quality-report');
const { parseLine } = require('./usage-ledger');

const fsp = fs.promises;
const COMPACT_BYTES = 8 * 1024 * 1024;
const NEWLINE = 0x0a;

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

// Parsed lines of a chunk of the file; a corrupt line is skipped (usage-ledger.js parseLine)
const parseLines = (text) => text.split('\n').map(parseLine).filter(Boolean);

const readBytes = async (file, start, end) => {
  const chunks = [];
  for await (const chunk of fs.createReadStream(file, { start, end: end - 1 })) chunks.push(chunk);
  return Buffer.concat(chunks);
};

const createQualitySignals = ({
  file = dataPath('ai', 'quality.jsonl'),
  compactBytes = COMPACT_BYTES,
  now = Date.now,
  log = console.log,
} = {}) => {
  // Appends, reads and compaction of the file take turns
  const lock = `quality-signals:${path.resolve(file)}`;
  let cache = null; // { ino, size: bytes read, latest: Map }

  // Under the lock: bring the cache up to date with the file and return the newest signal per reply and kind
  const refresh = async () => {
    const stat = await fsp.stat(file).catch(() => null);
    if (!stat) {
      cache = null;
      return [];
    }
    // A file replaced or shortened behind our back is read again from the start
    if (!cache || cache.ino !== stat.ino || stat.size < cache.size) cache = { ino: stat.ino, size: 0, latest: new Map() };
    if (stat.size > cache.size) {
      const bytes = await readBytes(file, cache.size, stat.size);
      const complete = bytes.lastIndexOf(NEWLINE) + 1; // a line still being written is read next time
      for (const line of parseLines(bytes.subarray(0, complete).toString('utf8'))) foldSignal(cache.latest, line);
      cache.size += complete;
    }
    return [...cache.latest.values()];
  };

  // Under the lock: keep the full file as history and start it again with the newest signals only
  const compact = async () => {
    const latest = (await refresh()).sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
    const stamp = new Date(now()).toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
    const archive = path.join(path.dirname(file), `quality-${stamp}.jsonl`);
    await fsp.rename(file, archive);
    await writeFileAtomic(file, latest.map((l) => `${JSON.stringify(l)}\n`).join(''));
    cache = null;
    log(`📦 Quality signals compacted: history kept in ${path.basename(archive)}, ${latest.length} current signals`);
  };

  // Never throws: a lost signal must not fail the chat action it describes.
  const record = (input) => {
    const line = buildSignalLine(input);
    if (!line) return Promise.resolve();
    return withLock(lock, async () => {
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.appendFile(file, `${JSON.stringify(line)}\n`);
      const { size } = await fsp.stat(file);
      if (size > compactBytes) await compact();
    }).catch((err) => log(`⚠️ Quality signal not recorded: ${err.message}`));
  };
  // One after another, so the lines land in the order given
  const recordAll = async (inputs) => {
    for (const input of inputs) await record(input);
  };
  // The newest signal of each kind about each reply, whatever its date: a reply's signals are placed in time by
  // replyTs, not by when they were given.
  const readLatest = () => withLock(lock, refresh);
  return { record, recordAll, readLatest };
};

// The app-wide signal log at data/ai/quality.jsonl.
const qualitySignals = createQualitySignals();

module.exports = { RATINGS, buildSignalLine, signalFor, forkSignals, createQualitySignals, qualitySignals };
