/**
 * Chat REST API Routes
 * Manages chat sessions and messages
 */

const express = require('express');
const router = express.Router();
const chatService = require('../services/chat-service');
const promptExecutor = require('../services/prompt-executor');
const chatSettings = require('../services/chat-settings');
const chatFold = require('../services/chat-fold');
const { getTreeStructure } = require('../services/chat-tree');
const { asyncRoute } = require('../lib/async-route');
const { requireOwner } = require('../middleware/require-owner');

// ============================================================================
// Chat Session Routes
// ============================================================================

/**
 * GET /api/chat
 * List all chat sessions
 */
router.get('/', asyncRoute(async (req, res) => {
  const chats = await chatService.listChats();
  res.json({ success: true, chats });
}));

// ============================================================================
// Settings Routes (before /:id so "settings" is not taken for a chat id)
// ============================================================================

/**
 * GET /api/chat/settings
 * Chat settings (conversation folding, turn log retention)
 */
router.get('/settings', (req, res) => {
  res.json({ success: true, settings: chatSettings.getChatSettings() });
});

/**
 * PUT /api/chat/settings
 * Update chat settings: { folding: { enabled, budgetTokens }, turnLogs: { keep } }
 */
router.put('/settings', (req, res) => {
  const result = chatSettings.updateChatSettings(req.body || {});

  if (!result.success) {
    return res.status(400).json(result);
  }

  res.json(result);
});

/**
 * GET /api/chat/:id
 * Get a chat session with messages
 */
router.get('/:id', asyncRoute(async (req, res) => {
  const chat = await chatService.getChat(req.params.id);

  if (!chat) {
    return res.status(404).json({ success: false, error: 'Chat not found' });
  }

  res.json({ success: true, chat });
}));

/**
 * POST /api/chat
 * Create a new chat session
 */
router.post('/', asyncRoute(async (req, res) => {
  const { templateId, title, providerOverride, space } = req.body;

  if (!templateId) {
    return res.status(400).json({ success: false, error: 'templateId required' });
  }

  const result = await chatService.createChat(templateId, title, providerOverride, space ?? null);

  if (!result.success) {
    return res.status(400).json(result);
  }

  res.status(201).json(result);
}));

/**
 * PUT /api/chat/:id
 * Update chat metadata
 */
router.put('/:id', asyncRoute(async (req, res) => {
  const result = await chatService.updateChat(req.params.id, req.body || {});

  if (!result.success) {
    return res.status(result.status || 404).json(result);
  }

  res.json(result);
}));

/**
 * DELETE /api/chat/:id
 * Delete a chat session
 */
router.delete('/:id', asyncRoute(async (req, res) => {
  const result = await chatService.deleteChat(req.params.id);

  if (!result.success) {
    return res.status(404).json(result);
  }

  res.json(result);
}));

// ============================================================================
// Message Routes
// ============================================================================

/**
 * POST /api/chat/:id/message
 * Send a message and get a response
 */
router.post('/:id/message', asyncRoute(async (req, res) => {
  const { content, providerOverride, modelType, maxHistory, debug, useMemory } = req.body;

  if (!content) {
    return res.status(400).json({ success: false, error: 'Message content required' });
  }

  const result = await promptExecutor.executeChat(req.params.id, content, {
    providerOverride,
    modelType,
    maxHistory,
    debug: debug === true,
    useMemory: useMemory !== false // Default to true
  });

  if (!result.success) {
    if (result.code === 'PRESET_NOT_READY' || result.code === 'NO_PRESET_ASSIGNED') {
      return res.status(409).json(result);
    }
    return res.status(result.error?.includes('not found') ? 404 : 500).json(result);
  }

  res.json(result);
}));

/**
 * GET /api/chat/:id/messages
 * Get messages with optional pagination
 */
router.get('/:id/messages', asyncRoute(async (req, res) => {
  const { limit, offset } = req.query;

  const result = await chatService.getMessages(req.params.id, {
    limit: limit ? parseInt(limit) : undefined,
    offset: offset ? parseInt(offset) : 0
  });

  if (!result.success) {
    return res.status(404).json(result);
  }

  res.json(result);
}));

/**
 * GET /api/chat/:id/fold?branchId=
 * The recollection and fold boundary the branch (default: active) uses, or null when not folded
 */
router.get('/:id/fold', asyncRoute(async (req, res) => {
  if (!(await chatService.getChat(req.params.id))) {
    return res.status(404).json({ success: false, error: 'Chat not found' });
  }

  const branchId = typeof req.query.branchId === 'string' ? req.query.branchId : null;
  res.json({ success: true, fold: await chatFold.getFoldView(req.params.id, branchId) });
}));

/**
 * DELETE /api/chat/:id/messages
 * Clear all messages in a chat
 */
router.delete('/:id/messages', asyncRoute(async (req, res) => {
  const result = await chatService.clearMessages(req.params.id);

  if (!result.success) {
    return res.status(404).json(result);
  }

  res.json(result);
}));

// ============================================================================
// Branch Routes (Conversation Loom)
// ============================================================================

/**
 * GET /api/chat/:id/branches
 * List all branches for a chat
 */
router.get('/:id/branches', asyncRoute(async (req, res) => {
  const result = await chatService.listBranches(req.params.id);

  if (!result.success) {
    return res.status(404).json(result);
  }

  res.json(result);
}));

/**
 * GET /api/chat/:id/tree
 * Get tree structure for visualization
 */
router.get('/:id/tree', asyncRoute(async (req, res) => {
  const chat = await chatService.getChat(req.params.id);

  if (!chat) {
    return res.status(404).json({ success: false, error: 'Chat not found' });
  }

  const tree = getTreeStructure(chat);
  res.json({
    success: true,
    tree,
    branches: chat.branches,
    activeBranchId: chat.activeBranchId
  });
}));

/**
 * POST /api/chat/:id/branch
 * Create a new branch from a message
 */
router.post('/:id/branch', asyncRoute(async (req, res) => {
  const { forkPointMessageId, name } = req.body;

  const result = await chatService.createBranch(req.params.id, {
    forkPointMessageId,
    name
  });

  if (!result.success) {
    return res.status(result.error?.includes('not found') ? 404 : 400).json(result);
  }

  res.status(201).json(result);
}));

/**
 * GET /api/chat/:id/branch/:branchId/messages
 * Get messages for a specific branch
 */
router.get('/:id/branch/:branchId/messages', asyncRoute(async (req, res) => {
  const { limit, offset } = req.query;

  const result = await chatService.getMessages(req.params.id, {
    branchId: req.params.branchId,
    limit: limit ? parseInt(limit) : undefined,
    offset: offset ? parseInt(offset) : 0
  });

  if (!result.success) {
    return res.status(404).json(result);
  }

  res.json(result);
}));

/**
 * PUT /api/chat/:id/branch/:branchId
 * Update branch metadata or switch to branch
 */
router.put('/:id/branch/:branchId', asyncRoute(async (req, res) => {
  const { name, setActive } = req.body;

  // If setActive is true, switch to this branch
  if (setActive) {
    const result = await chatService.setActiveBranch(req.params.id, req.params.branchId);
    if (!result.success) {
      return res.status(404).json(result);
    }
    return res.json(result);
  }

  // Otherwise, update branch metadata
  const result = await chatService.updateBranch(req.params.id, req.params.branchId, { name });

  if (!result.success) {
    return res.status(404).json(result);
  }

  res.json(result);
}));

/**
 * DELETE /api/chat/:id/branch/:branchId
 * Delete a branch
 */
router.delete('/:id/branch/:branchId', asyncRoute(async (req, res) => {
  const deleteMessages = req.query.deleteMessages === 'true';

  const result = await chatService.deleteBranch(req.params.id, req.params.branchId, deleteMessages);

  if (!result.success) {
    return res.status(result.error?.includes('Cannot delete') ? 400 : 404).json(result);
  }

  res.json(result);
}));

// ============================================================================
// Turn Log Routes (debug info: what each turn sent to the AI and got back)
// ============================================================================

/**
 * GET /api/chat/:id/turns
 * The chat's logged turns, most recent first: { turns: [{ turn, updatedAt }], keep }
 * Owner only: a turn log holds the full compiled prompt, recalled memories included.
 */
router.get('/:id/turns', requireOwner, asyncRoute(async (req, res) => {
  if (!(await chatService.getChat(req.params.id))) {
    return res.status(404).json({ success: false, error: 'Chat not found' });
  }

  res.json({
    success: true,
    turns: await chatService.listTurns(req.params.id),
    keep: chatSettings.getChatSettings().turnLogs.keep
  });
}));

/**
 * GET /api/chat/:id/turns/:turn
 * One turn's log: { turn, logs: { request, response, memory } } with the parts that were written
 */
router.get('/:id/turns/:turn', requireOwner, asyncRoute(async (req, res) => {
  if (!/^[1-9]\d{0,8}$/.test(req.params.turn)) {
    return res.status(400).json({ success: false, error: 'turn must be a positive whole number' });
  }

  const turn = parseInt(req.params.turn, 10);
  const logs = await chatService.getTurnLogs(req.params.id, turn);

  if (!logs) {
    return res.status(404).json({ success: false, error: 'Turn log not found' });
  }

  res.json({ success: true, turn, logs });
}));

// ============================================================================
// Export Routes
// ============================================================================

/**
 * GET /api/chat/:id/export
 * Export chat to different formats
 */
router.get('/:id/export', asyncRoute(async (req, res) => {
  const { format, branchId } = req.query;

  const result = await chatService.exportChat(req.params.id, format || 'json', branchId);

  if (!result.success) {
    return res.status(404).json(result);
  }

  // Set appropriate content type
  if (result.format === 'markdown') {
    res.setHeader('Content-Type', 'text/markdown');
    res.setHeader('Content-Disposition', `attachment; filename="chat-${req.params.id}.md"`);
    return res.send(result.content);
  }

  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="chat-${req.params.id}.json"`);
  res.send(result.content);
}));

module.exports = router;
