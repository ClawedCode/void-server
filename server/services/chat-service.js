/**
 * Chat Service
 * Chat sessions on disk: data/chats/<id>/chat.json (schema v2, a message tree with branches, see
 * chat-tree.js) and the per-turn debug logs under data/chats/<id>/turns/.
 *
 * - Every read and write is async. A change runs under the chat's lock (load, apply, save), so two
 *   writers to one chat (a turn in flight and a rename, two tabs) never lose each other's work.
 * - listChats answers from data/chat-index.json, a cache of each chat's list entry. It is checked
 *   against the chat files on every call and rebuilt from them where missing or out of date.
 * - Turn logs keep the most recent turns of a chat (chat settings: turnLogs.keep).
 */

const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { dataPath } = require('../utils/data-dir');
const { readJson, writeJsonAtomic, withLock } = require('../lib/atomic-json');
const { HttpError } = require('../lib/http-error');
const { isSpaceId } = require('./memory-scope');
const chatTree = require('./chat-tree');
const { getChatSettings } = require('./chat-settings');
const { qualitySignals, forkSignals, signalFor, RATINGS } = require('./ai/quality-signals');

const { CURRENT_SCHEMA_VERSION, MAIN_BRANCH_ID } = chatTree;

const CHATS_DIR = dataPath('chats');
const INDEX_PATH = dataPath('chat-index.json');
const INDEX_VERSION = 1;
const INDEX_LOCK = 'chat-index';
// Chats read at once when the index is rebuilt: bounds the memory held by files being parsed
const INDEX_READ_CONCURRENCY = 8;
const TURN_FILES = ['request', 'response', 'memory'];

// ============================================================================
// Paths
// ============================================================================

// A chat id is a single path segment; anything else is an unknown chat
const isChatId = (id) => typeof id === 'string' && id !== '' && id !== '.' && id !== '..' && !/[/\\\0]/.test(id);

const getChatDir = (chatId) => path.join(CHATS_DIR, chatId);
const getChatPath = (chatId) => path.join(getChatDir(chatId), 'chat.json');
// Pre-folder layout: one <id>.json per chat
const getLegacyPath = (chatId) => path.join(CHATS_DIR, `${chatId}.json`);
const getTurnsDir = (chatId) => path.join(getChatDir(chatId), 'turns');
const getTurnDir = (chatId, turnNumber) => path.join(getTurnsDir(chatId), String(turnNumber).padStart(4, '0'));

const exists = (file) => fsp.access(file).then(() => true, () => false);

const notFoundMessage = (chatId) => `Chat "${chatId}" not found`;
const notFound = (chatId) => ({ success: false, error: notFoundMessage(chatId) });

// ============================================================================
// Loading and saving one chat
// ============================================================================

const withChatLock = (chatId, fn) => withLock(`chat:${chatId}`, fn);
// A chat's turn logs are written, pruned and removed one at a time
const withTurnsLock = (chatId, fn) => withLock(`chat-turns:${chatId}`, fn);

// Chats written since listChats last read them: their index entries are out of date whatever the file stat says
const changedSinceListed = new Set();

async function saveChat(chatId, chat) {
  await writeJsonAtomic(getChatPath(chatId), chat);
  changedSinceListed.add(chatId);
}

/**
 * Under the chat's lock: move a pre-folder <id>.json to <id>/chat.json. Returns its data, or null when there is none.
 */
async function migrateChatToFolder(chatId) {
  const legacyPath = getLegacyPath(chatId);
  const data = await readJson(legacyPath, null);
  if (data === null) return null;

  await writeJsonAtomic(getChatPath(chatId), data);
  await fsp.mkdir(getTurnsDir(chatId), { recursive: true });
  await fsp.unlink(legacyPath);

  console.log(`📦 Migrated chat ${chatId} to folder format`);
  return data;
}

/**
 * Under the chat's lock: the chat in the current layout and schema (migrated and saved first if it was not), or null.
 */
async function loadChat(chatId) {
  if (!isChatId(chatId)) return null;

  const stored = await readJson(getChatPath(chatId), null) ?? await migrateChatToFolder(chatId);
  if (!stored || stored.schemaVersion === CURRENT_SCHEMA_VERSION) return stored;

  const chat = chatTree.migrateToTreeStructure(stored);
  await saveChat(chatId, chat);
  return chat;
}

/**
 * Get full chat with messages (auto-migrates to v2 schema)
 */
async function getChat(chatId) {
  if (!isChatId(chatId)) return null;

  // A write replaces the file in one rename, so a read needs no lock
  const chat = await readJson(getChatPath(chatId), null);
  if (chat?.schemaVersion === CURRENT_SCHEMA_VERSION) return chat;

  // Missing (it may be in the old layout) or an old schema: migrating writes, so it takes the lock
  return withChatLock(chatId, () => loadChat(chatId));
}

/**
 * Change a chat: under its lock, load it, apply change(chat) and save. change returns the result;
 * { success: false } or a throw leaves the chat as it was. A missing chat returns { success: false },
 * or throws a 404 HttpError with { throwIfMissing: true }.
 */
function mutateChat(chatId, change, { throwIfMissing = false } = {}) {
  return withChatLock(chatId, async () => {
    const chat = await loadChat(chatId);
    if (!chat && throwIfMissing) throw new HttpError(404, notFoundMessage(chatId));
    if (!chat) return notFound(chatId);

    const result = change(chat);
    if (result.success !== false) await saveChat(chatId, chat);
    return result;
  });
}

// ============================================================================
// Chat list (metadata index)
// ============================================================================

// What listChats returns for a chat, as JSON stores it (no undefined fields): the same fresh or read from the index
function listEntry(data) {
  return JSON.parse(JSON.stringify({
    id: data.id,
    templateId: data.templateId,
    title: data.title,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
    // v2: messages is an object; v1: an array
    messageCount: data.schemaVersion === CURRENT_SCHEMA_VERSION
      ? Object.keys(data.messages || {}).length
      : (data.messages?.length || 0),
    providerOverride: data.providerOverride,
    space: data.space,
    branchCount: data.branches?.length || 1
  }));
}

const sameFile = (entry, stat) =>
  entry.size === stat.size && entry.mtimeMs === stat.mtimeMs && entry.ino === stat.ino;

// The stored index entries by chat id; empty when the file is missing, unreadable or from another version
async function readIndex() {
  const index = await readJson(INDEX_PATH, null).catch(() => null);
  const usable = index?.version === INDEX_VERSION && index.chats && typeof index.chats === 'object';
  return usable ? index.chats : {};
}

// Runs fn over items, at most `limit` at a time
async function eachLimit(items, limit, fn) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

// Chat ids on disk. Chats still in the pre-folder layout are moved into folders first; one that cannot be moved is left as it is.
async function chatIdsOnDisk() {
  await fsp.mkdir(CHATS_DIR, { recursive: true });
  const ids = new Set();

  for (const entry of await fsp.readdir(CHATS_DIR, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      ids.add(entry.name);
    } else if (entry.name.endsWith('.json')) {
      const chatId = entry.name.slice(0, -'.json'.length);
      await withChatLock(chatId, async () => {
        if (!(await exists(getChatPath(chatId)))) await migrateChatToFolder(chatId);
      }).catch(err => console.log(`⚠️ Chat ${chatId} is not listed: ${entry.name} could not be moved into a folder (${err.message})`));
      ids.add(chatId);
    }
  }

  return [...ids];
}

/**
 * The index entry for a chat: the stored one while chat.json is the file it was built from,
 * otherwise rebuilt from chat.json. null when the chat cannot be listed.
 */
async function indexEntry(chatId, stored) {
  const changed = changedSinceListed.delete(chatId);
  const chatPath = getChatPath(chatId);

  // Stat before read: a write landing in between leaves an entry that no longer matches the file
  const stat = await fsp.stat(chatPath).catch(() => null);
  if (!stat) return null; // a folder without a chat
  if (!changed && stored?.meta && sameFile(stored, stat)) return stored;

  const data = await readJson(chatPath, null).catch((err) => {
    console.log(`⚠️ Chat ${chatId} is not listed: chat.json could not be read (${err.message})`);
    return null;
  });
  if (!data || typeof data !== 'object') return null;

  return { size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino, meta: listEntry(data) };
}

/**
 * List all chat sessions (metadata only, no messages)
 */
function listChats() {
  // One run at a time: each sees the index the one before it saved
  return withLock(INDEX_LOCK, async () => {
    const ids = await chatIdsOnDisk();
    const stored = await readIndex();
    const entries = new Map(ids.map(id => [id, null]));

    await eachLimit(ids, INDEX_READ_CONCURRENCY, async (id) => {
      entries.set(id, await indexEntry(id, stored[id]));
    });

    const chats = Object.fromEntries([...entries].filter(([, entry]) => entry));
    const unchanged = Object.keys(chats).length === Object.keys(stored).length
      && Object.keys(chats).every(id => chats[id] === stored[id]);
    if (!unchanged) {
      // The index is only a cache: failing to save it costs the next call a rebuild, nothing else
      await writeJsonAtomic(INDEX_PATH, { version: INDEX_VERSION, chats })
        .catch(err => console.log(`⚠️ Chat index not saved: ${err.message}`));
    }

    // Sort by updatedAt descending (most recent first)
    return Object.values(chats)
      .map(entry => entry.meta)
      .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  });
}

// ============================================================================
// Chat CRUD
// ============================================================================

// A chat's space (memory-scope.js): unset, or an id of 1-64 letters, digits, _ . @ -
const spaceError = (space) => (space === null || isSpaceId(space)
  ? null
  : 'space must be 1-64 letters, digits, _ . @ or - (or null for no space)');

/**
 * Create a new chat session (v2 schema with tree structure)
 */
async function createChat(templateId, title = null, providerOverride = null, space = null) {
  if (space !== null && space !== undefined && spaceError(space)) {
    return { success: false, status: 400, error: spaceError(space) };
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  const chat = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id,
    templateId,
    title: title || `Chat ${new Date().toLocaleDateString()}`,
    createdAt: now,
    updatedAt: now,
    providerOverride,
    ...(space && { space }),
    messages: {},
    branches: [chatTree.mainBranch(now)],
    activeBranchId: MAIN_BRANCH_ID
  };

  await fsp.mkdir(getTurnsDir(id), { recursive: true });
  await saveChat(id, chat);

  console.log(`💬 Created chat: ${chat.title} (${id})`);
  return { success: true, chat };
}

/**
 * Update chat metadata
 */
function updateChat(chatId, updates) {
  return mutateChat(chatId, (chat) => {
    const invalidSpace = updates.space !== undefined && spaceError(updates.space);
    if (invalidSpace) return { success: false, status: 400, error: invalidSpace };

    // Only allow updating certain fields
    const allowedUpdates = ['title', 'templateId', 'providerOverride'];
    for (const key of allowedUpdates) {
      if (updates[key] !== undefined) {
        chat[key] = updates[key];
      }
    }
    if (updates.space !== undefined) {
      if (updates.space === null) delete chat.space;
      else chat.space = updates.space;
    }

    chat.updatedAt = new Date().toISOString();

    console.log(`✏️ Updated chat: ${chat.title}`);
    return { success: true, chat };
  });
}

/**
 * Delete a chat session (its folder with the turn logs, or its pre-folder file)
 */
function deleteChat(chatId) {
  if (!isChatId(chatId)) return Promise.resolve(notFound(chatId));

  return withChatLock(chatId, async () => {
    const [legacy, current] = [getLegacyPath(chatId), getChatPath(chatId)];
    const file = (await exists(legacy)) ? legacy : (await exists(current)) ? current : null;
    if (!file) return notFound(chatId);

    // The title is only for the message: an unreadable chat can still be deleted
    const chat = await readJson(file, null).catch(() => null);
    const title = chat?.title ?? chatId;

    await fsp.rm(getLegacyPath(chatId), { force: true });
    // Not while a turn log is being written: the write would put the folder back
    await withTurnsLock(chatId, () => fsp.rm(getChatDir(chatId), { recursive: true, force: true }));
    changedSinceListed.delete(chatId);

    console.log(`🗑️ Deleted chat: ${title}`);
    return { success: true, message: `Deleted chat "${title}"` };
  });
}

// ============================================================================
// Message Management
// ============================================================================

/**
 * Add a message to a chat (v2: tree structure with branch support)
 *
 * @param {string} chatId - The chat ID
 * @param {object} message - Message object with role, content, and optional metadata
 * @param {object} options - Optional: { parentId, branchId }
 *   - parentId: Explicitly set parent (otherwise uses active branch tip)
 *   - branchId: Target branch (otherwise uses active branch)
 */
function addMessage(chatId, message, options = {}) {
  return mutateChat(chatId, chat => chatTree.addMessage(chat, message, options));
}

/**
 * Get messages from a chat for a specific branch
 * Returns linear message array from root to branch tip
 */
async function getMessages(chatId, options = {}) {
  const chat = await getChat(chatId);
  if (!chat) return notFound(chatId);

  const { limit, offset = 0, branchId } = options;
  const targetBranchId = branchId || chat.activeBranchId;

  // Linear path from root to the branch tip
  const all = chatTree.getBranchMessages(chat, targetBranchId);
  let messages = offset > 0 ? all.slice(offset) : all;
  if (limit) messages = messages.slice(0, limit);

  return {
    success: true,
    messages,
    total: all.length,
    branchId: targetBranchId
  };
}

/**
 * Rate an AI reply: 'up' (useful), 'down' (a miss) or 'none' (take the rating back). The rating is kept on the
 * message (rating, ratedAt) and appended to the quality signal log, where a later rating supersedes an earlier one.
 * Throws an HttpError: 400 for a bad value or a message that is not a reply, 404 for a missing chat or message.
 */
async function rateMessage(chatId, messageId, value) {
  if (!RATINGS.includes(value)) throw new HttpError(400, `rating must be one of: ${RATINGS.join(', ')}`);

  let rated = null;
  const result = await mutateChat(chatId, (chat) => {
    const msg = Object.hasOwn(chat.messages || {}, messageId) ? chat.messages[messageId] : null;
    if (!msg) throw new HttpError(404, `Message "${messageId}" not found`);
    if (msg.role !== 'assistant') throw new HttpError(400, 'Only AI replies can be rated');

    // An annotation, not a turn: the chat's updatedAt (its place in the chat list) stays as it is
    if (value === 'none') {
      delete msg.rating;
      delete msg.ratedAt;
    } else {
      msg.rating = value;
      msg.ratedAt = new Date().toISOString();
    }
    rated = msg;
    return { success: true, message: msg };
  }, { throwIfMissing: true });

  await qualitySignals.record(signalFor('rating', chatId, rated, { value }));
  return result;
}

/**
 * Clear all messages in a chat (resets all branches to empty) and remove its turn logs, whose
 * prompts would otherwise stay listed and turn numbers restart over them
 */
async function clearMessages(chatId) {
  const result = await mutateChat(chatId, chatTree.clearMessages);
  // Under the turns lock, so a log being written finishes first
  if (result.success !== false) await withTurnsLock(chatId, () => fsp.rm(getTurnsDir(chatId), { recursive: true, force: true }));
  return result;
}

/**
 * Store the conversation-fold state for one branch (see chat-fold.js). Applied to the chat as it is
 * now, so a write made while a summary was being generated is kept. null removes the branch's state.
 */
function setFoldState(chatId, branchId, state) {
  return mutateChat(chatId, chat => chatTree.setFoldState(chat, branchId, state));
}

/**
 * Get chat history formatted for prompt injection (branch-aware)
 * Returns array of formatted messages for the active branch
 */
async function getChatHistory(chatId, maxMessages = 20, branchId = null) {
  const chat = await getChat(chatId);
  if (!chat) return [];

  // Last N messages of the branch
  return chatTree.getBranchMessages(chat, branchId || chat.activeBranchId)
    .slice(-maxMessages)
    .map(msg => `${msg.role === 'user' ? 'User' : 'Assistant'}: ${msg.content}`);
}

/**
 * Export chat to different formats (branch-aware)
 */
async function exportChat(chatId, format = 'json', branchId = null) {
  const chat = await getChat(chatId);
  if (!chat) return notFound(chatId);

  if (format === 'markdown') {
    const targetBranchId = branchId || chat.activeBranchId;
    const branch = chat.branches.find(b => b.id === targetBranchId);
    const branchMessages = chatTree.getBranchMessages(chat, targetBranchId);

    let md = `# ${chat.title}\n\n`;
    md += `Template: ${chat.templateId}\n`;
    md += `Created: ${chat.createdAt}\n`;
    md += `Branch: ${branch?.name || 'Main'} (${branchMessages.length} messages)\n\n`;
    md += `---\n\n`;

    for (const msg of branchMessages) {
      const role = msg.role === 'user' ? '**User**' : '**Assistant**';
      md += `${role}:\n\n${msg.content}\n\n`;
    }

    return { success: true, format: 'markdown', content: md };
  }

  // Default: JSON (full chat including all branches). A reply's reasoning stays in the chat's own file: an export
  // carries what was said, not the model's working
  const messages = Object.fromEntries(Object.entries(chat.messages || {})
    .map(([id, { thinking: _thinking, ...msg }]) => [id, msg]));
  return { success: true, format: 'json', content: JSON.stringify({ ...chat, messages }, null, 2) };
}

// ============================================================================
// Branch Management
// ============================================================================

/**
 * Create a new branch forking from a specific message. Throws a 404 HttpError for a missing chat or fork point.
 * The fork is also a quality signal about the replies around the fork point (ai/quality-signals.js).
 */
async function createBranch(chatId, options = {}) {
  let signals = [];
  const result = await mutateChat(chatId, (chat) => {
    // Read before the branch is added: the signals describe the branch being left
    signals = forkSignals(chat, chatId, options.forkPointMessageId);
    return chatTree.createBranch(chat, options);
  }, { throwIfMissing: true });
  await qualitySignals.recordAll(signals);
  return result;
}

// "Try again N": one more than the highest N among the chat's branch names and the replies the question already has
function retryBranchName(chat, question) {
  const replies = chatTree.getChildren(chat, question.id).filter(m => m.role === 'assistant').length;
  const named = chat.branches
    .map(b => /^Try again (\d+)$/.exec(b.name || '')?.[1])
    .filter(Boolean)
    .map(Number);
  return `Try again ${Math.max(replies, ...named) + 1}`;
}

// A new branch forked at the question, named for a retry (not made active)
const addRetryBranch = (chat, question) =>
  chatTree.createBranch(chat, { forkPointMessageId: question.id, name: retryBranchName(chat, question) }).branch;

/**
 * Start a "try again" on an AI reply: a new branch forked at the question the reply answered, for
 * prompt-executor.retryReply to answer. The branch is not made active until its reply lands (finishRetry), so
 * messages sent meanwhile keep going to the branch the owner is on. Returns { chat, branch, reply, question }.
 * Throws an HttpError: 404 for a missing chat or message, 400 for a message that is not an AI reply answering a
 * question. Nothing is recorded as a quality signal here: the retry does that once it has an answer.
 */
function startRetry(chatId, replyId) {
  return mutateChat(chatId, (chat) => {
    const reply = Object.hasOwn(chat.messages || {}, replyId) ? chat.messages[replyId] : null;
    if (!reply) throw new HttpError(404, `Message "${replyId}" not found`);
    if (reply.role !== 'assistant') throw new HttpError(400, 'Only AI replies can be tried again');
    const question = reply.parentId ? chat.messages[reply.parentId] : null;
    if (question?.role !== 'user') throw new HttpError(400, 'This reply does not answer a message');

    return { success: true, chat, branch: addRetryBranch(chat, question), reply, question };
  }, { throwIfMissing: true });
}

/**
 * Store a retry's reply as a child of the question, on the retry branch, and make that branch active. Should the
 * branch no longer end at the question (something was added to it meanwhile), or be gone, the reply goes on a
 * fresh retry branch instead, so nothing already there moves. Returns { success, message, chat, branch }; a
 * missing chat or question is a 404 HttpError.
 */
function finishRetry(chatId, branchId, questionId, message) {
  return mutateChat(chatId, (chat) => {
    const question = Object.hasOwn(chat.messages || {}, questionId) ? chat.messages[questionId] : null;
    if (!question) throw new HttpError(404, `Message "${questionId}" not found`);

    let branch = chat.branches.find(b => b.id === branchId);
    if (branch?.tipMessageId !== questionId) branch = addRetryBranch(chat, question);
    const added = chatTree.addMessage(chat, message, { branchId: branch.id, parentId: questionId });
    chatTree.setActiveBranch(chat, branch.id);
    return { success: true, message: added.message, chat, branch };
  }, { throwIfMissing: true });
}

/**
 * Undo startRetry after a failed attempt: remove the retry branch while it still ends at its fork point (nothing
 * was added to it). Never throws.
 */
function abandonRetry(chatId, branchId) {
  return mutateChat(chatId, (chat) => {
    const branch = chat.branches.find(b => b.id === branchId);
    if (!branch || branch.tipMessageId !== branch.forkPointMessageId) return { success: false };
    return chatTree.deleteBranch(chat, branchId, false);
  }).catch(err => {
    console.log(`⚠️ Empty retry branch ${branchId} of chat ${chatId} was not removed: ${err.message}`);
    return { success: false };
  });
}

/**
 * Switch to a different branch
 */
function setActiveBranch(chatId, branchId) {
  return mutateChat(chatId, chat => chatTree.setActiveBranch(chat, branchId));
}

/**
 * Update branch metadata
 */
function updateBranch(chatId, branchId, updates) {
  return mutateChat(chatId, chat => chatTree.updateBranch(chat, branchId, updates));
}

/**
 * Delete a branch (and optionally its messages). Throws an HttpError: 404 for a missing chat or branch,
 * 400 for the main branch.
 */
function deleteBranch(chatId, branchId, deleteMessages = false) {
  return mutateChat(chatId, chat => chatTree.deleteBranch(chat, branchId, deleteMessages), { throwIfMissing: true });
}

/**
 * List all branches for a chat
 */
async function listBranches(chatId) {
  const chat = await getChat(chatId);
  if (!chat) return notFound(chatId);

  return { success: true, branches: chatTree.listBranches(chat) };
}

// ============================================================================
// Turn Logging (Debug Info)
// ============================================================================

// The logged turns of a chat, most recently written first: [{ turn, mtimeMs }]
async function readTurnDirs(chatId) {
  const turnsDir = getTurnsDir(chatId);
  const entries = await fsp.readdir(turnsDir, { withFileTypes: true }).catch(() => []);

  const turns = await Promise.all(entries
    .filter(entry => entry.isDirectory() && /^\d+$/.test(entry.name))
    .map(async (entry) => {
      const stat = await fsp.stat(path.join(turnsDir, entry.name)).catch(() => null);
      return stat && { turn: parseInt(entry.name, 10), name: entry.name, mtimeMs: stat.mtimeMs };
    }));

  return turns.filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs || b.turn - a.turn);
}

// Remove all but the `keep` most recent turn logs of a chat: the turn just opened and the ones written last before it
async function pruneTurnLogs(chatId, keep, openedTurn) {
  const earlier = (await readTurnDirs(chatId)).filter(({ turn }) => turn !== openedTurn);
  for (const { name } of earlier.slice(keep - 1)) {
    await fsp.rm(path.join(getTurnsDir(chatId), name), { recursive: true, force: true });
  }
}

/**
 * Write one part of a turn's log. The request opens the turn: it replaces whatever an earlier turn
 * with the same number left (numbers restart after a clear and repeat across branches), and the
 * chat's oldest logs beyond the retention cap are removed.
 */
async function writeTurnLog(chatId, turnNumber, part, data) {
  // Turn logs kept per chat; 0 writes none
  const { keep } = getChatSettings().turnLogs;
  if (keep === 0 || !isChatId(chatId)) return;

  await withTurnsLock(chatId, async () => {
    // Never bring back the folder of a chat deleted while its turn was running
    if (!(await exists(getChatPath(chatId)))) return;

    const turnDir = getTurnDir(chatId, turnNumber);
    if (part === 'request') await fsp.rm(turnDir, { recursive: true, force: true });
    await writeJsonAtomic(path.join(turnDir, `${part}.json`), data);
    if (part === 'request') await pruneTurnLogs(chatId, keep, Number(turnNumber));
  });
}

/**
 * Log turn request (what was sent to the AI)
 */
const logTurnRequest = (chatId, turnNumber, data) => writeTurnLog(chatId, turnNumber, 'request', data);

/**
 * Log turn response (what the AI returned)
 */
const logTurnResponse = (chatId, turnNumber, data) => writeTurnLog(chatId, turnNumber, 'response', data);

/**
 * Log turn memory info (memories used and created)
 */
const logTurnMemory = (chatId, turnNumber, data) => writeTurnLog(chatId, turnNumber, 'memory', data);

/**
 * Log a complete turn (convenience function)
 */
async function logTurn(chatId, turnNumber, { request, response, memory }) {
  if (request) await logTurnRequest(chatId, turnNumber, request);
  if (response) await logTurnResponse(chatId, turnNumber, response);
  if (memory) await logTurnMemory(chatId, turnNumber, memory);
}

/**
 * Get turn logs for a specific turn: { request, response, memory } with the parts that were
 * written, or null when the turn has no log
 */
async function getTurnLogs(chatId, turnNumber) {
  if (!isChatId(chatId)) return null;

  const turnDir = getTurnDir(chatId, turnNumber);
  const parts = await Promise.all(TURN_FILES.map(part => readJson(path.join(turnDir, `${part}.json`), null)));
  const logs = Object.fromEntries(TURN_FILES.map((part, i) => [part, parts[i]]).filter(([, data]) => data !== null));

  return Object.keys(logs).length ? logs : null;
}

/**
 * List the logged turns of a chat, most recently written first: [{ turn, updatedAt }]
 */
async function listTurns(chatId) {
  if (!isChatId(chatId)) return [];

  return (await readTurnDirs(chatId))
    .map(({ turn, mtimeMs }) => ({ turn, updatedAt: new Date(mtimeMs).toISOString() }));
}

/**
 * Initialize chat service: brings the chat index up to date. Never rejects.
 */
function initialize() {
  return listChats()
    .then(chats => console.log(`💬 Chat service initialized (${chats.length} chats)`))
    .catch(err => console.log(`❌ Chat service could not list chats: ${err.message}`));
}

module.exports = {
  initialize,
  listChats,
  getChat,
  createChat,
  updateChat,
  deleteChat,
  addMessage,
  getMessages,
  rateMessage,
  clearMessages,
  getChatHistory,
  setFoldState,
  exportChat,
  // Branch management
  createBranch,
  startRetry,
  finishRetry,
  abandonRetry,
  setActiveBranch,
  updateBranch,
  deleteBranch,
  listBranches,
  // Turn logging
  logTurnRequest,
  logTurnResponse,
  logTurnMemory,
  logTurn,
  getTurnLogs,
  listTurns
};
