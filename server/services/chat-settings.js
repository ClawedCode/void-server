/**
 * Chat settings (data/chat-settings.json). Currently the conversation-folding switch and budget.
 */

const { dataPath } = require('../utils/data-dir');
const { readJsonSync, writeJsonAtomicSync } = require('../lib/atomic-json');
const { DEFAULT_BUDGET_TOKENS } = require('./chat-fold');

const SETTINGS_PATH = dataPath('chat-settings.json');
const MIN_BUDGET_TOKENS = 1000;
const MAX_BUDGET_TOKENS = 1000000;

const DEFAULTS = { folding: { enabled: true, budgetTokens: DEFAULT_BUDGET_TOKENS } };

function getChatSettings() {
  const stored = readJsonSync(SETTINGS_PATH, {});
  return { folding: { ...DEFAULTS.folding, ...stored.folding } };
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

function updateChatSettings(patch = {}) {
  const error = validateFolding(patch.folding);
  if (error) return { success: false, error };

  const current = getChatSettings();
  const { enabled, budgetTokens } = patch.folding || {};
  const settings = {
    folding: {
      enabled: enabled ?? current.folding.enabled,
      budgetTokens: budgetTokens ?? current.folding.budgetTokens
    }
  };
  writeJsonAtomicSync(SETTINGS_PATH, settings);
  console.log(`✏️ Chat settings: folding ${settings.folding.enabled ? 'on' : 'off'}, budget ${settings.folding.budgetTokens} tokens`);
  return { success: true, settings };
}

module.exports = { getChatSettings, updateChatSettings };
