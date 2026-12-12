/**
 * Chat tree
 * The message tree and branches of one chat (schema v2), as plain functions on a chat object.
 * Nothing here reads or writes disk: chat-service.js loads the chat, applies one of these and saves it.
 *
 * - Messages are stored as an object { [id]: msg } for O(1) lookup
 * - Each message has a parentId, forming a tree
 * - Branches track fork points and tips (leaf nodes)
 */

const crypto = require('crypto');
const { HttpError } = require('../lib/http-error');

const CURRENT_SCHEMA_VERSION = 2;
const MAIN_BRANCH_ID = 'branch-main';

const generateMessageId = () => `msg-${crypto.randomUUID()}`;
const generateBranchId = () => `branch-${crypto.randomUUID()}`;

const mainBranch = (createdAt, tipMessageId = null) => ({
  id: MAIN_BRANCH_ID,
  name: 'Main',
  createdAt,
  forkPointMessageId: null, // null for main branch
  tipMessageId, // Last message (or null if empty)
  isActive: true
});

// ============================================================================
// Schema v2 Migration (Tree Structure)
// ============================================================================

/**
 * Migrate a chat from v1 (linear array) to v2 (tree structure)
 */
function migrateToTreeStructure(chat) {
  // Already migrated
  if (chat.schemaVersion === CURRENT_SCHEMA_VERSION) {
    return chat;
  }

  console.log(`🌳 Migrating chat "${chat.title}" to tree structure...`);

  // Convert messages array to object with IDs
  const messagesObj = {};
  let prevId = null;

  for (const msg of chat.messages || []) {
    const id = generateMessageId();
    messagesObj[id] = {
      id,
      parentId: prevId,
      role: msg.role,
      content: msg.content,
      timestamp: msg.timestamp,
      // Preserve any metadata (provider, model, duration, etc.)
      ...(msg.provider && { provider: msg.provider }),
      ...(msg.model && { model: msg.model }),
      ...(msg.duration && { duration: msg.duration }),
      ...(msg.debug && { debug: msg.debug })
    };
    prevId = id;
  }

  const migratedChat = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id: chat.id,
    templateId: chat.templateId,
    title: chat.title,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    providerOverride: chat.providerOverride,
    ...(chat.space && { space: chat.space }),
    messages: messagesObj,
    branches: [mainBranch(chat.createdAt, prevId)],
    activeBranchId: MAIN_BRANCH_ID
  };

  console.log(`✅ Migrated ${Object.keys(messagesObj).length} messages to tree structure`);
  return migratedChat;
}

// ============================================================================
// Tree Traversal Helpers
// ============================================================================

/**
 * Get the linear path from root to a specific message
 * Returns array of message IDs from root to target (inclusive)
 */
function getMessagePath(chat, messageId) {
  if (!messageId || !chat.messages[messageId]) {
    return [];
  }

  const ids = [];
  let currentId = messageId;

  while (currentId) {
    ids.push(currentId);
    currentId = chat.messages[currentId]?.parentId;
  }

  return ids.reverse();
}

/**
 * Get all messages in order for a branch (from root to tip)
 */
function getBranchMessages(chat, branchId) {
  const branch = chat.branches?.find(b => b.id === branchId);
  if (!branch?.tipMessageId) {
    return [];
  }

  const msgPath = getMessagePath(chat, branch.tipMessageId);
  return msgPath.map(id => chat.messages[id]).filter(Boolean);
}

/**
 * Number of turns on a branch (default: the active one). Each user message starts a turn.
 */
function countTurns(chat, branchId = null) {
  return getBranchMessages(chat, branchId || chat.activeBranchId).filter(m => m.role === 'user').length;
}

/**
 * Get direct children of a message
 */
function getChildren(chat, messageId) {
  return Object.values(chat.messages || {}).filter(m => m.parentId === messageId);
}

/**
 * Get all descendants of a message (children, grandchildren, etc.)
 */
function getDescendants(chat, messageId) {
  const descendants = [];

  for (const child of getChildren(chat, messageId)) {
    descendants.push(child.id);
    descendants.push(...getDescendants(chat, child.id));
  }

  return descendants;
}

/**
 * Find all leaf nodes (messages with no children) in the tree
 */
function getLeafNodes(chat) {
  const allIds = new Set(Object.keys(chat.messages || {}));
  const parentIds = new Set(Object.values(chat.messages || {}).map(m => m.parentId).filter(Boolean));

  return [...allIds].filter(id => !parentIds.has(id));
}

/**
 * Get tree structure for visualization
 * Returns nested structure suitable for rendering
 */
function getTreeStructure(chat) {
  const messages = Object.values(chat.messages || {});

  // Children of each message, in stored order
  const childrenOf = new Map();
  for (const msg of messages) {
    if (!msg.parentId) continue;
    if (!childrenOf.has(msg.parentId)) childrenOf.set(msg.parentId, []);
    childrenOf.get(msg.parentId).push(msg);
  }

  function buildNode(msg) {
    return {
      id: msg.id,
      role: msg.role,
      preview: msg.content?.substring(0, 50) + (msg.content?.length > 50 ? '...' : ''),
      timestamp: msg.timestamp,
      children: (childrenOf.get(msg.id) || []).map(buildNode)
    };
  }

  // Root messages have no parent
  return messages.filter(m => !m.parentId).map(buildNode);
}

// ============================================================================
// Changes to a chat (applied in place; the caller saves the chat when success is not false)
// ============================================================================

const branchNotFoundMessage = (branchId) => `Branch "${branchId}" not found`;
const branchNotFound = (branchId) => ({ success: false, error: branchNotFoundMessage(branchId) });

/**
 * Create a new branch forking from a specific message (a missing fork point throws a 404 HttpError)
 */
function createBranch(chat, options = {}) {
  const { forkPointMessageId, name } = options;

  // Validate fork point exists (unless creating from scratch)
  if (forkPointMessageId && !chat.messages[forkPointMessageId]) {
    throw new HttpError(404, 'Fork point message not found');
  }

  const now = new Date().toISOString();
  const branch = {
    id: generateBranchId(),
    name: name || `Branch ${chat.branches.length + 1}`,
    createdAt: now,
    forkPointMessageId: forkPointMessageId || null,
    tipMessageId: forkPointMessageId || null, // Start at fork point
    isActive: false
  };

  chat.branches.push(branch);
  chat.updatedAt = now;

  console.log(`🌿 Created branch "${branch.name}" from message ${forkPointMessageId || 'root'}`);
  return { success: true, branch, chat };
}

/**
 * Switch to a different branch
 */
function setActiveBranch(chat, branchId) {
  const branch = chat.branches.find(b => b.id === branchId);
  if (!branch) return branchNotFound(branchId);

  // Deactivate all, activate selected
  chat.branches.forEach(b => { b.isActive = (b.id === branchId); });
  chat.activeBranchId = branchId;
  chat.updatedAt = new Date().toISOString();

  console.log(`🔀 Switched to branch "${branch.name}"`);
  return { success: true, branch, chat };
}

/**
 * Update branch metadata (only the name)
 */
function updateBranch(chat, branchId, updates) {
  const branch = chat.branches.find(b => b.id === branchId);
  if (!branch) return branchNotFound(branchId);

  if (updates.name !== undefined) {
    branch.name = updates.name;
  }
  chat.updatedAt = new Date().toISOString();

  console.log(`✏️ Updated branch "${branch.name}"`);
  return { success: true, branch, chat };
}

/**
 * Delete a branch (and optionally its messages). Throws an HttpError: 404 for an unknown branch, 400 for the main one.
 */
function deleteBranch(chat, branchId, deleteMessages = false) {
  const branchIndex = chat.branches.findIndex(b => b.id === branchId);
  if (branchIndex === -1) throw new HttpError(404, branchNotFoundMessage(branchId));

  const branch = chat.branches[branchIndex];

  if (branch.id === MAIN_BRANCH_ID) {
    throw new HttpError(400, 'Cannot delete the main branch');
  }

  // If deleting messages, remove all messages unique to this branch
  if (deleteMessages && branch.forkPointMessageId) {
    const branchPath = getMessagePath(chat, branch.tipMessageId);
    const forkIndex = branchPath.indexOf(branch.forkPointMessageId);

    // Messages after the fork point belong to this branch, unless another branch runs through them
    const usedByOthers = new Set(chat.branches
      .filter(b => b.id !== branchId)
      .flatMap(b => getMessagePath(chat, b.tipMessageId)));
    for (const msgId of branchPath.slice(forkIndex + 1)) {
      if (!usedByOthers.has(msgId)) delete chat.messages[msgId];
    }
  }

  // Remove branch and its fold state
  chat.branches.splice(branchIndex, 1);
  if (chat.folds) delete chat.folds[branchId];

  // If deleted branch was active, switch to main
  if (chat.activeBranchId === branchId) {
    chat.activeBranchId = MAIN_BRANCH_ID;
    const main = chat.branches.find(b => b.id === MAIN_BRANCH_ID);
    if (main) main.isActive = true;
  }

  chat.updatedAt = new Date().toISOString();

  console.log(`🗑️ Deleted branch "${branch.name}"`);
  return { success: true, message: `Deleted branch "${branch.name}"`, chat };
}

/**
 * Branches with the number of messages on each one's path
 */
function listBranches(chat) {
  return chat.branches.map(branch => ({
    ...branch,
    messageCount: getBranchMessages(chat, branch.id).length
  }));
}

/**
 * Add a message at the tip of a branch
 *
 * @param {object} chat
 * @param {object} message - Message object with role, content, and optional metadata
 * @param {object} options - Optional: { parentId, branchId }
 *   - parentId: Explicitly set parent (otherwise uses the branch tip)
 *   - branchId: Target branch (otherwise uses active branch)
 */
function addMessage(chat, message, options = {}) {
  const now = new Date().toISOString();
  const targetBranchId = options.branchId || chat.activeBranchId;
  const branch = chat.branches.find(b => b.id === targetBranchId);
  if (!branch) return branchNotFound(targetBranchId);

  // Determine parent: explicit, or branch tip, or null (first message)
  const parentId = options.parentId !== undefined ? options.parentId : branch.tipMessageId;

  const msg = {
    id: generateMessageId(),
    parentId,
    role: message.role, // 'user' or 'assistant'
    content: message.content,
    timestamp: now,
    ...message.metadata // provider, model, duration, etc.
  };

  chat.messages[msg.id] = msg;
  branch.tipMessageId = msg.id;
  chat.updatedAt = now;

  // Auto-generate title from first user message if still default
  const messageCount = Object.keys(chat.messages).length;
  if (messageCount === 1 && message.role === 'user') {
    const firstWords = message.content.split(/\s+/).slice(0, 5).join(' ');
    if (chat.title.startsWith('Chat ')) {
      chat.title = firstWords.length > 30 ? firstWords.slice(0, 30) + '...' : firstWords;
    }
  }

  return { success: true, message: msg, chat };
}

/**
 * Clear all messages in a chat (resets all branches to empty)
 */
function clearMessages(chat) {
  chat.messages = {};
  chat.branches = [mainBranch(chat.createdAt)];
  chat.activeBranchId = MAIN_BRANCH_ID;
  chat.folds = {};
  chat.updatedAt = new Date().toISOString();

  console.log(`🧹 Cleared messages in chat: ${chat.title}`);
  return { success: true, message: `Cleared messages in "${chat.title}"` };
}

/**
 * Store the conversation-fold state for one branch (see chat-fold.js). null removes the branch's state.
 */
function setFoldState(chat, branchId, state) {
  chat.folds = { ...chat.folds };
  if (state) chat.folds[branchId] = state;
  else delete chat.folds[branchId];
  return { success: true };
}

module.exports = {
  CURRENT_SCHEMA_VERSION,
  MAIN_BRANCH_ID,
  mainBranch,
  migrateToTreeStructure,
  // Tree traversal
  getMessagePath,
  getBranchMessages,
  countTurns,
  getChildren,
  getDescendants,
  getLeafNodes,
  getTreeStructure,
  // Changes
  createBranch,
  setActiveBranch,
  updateBranch,
  deleteBranch,
  listBranches,
  addMessage,
  clearMessages,
  setFoldState
};
