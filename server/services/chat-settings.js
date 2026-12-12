/**
 * Chat settings (data/chat-settings.json): the conversation-folding switch and budget, and how many
 * turn logs each chat keeps.
 */

const { dataPath } = require('../utils/data-dir');
const { readJsonSync, writeJsonAtomicSync } = require('../lib/atomic-json');

const SETTINGS_PATH = dataPath('chat-settings.json');
// History budget of a folded chat, in estimated tokens (chat-fold.js)
const DEFAULT_BUDGET_TOKENS = 8000;
const MIN_BUDGET_TOKENS = 1000;
const MAX_BUDGET_TOKENS = 1000000;
const MAX_TURN_LOGS = 1000;

// turnLogs.keep: the most recent turn logs kept per chat (data/chats/<id>/turns/); 0 writes none
const DEFAULTS = { folding: { enabled: true, budgetTokens: DEFAULT_BUDGET_TOKENS }, turnLogs: { keep: 50 } };

const isTurnLogCount = (keep) => Number.isInteger(keep) && keep >= 0 && keep <= MAX_TURN_LOGS;

function getChatSettings() {
  const stored = readJsonSync(SETTINGS_PATH, {});
  return {
    folding: { ...DEFAULTS.folding, ...stored.folding },
    turnLogs: { keep: isTurnLogCount(stored.turnLogs?.keep) ? stored.turnLogs.keep : DEFAULTS.turnLogs.keep }
  };
}

function validateFolding(folding) {
  if (folding === undefined) return null;
  if (!folding || typeof folding !== 'object') return 'folding must be an object';
  if (folding.enabled !== undefined && typeof folding.enabled !== 'boolean') return 'folding.enabled must be true or false';
  const budget = folding.budgetTokens;
  if (budget !== undefined && (!Number.isInteger(budget) || budget < MIN_BUDGET_TOKENS || budget > MAX_BUDGET_TOKENS)) {
    return `folding.budgetTokens must be a whole number from ${MIN_BUDGET_TOKENS} to ${MAX_BUDGET_TOKENS}`;
  }
  return null;
}

function validateTurnLogs(turnLogs) {
  if (turnLogs === undefined) return null;
  if (!turnLogs || typeof turnLogs !== 'object') return 'turnLogs must be an object';
  if (turnLogs.keep !== undefined && !isTurnLogCount(turnLogs.keep)) {
    return `turnLogs.keep must be a whole number from 0 to ${MAX_TURN_LOGS}`;
  }
  return null;
}

function updateChatSettings(patch = {}) {
  const error = validateFolding(patch.folding) || validateTurnLogs(patch.turnLogs);
  if (error) return { success: false, error };

  const current = getChatSettings();
  const { enabled, budgetTokens } = patch.folding || {};
  const settings = {
    folding: {
      enabled: enabled ?? current.folding.enabled,
      budgetTokens: budgetTokens ?? current.folding.budgetTokens
    },
    turnLogs: { keep: patch.turnLogs?.keep ?? current.turnLogs.keep }
  };
  writeJsonAtomicSync(SETTINGS_PATH, settings);
  console.log(`✏️ Chat settings: folding ${settings.folding.enabled ? 'on' : 'off'}, budget ${settings.folding.budgetTokens} tokens, ${settings.turnLogs.keep} turn log(s) kept per chat`);
  return { success: true, settings };
}

module.exports = { DEFAULT_BUDGET_TOKENS, getChatSettings, updateChatSettings };
