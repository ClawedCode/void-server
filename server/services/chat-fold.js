/**
 * Conversation folding for long chats.
 *
 * A chat's history is sent to the model as one entry per message. Once it outgrows the token budget, the
 * oldest messages that are not folded yet are summarised into a "recollection", and the prompt carries
 * the recollection plus the recent tail instead of the full history.
 *
 * Prompt-prefix stability: folding only ever moves the fold boundary forward, a whole number of steps at
 * a time, and the recollection for a boundary is stored on the chat and reused verbatim. Between two
 * boundary moves every turn's history is the previous turn's history plus the newest messages, so the
 * prompt prefix stays byte-identical and provider prompt caches keep working.
 *
 * Fold state lives on the chat (chat.folds[branchId]) and covers the branch's path from the root to the
 * boundary message. A branch without its own state takes over another branch's state when that
 * boundary lies on its path (a shared prefix), and keeps its own copy from then on.
 *
 * Summarising never breaks a chat: if it fails, the history is truncated from the oldest end to fit the
 * budget, the failure is logged and the fold is tried again on the next turn.
 */

const chatService = require('./chat-service');
const { getBranchMessages } = require('./chat-tree');
const { DEFAULT_BUDGET_TOKENS } = require('./chat-settings');
const { chatWriteScope } = require('./memory-scope');

const CHARS_PER_TOKEN = 4;
// Messages are folded this many at a time, so the boundary (and the summary) changes rarely.
const DEFAULT_FOLD_STEP = 8;
// The newest messages are never folded.
const DEFAULT_MIN_TAIL = 4;
// After a fold the unfolded tail should use at most this share of the budget, so the next turns
// have room to grow before folding again.
const TARGET_TAIL_RATIO = 0.5;

const RECOLLECTION_HEADER = 'Recollection of the earlier conversation (summarised):';
const RECOLLECTION_FOOTER = '(End of recollection. The conversation continues below.)';

/**
 * Rough token count: characters / 4, rounded up. Arrays are joined with newlines, the way chat
 * history lines are joined into the prompt. The single place that estimates tokens for folding.
 */
function estimateTokens(text) {
  const str = Array.isArray(text) ? text.join('\n') : String(text ?? '');
  return Math.ceil(str.length / CHARS_PER_TOKEN);
}

/** One history line, in the same shape getChatHistory uses. */
function formatMessage(msg) {
  return `${msg.role === 'user' ? 'User' : 'Assistant'}: ${msg.content}`;
}

function recollectionEntry(recollection) {
  return `${RECOLLECTION_HEADER}\n${recollection}\n${RECOLLECTION_FOOTER}`;
}

/** History lines for a fold state and the messages after its boundary. */
function buildLines(state, tail) {
  const lines = tail.map(formatMessage);
  return state ? [recollectionEntry(state.recollection), ...lines] : lines;
}

/**
 * The fold state a branch uses: its own when the boundary is still on its path, otherwise the one
 * from another branch whose boundary lies furthest along this path (or null).
 */
function resolveFoldState(chat, branchId, pathIds) {
  const folds = chat.folds || {};
  const own = folds[branchId];
  if (own && pathIds.includes(own.boundaryMessageId)) return { state: own, inherited: false };

  const candidates = Object.entries(folds)
    .filter(([id, s]) => id !== branchId && s && pathIds.includes(s.boundaryMessageId))
    .sort(([idA, a], [idB, b]) =>
      pathIds.indexOf(b.boundaryMessageId) - pathIds.indexOf(a.boundaryMessageId) || idA.localeCompare(idB));
  return candidates.length ? { state: candidates[0][1], inherited: true } : { state: null, inherited: false };
}

/**
 * Decide whether to fold. Returns the current boundary index, the unfolded tail, whether the history is
 * over budget, and how many tail messages to fold: a whole number of steps, enough to bring the tail
 * under the target share of the budget when possible, never reaching into the minimum tail.
 */
function planFold({ messages, state, budgetTokens = DEFAULT_BUDGET_TOKENS, step = DEFAULT_FOLD_STEP, minTail = DEFAULT_MIN_TAIL }) {
  const boundaryIndex = state ? messages.findIndex(m => m.id === state.boundaryMessageId) : -1;
  const tail = messages.slice(boundaryIndex + 1);
  const overBudget = estimateTokens(buildLines(boundaryIndex >= 0 ? state : null, tail)) > budgetTokens;
  if (!overBudget) return { boundaryIndex, tail, overBudget, foldCount: 0 };

  const foldable = Math.max(0, tail.length - minTail);
  // Whole steps only, unless less than one step is foldable (very long messages).
  const maxFold = foldable >= step ? Math.floor(foldable / step) * step : foldable;
  const target = budgetTokens * TARGET_TAIL_RATIO;
  let foldCount = Math.min(step, maxFold);
  while (foldCount < maxFold && estimateTokens(tail.slice(foldCount).map(formatMessage)) > target) {
    foldCount = Math.min(foldCount + step, maxFold);
  }
  return { boundaryIndex, tail, overBudget, foldCount };
}

/**
 * Drop the oldest messages until the history fits the budget. A recollection entry (first line when
 * hasRecollection) is kept: it is already the short form of everything before it.
 */
function truncateToBudget(lines, budgetTokens, hasRecollection) {
  const head = hasRecollection ? lines.slice(0, 1) : [];
  const rest = hasRecollection ? lines.slice(1) : [...lines];
  while (rest.length && estimateTokens([...head, ...rest]) > budgetTokens) rest.shift();
  return [...head, ...rest];
}

function maxSummaryWords(budgetTokens) {
  return Math.min(600, Math.max(60, Math.round(budgetTokens * 0.15 * 0.75)));
}

/** The summarisation prompt: neutral, factual, carries the previous recollection forward. */
function buildSummaryPrompt({ previous, messages, maxWords }) {
  const parts = [
    'Summarise the earlier part of a conversation so it can be carried forward as context for continuing it.',
    '',
    'Instructions:',
    '- Write a neutral, factual summary in plain prose, in the third person ("the user", "the assistant").',
    '- Keep names, facts, decisions, preferences, commitments, open questions and anything the conversation may refer back to.',
    '- Leave out greetings, filler and repetition. Do not add opinions, advice or anything that was not said.',
    '- Do not continue the conversation and do not address anyone.',
    `- Use at most ${maxWords} words. Reply with the summary only.`,
    ''
  ];
  if (previous) parts.push('Summary of the conversation so far:', previous, '');
  parts.push(previous ? 'Messages that follow it:' : 'Messages:', ...messages.map(formatMessage), '', 'Summary:');
  return parts.join('\n');
}

const cleanSummary = (text) => String(text ?? '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

/** Memory deps used when the caller passes none: the memory service, when Neo4j is up and memories are on. */
const defaultMemory = {
  async isAvailable() {
    const neo4j = require('./neo4j-service').getNeo4jService();
    return neo4j.isMemoryEnabled() && await neo4j.isAvailable();
  },
  createMemory: (data) => require('./memory-service').createMemory(data)
};

/**
 * Store a recollection as a memory (embedded by the memory service when embeddings are available),
 * tagged with the chat id and source "chat-fold". Returns the memory id, or null when memories are
 * unavailable or the store failed: folding never depends on it.
 */
async function storeRecollectionMemory({ chatId, branchId, recollection, scope }, memory = defaultMemory, log = console.log) {
  const available = await Promise.resolve().then(() => memory.isAvailable()).catch(() => false);
  if (!available) return null;
  const created = await Promise.resolve()
    .then(() => memory.createMemory({
      content: {
        text: recollection,
        context: `Recollection of earlier messages in chat ${chatId} (branch ${branchId})`,
        impact: '',
        significance: 'normal'
      },
      category: 'social',
      importance: 0.5,
      type: 'recollection',
      source: 'chat-fold',
      // The chat's space when it has one (memory-scope.js), else shared
      scope,
      tags: ['chat-fold', `chat:${chatId}`]
    }))
    .catch((err) => {
      log(`⚠️ Chat fold: could not store the recollection as a memory: ${err.message}`);
      return null;
    });
  return created?.id || null;
}

/**
 * Build the chat history for the next prompt, folding first when the history is over budget.
 *
 * options:
 *   branchId          branch to use (default: the active branch)
 *   excludeMessageId  leave this message out (the user message the prompt is being built for)
 *   budgetTokens, step, minTail
 *   summarise         async (prompt) => ({ success, content, error }), the configured AI
 *   memory            { isAvailable, createMemory } (default: the memory service)
 *   log               logger (default console.log)
 *
 * Returns { lines, fold: { folded, fallback, foldedCount, boundaryMessageId, error? } }.
 */
async function prepareHistory(chatId, options = {}) {
  const {
    excludeMessageId,
    budgetTokens = DEFAULT_BUDGET_TOKENS,
    step = DEFAULT_FOLD_STEP,
    minTail = DEFAULT_MIN_TAIL,
    summarise,
    memory = defaultMemory,
    log = console.log
  } = options;

  const chat = await chatService.getChat(chatId);
  if (!chat) return { lines: [], fold: { folded: false, fallback: false, foldedCount: 0, boundaryMessageId: null } };

  const branchId = options.branchId || chat.activeBranchId;
  let messages = getBranchMessages(chat, branchId);
  if (excludeMessageId && messages.at(-1)?.id === excludeMessageId) messages = messages.slice(0, -1);

  const pathIds = messages.map(m => m.id);
  const { state, inherited } = resolveFoldState(chat, branchId, pathIds);
  if (inherited) await chatService.setFoldState(chatId, branchId, state);

  const plan = planFold({ messages, state, budgetTokens, step, minTail });
  const current = plan.boundaryIndex >= 0 ? state : null;
  const result = (lines, extra) => ({
    lines,
    fold: { folded: false, fallback: false, foldedCount: plan.boundaryIndex + 1, boundaryMessageId: current?.boundaryMessageId || null, ...extra }
  });

  if (!plan.overBudget) return result(buildLines(current, plan.tail));

  const fallback = (error) => {
    log(`⚠️ Chat fold failed for chat ${chatId} (${error}); sending the newest history that fits the budget, will retry next turn`);
    return result(truncateToBudget(buildLines(current, plan.tail), budgetTokens, !!current), { fallback: true, error });
  };

  if (plan.foldCount === 0) return result(truncateToBudget(buildLines(current, plan.tail), budgetTokens, !!current), { fallback: true });
  if (typeof summarise !== 'function') return fallback('no summariser');

  const toFold = plan.tail.slice(0, plan.foldCount);
  const prompt = buildSummaryPrompt({ previous: current?.recollection, messages: toFold, maxWords: maxSummaryWords(budgetTokens) });
  const response = await Promise.resolve()
    .then(() => summarise(prompt))
    .catch((err) => ({ success: false, error: err.message }));
  const recollection = response?.success ? cleanSummary(response.content) : '';
  if (!recollection) return fallback(response?.error || 'empty summary');

  const boundaryMessageId = toFold.at(-1).id;
  const foldedCount = plan.boundaryIndex + 1 + plan.foldCount;
  const next = { boundaryMessageId, recollection, foldedCount, updatedAt: new Date().toISOString() };
  const memoryId = await storeRecollectionMemory({ chatId, branchId, recollection, scope: chatWriteScope(chat) }, memory, log);
  if (memoryId) next.memoryId = memoryId;
  await chatService.setFoldState(chatId, branchId, next);
  log(`🗜️ Folded ${plan.foldCount} message(s) of chat ${chatId} into its recollection (${foldedCount} folded in all)`);

  const tail = plan.tail.slice(plan.foldCount);
  return {
    lines: truncateToBudget(buildLines(next, tail), budgetTokens, true),
    fold: { folded: true, fallback: false, foldedCount, boundaryMessageId }
  };
}

/**
 * The fold a branch would use right now (for the chat view), or null. Does not write anything.
 */
async function getFoldView(chatId, branchId = null) {
  const chat = await chatService.getChat(chatId);
  if (!chat) return null;
  const targetBranchId = branchId || chat.activeBranchId;
  const pathIds = getBranchMessages(chat, targetBranchId).map(m => m.id);
  const { state } = resolveFoldState(chat, targetBranchId, pathIds);
  if (!state) return null;
  return {
    branchId: targetBranchId,
    boundaryMessageId: state.boundaryMessageId,
    recollection: state.recollection,
    foldedCount: pathIds.indexOf(state.boundaryMessageId) + 1,
    updatedAt: state.updatedAt || null
  };
}

module.exports = {
  DEFAULT_BUDGET_TOKENS,
  estimateTokens,
  formatMessage,
  planFold,
  storeRecollectionMemory,
  prepareHistory,
  getFoldView
};
