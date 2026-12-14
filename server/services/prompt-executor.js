/**
 * Prompt Executor Service
 * Orchestrates prompt execution with provider resolution
 */

const promptService = require('./prompt-service');
const chatService = require('./chat-service');
const { countTurns } = require('./chat-tree');
const chatFold = require('./chat-fold');
const chatSettings = require('./chat-settings');
const aiProvider = require('./ai-provider');
const memoryQueryService = require('./memory-query-service');
const { getRetrievalSettings } = require('./memory-retrieval-settings');
const { planContextBudget } = require('./memory-scoring');
const { assignRefs, buildCitations, newCitationTag } = require('./memory-citations');
const { estimateTokens } = require('../lib/token-estimate');
const memoryExtractor = require('./memory-extractor');
const { getNeo4jService } = require('./neo4j-service');
const memoryScope = require('./memory-scope');
const { canonRecallScopes } = require('./federation/canons/canon-service');
const { getPolicyService, revisePrompt } = require('./policy-service');
const pluginContext = require('./plugin-context');

const { harnessById } = require('./ai/harnesses');
const { backendById } = require('./ai/backends');
const { SIGN_IN_PATTERN } = require('./ai/readiness');
const { HttpError } = require('../lib/http-error');
const { qualitySignals, signalFor } = require('./ai/quality-signals');

// The most reasoning kept on one chat reply
const THINKING_MAX_CHARS = 20000;

const notReady = (presetId, reason, fix) => ({
  error: { code: 'PRESET_NOT_READY', presetId, reason, fix }
});

/**
 * Resolve which provider to use. Never falls back to another preset:
 * 1. options.providerOverride (caller override)
 * 2. template.provider.preset (per-template pin)
 * 3. the chat assignment
 * A chosen preset that isn't ready is an error.
 */
async function resolveProvider(template, options = {}) {
  let presetId = null;
  let source = null;
  let modelType;

  // A saved chat can hold an override from an older version (or a deleted preset): ignore it, use the assignment.
  let override = options.providerOverride;
  if (override && !aiProvider.getPreset(override)) {
    console.log(`⚠️ Ignoring unknown provider override "${String(override).slice(0, 60)}"; using the chat assignment`);
    override = null;
  }

  if (override) {
    presetId = override;
    source = 'override';
  } else if (template?.provider?.preset) {
    presetId = template.provider.preset;
    source = 'template';
    modelType = template.provider.modelType;
  } else {
    const assignment = aiProvider.getAssignment('chat');
    if (!assignment?.preset) {
      return {
        error: {
          code: 'NO_PRESET_ASSIGNED',
          reason: 'No AI preset is assigned to chat. Choose one in Settings.',
          fix: { kind: 'openSettings' }
        }
      };
    }
    presetId = assignment.preset;
    source = 'assigned';
    modelType = assignment.tier;
  }

  const readiness = await aiProvider.getReadiness(presetId);
  if (!readiness.ready) {
    return notReady(presetId, readiness.reason, readiness.fix);
  }

  const provider = aiProvider.getProvider(presetId);
  if (!provider) {
    return notReady(presetId, `Preset "${presetId}" is not available`, { kind: 'openSettings' });
  }

  return { provider, key: presetId, modelType, source };
}

/**
 * Execute a prompt template with variable substitution
 */
async function executePrompt(templateId, variableValues = {}, options = {}) {
  // Build the prompt from template
  const buildResult = promptService.buildPrompt(templateId, variableValues);
  if (!buildResult.success) {
    return buildResult;
  }

  const { prompt, template } = buildResult;

  // Resolve provider
  // options.resolved is internal-only (set by executeChat); it must never come from a request body.
  const resolved = options.resolved || await resolveProvider(template, options);
  if (resolved.error) {
    const { code, reason, fix, presetId } = resolved.error;
    console.log(`⚠️ Prompt not executed (${code}): ${reason}`);
    return { success: false, code, error: reason, fix, presetId };
  }
  const { provider, key, modelType, source } = resolved;

  // Merge settings from template with options
  const settings = {
    ...template.settings,
    ...options.settings
  };

  // Determine model type
  const finalModelType = options.modelType || modelType || 'medium';

  console.log(`🤖 Executing prompt "${template.name}" with ${key} (${source})`);

  const startTime = Date.now();

  // Execute generation
  const result = await provider.generate(prompt, {
    modelType: finalModelType,
    temperature: settings.temperature,
    max_tokens: settings.max_tokens,
    ...options.generationOptions,
    feature: options.feature || 'prompt'
  });

  // Which preset answered (a configured fallback may have), and why a call failed, for the UI.
  const routing = {
    ...(result.servedBy && { servedBy: result.servedBy }),
    ...(result.fallbackFrom && { fallbackFrom: result.fallbackFrom })
  };
  const failure = {
    ...(result.kind && { kind: result.kind }),
    ...(result.retryable !== undefined && { retryable: result.retryable }),
    ...(result.waitMs !== undefined && { waitMs: result.waitMs })
  };

  const duration = Date.now() - startTime;

  if (!result.success) {
    console.log(`❌ Prompt execution failed: ${result.error}`);
    // The fix names the preset that failed, which is a fallback when one was tried.
    const failedKey = result.servedBy || key;
    const preset = aiProvider.getPreset(failedKey);
    if (SIGN_IN_PATTERN.test(result.error || '')) {
      // Only a subscription CLI can be fixed by signing in; an API-key backend needs its key checked in Settings.
      const harness = harnessById(preset?.harness);
      const subscription = backendById(preset?.backend)?.family === 'subscription' && harness?.packageId;
      return {
        success: false,
        code: 'PRESET_NOT_READY',
        error: subscription ? result.error : `Check the API key (${result.error})`,
        fix: subscription ? { kind: 'signIn', package: harness.packageId } : { kind: 'openSettings' },
        presetId: failedKey,
        provider: key,
        duration,
        ...failure,
        ...routing
      };
    }
    return {
      success: false,
      error: result.error,
      provider: key,
      duration,
      ...failure,
      ...routing
    };
  }

  console.log(`✅ Prompt executed in ${duration}ms`);

  return {
    success: true,
    content: result.content,
    provider: key,
    model: result.model,
    duration: result.duration || duration,
    usage: result.usage,
    ...(result.reasoning && { reasoning: result.reasoning }),
    ...routing,
    template: {
      id: template.id,
      name: template.name
    }
  };
}

/**
 * History lines for a chat prompt, excluding the message being answered. With folding on (chat
 * settings) the history is folded to the token budget by chat-fold.js, summarising with the chat's
 * own resolved preset; with it off, it is the last maxHistory messages as before.
 */
async function buildChatHistory(chatId, userMessageId, branchId, resolved, options) {
  const { folding } = chatSettings.getChatSettings();
  if (!folding.enabled || resolved.error) {
    return { lines: (await chatService.getChatHistory(chatId, options.maxHistory || 20, branchId)).slice(0, -1), fold: null };
  }
  const modelType = options.modelType || resolved.modelType || 'medium';
  const summarise = (prompt) => resolved.provider.generate(prompt, { modelType, temperature: 0.2, max_tokens: 1024, feature: 'chat-fold' });
  return chatFold.prepareHistory(chatId, {
    excludeMessageId: userMessageId,
    branchId,
    budgetTokens: folding.budgetTokens,
    summarise
  });
}

/**
 * A chat reply through the output policy, or null when no enabled rule applies to chat (nothing runs).
 */
async function enforceChatPolicy(content, resolved, requestedModelType) {
  const policy = getPolicyService();
  if (!policy.appliesTo('chat')) return null;
  const modelType = requestedModelType || resolved.modelType || 'medium';
  return policy.enforce(content, {
    surface: 'chat',
    revise: async (text, violations) => {
      const revised = await resolved.provider.generate(revisePrompt(text, violations), { modelType, temperature: 0.2, feature: 'policy-revise' });
      if (!revised.success) throw new Error(revised.error || 'revise failed');
      return revised.content;
    }
  });
}

/**
 * Execute a chat message within a chat session. A missing chat, template or active branch throws a
 * 404 HttpError; a failed generation returns { success: false, ... } with the provider's details.
 */
async function executeChat(chatId, userMessage, options = {}) {
  const { chat, template } = loadChatAndTemplate(await chatService.getChat(chatId), chatId);

  // Add user message to chat (fails only when the chat was deleted meanwhile or its active branch is gone)
  const added = await chatService.addMessage(chatId, {
    role: 'user',
    content: userMessage
  });
  if (!added.success) {
    throw new HttpError(404, added.error);
  }

  // This turn's number, counted on the chat as saved with the message, so turns sent to one chat at
  // the same time get different numbers
  return answerTurn({
    chatId,
    chat,
    template,
    userMessage,
    userMessageId: added.message.id,
    branchId: added.chat.activeBranchId,
    turnNumber: countTurns(added.chat)
  }, options);
}

// The chat and its template, or a 404 HttpError for either
function loadChatAndTemplate(chat, chatId) {
  if (!chat) {
    throw new HttpError(404, `Chat "${chatId}" not found`);
  }
  const template = promptService.getTemplate(chat.templateId);
  if (!template) {
    throw new HttpError(404, `Template "${chat.templateId}" not found`);
  }
  return { chat, template };
}

/**
 * Try again: a new reply to the question an AI reply answered, optionally from another preset
 * (options.providerOverride, for this reply only). The new reply goes on a new branch forked at the question,
 * which becomes the active branch once the reply is stored; nothing already in the chat changes. On success the
 * replaced reply gets a re-asked quality signal (ai/quality-signals.js), as a fork back to before the question
 * does. A failed attempt removes its empty branch again and returns { success: false, ... } like executeChat.
 * Throws an HttpError: 404 for a missing chat, template or reply, 400 for a message that is not an AI reply
 * answering a question, or for an unknown preset.
 */
async function retryReply(chatId, replyId, options = {}) {
  const { template } = loadChatAndTemplate(await chatService.getChat(chatId), chatId);
  if (options.providerOverride && !aiProvider.getPreset(options.providerOverride)) {
    throw new HttpError(400, `Unknown preset "${String(options.providerOverride).slice(0, 60)}"`);
  }

  const started = await chatService.startRetry(chatId, replyId);
  const { branch, reply, question } = started;
  const abandon = () => chatService.abandonRetry(chatId, branch.id);
  // Plugin context as the request says, else as the replaced reply had it
  const usePluginContext = typeof options.usePluginContext === 'boolean' ? options.usePluginContext : reply.pluginContextOff !== true;

  const result = await answerTurn({
    chatId,
    chat: started.chat,
    template,
    userMessage: question.content,
    userMessageId: question.id,
    branchId: branch.id,
    turnNumber: countTurns(started.chat, branch.id),
    retryOf: reply.id
  }, { ...options, usePluginContext }).catch(async (err) => {
    await abandon();
    throw err;
  });

  if (!result.success) {
    await abandon();
    return result;
  }

  await qualitySignals.record(signalFor('re-asked', chatId, reply));
  console.log(`🔁 Tried again on reply ${reply.id} in chat ${chatId} (branch "${result.branch.name}")`);
  return result;
}

/**
 * Answer the user message `userMessageId` (already stored, the tip of `branchId`): history, memories, the
 * generation, the output policy and memory extraction, then the reply stored on the same branch.
 */
async function answerTurn(turn, options) {
  const { chatId, chat, template, userMessage, userMessageId, branchId, turnNumber, retryOf } = turn;

  // Determine provider - chat provider override takes precedence. Resolved once: it answers the
  // message and, when the history is folded, writes the recollection.
  const providerOverride = options.providerOverride || chat.providerOverride;
  const resolvedForLog = await resolveProvider(template, { providerOverride });
  const resolvedProviderKey = resolvedForLog.key || resolvedForLog.error?.presetId || null;

  // Chat history for context (without the message just added)
  const { lines: chatHistory, fold } = await buildChatHistory(chatId, userMessageId, branchId, resolvedForLog, options);

  // One random tag for this turn's citation labels: memories [M1-tag], plugin blocks [P1-tag]
  const recall = getRetrievalSettings();
  const citeTag = newCitationTag();

  // Plugin context (the chatContext capability) is gathered alongside memory recall, within its own time limit
  // and token budget; a failure here never fails the turn
  const pluginContextReady = options.usePluginContext === false
    ? Promise.resolve({ ...pluginContext.EMPTY })
    : pluginContext.collectPluginContext({ message: userMessage, chat, cite: recall.citations.enabled, tag: citeTag }).catch(err => {
      console.log(`⚠️ Plugin context skipped: ${err.message}`);
      return { ...pluginContext.EMPTY };
    });

  // Query relevant memories if Neo4j is available and memory is enabled. The memories fill a token budget
  // (recall settings), which grows while a folded chat's history leaves room in its own budget.
  let memoryContext = '';
  let relevantMemories = [];
  let memorySearch = null;
  let memorySelection = null;
  const neo4j = getNeo4jService();
  const globalMemoryEnabled = neo4j.isMemoryEnabled();
  const useMemory = globalMemoryEnabled && options.useMemory !== false; // Check both global and per-request

  if (useMemory && await neo4j.isAvailable()) {
    const { folding } = chatSettings.getChatSettings();
    const budget = planContextBudget({
      baseTokens: recall.context.budgetTokens,
      historyTokens: estimateTokens(chatHistory),
      historyBudgetTokens: folding.enabled ? folding.budgetTokens : null
    });
    const retrieved = await memoryQueryService.retrieveRelevantMemories({
      message: userMessage,
      userHandle: options.userHandle,
      category: template.category || options.category,
      budgetTokens: budget.budgetTokens,
      // Shared memories plus the chat's space, if it has one, and the canons the owner subscribes to
      scopes: memoryScope.activeScopes([...memoryScope.chatScopes(chat), ...await canonRecallScopes()])
    }, { settings: recall });
    // Labelled M1, M2, ... in prompt order, so the reply can cite them
    relevantMemories = assignRefs(retrieved.memories, citeTag);
    memorySearch = retrieved.search;
    memorySelection = retrieved.selection && { ...retrieved.selection, baseTokens: budget.baseTokens, borrowedTokens: budget.borrowedTokens };

    if (relevantMemories.length > 0) {
      memoryContext = memoryQueryService.formatMemoriesForPrompt(relevantMemories, { cite: recall.citations.enabled });
      console.log(`🧠 Retrieved ${relevantMemories.length} relevant memories for chat (search: ${memorySearch?.mode || 'none'}, ${memorySelection?.usedTokens ?? 0}/${budget.budgetTokens} tokens)`);
    }
  } else if (!useMemory) {
    console.log(`🧠 Memory disabled for this request`);
  }

  const plugins = await pluginContextReady;
  if (plugins.text) {
    const sent = plugins.entries.filter(e => e.status === 'sent').map(e => `${e.plugin.replace('void-plugin-', '')}/${e.provider}`);
    console.log(`🔌 Plugin context for chat: ${sent.join(', ')} (${plugins.budget.usedTokens}/${plugins.budget.budgetTokens} tokens)`);
  }

  // Get memory instructions for LLM to tag memorable content
  const memoryInstructions = memoryExtractor.getMemoryInstructions();

  // Build variable values - include chat history and memory context. A template that places {{pluginContext}}
  // itself gets it there; otherwise it follows the memories, in the context slot every chat template has.
  const placesPluginContext = typeof template.template === 'string' && template.template.includes('pluginContext');
  const variableValues = {
    userMessage,
    chatHistory,
    memoryContext: placesPluginContext ? memoryContext : memoryContext + plugins.text,
    pluginContext: plugins.text,
    memoryInstructions,
    ...options.variables
  };
  const pluginContextUsed = pluginContext.summarizeEntries(plugins.entries);

  // Build the prompt to capture it for debug mode
  const buildResult = promptService.buildPrompt(chat.templateId, variableValues);
  if (!buildResult.success) {
    return buildResult;
  }

  // Log turn request
  await chatService.logTurnRequest(chatId, turnNumber, {
    timestamp: new Date().toISOString(),
    userMessage,
    compiledPrompt: buildResult.prompt,
    templateId: chat.templateId,
    provider: resolvedProviderKey,
    modelType: options.modelType || 'medium',
    chatHistoryLength: chatHistory.length,
    fold,
    memoryContextLength: memoryContext.length,
    memoriesRetrieved: relevantMemories.length,
    // The block text is in compiledPrompt already
    ...(pluginContextUsed.length && { pluginContext: pluginContextUsed.map(({ text, ...entry }) => entry) })
  });

  // Execute the prompt
  const result = await executePrompt(chat.templateId, variableValues, {
    ...options,
    providerOverride,
    resolved: resolvedForLog,
    feature: 'chat'
  });

  if (!result.success) {
    // Log failed response
    await chatService.logTurnResponse(chatId, turnNumber, {
      timestamp: new Date().toISOString(),
      success: false,
      error: result.error,
      provider: result.provider || result.presetId,
      duration: result.duration
    });
    return result;
  }

  // Output policy (policy-service.js), only when an enabled rule applies to chat: revised with the chat's own
  // provider, or replaced by the refusal. Runs before memory extraction, so a withheld reply proposes nothing.
  const policyReport = await enforceChatPolicy(result.content, resolvedForLog, options.modelType);
  if (policyReport) result.content = policyReport.text;
  const policy = policyReport && policyReport.outcome !== 'clean'
    ? { outcome: policyReport.outcome, attempts: policyReport.attempts, rules: [...new Set(policyReport.violations.map(v => v.ruleId))] }
    : null;

  // Recalled memories and why each matched (search mode, sources, ranks); nothing to show with memory off
  const memoryDebug = useMemory
    ? memoryQueryService.buildMemoryDebug(relevantMemories, memorySearch, memorySelection)
    : { memorySearch: null, memorySelection: null, memoriesRetrieved: [] };

  // Build debug info if requested
  const debugInfo = options.debug ? {
    compiledPrompt: buildResult.prompt,
    memoryContext: memoryContext || null,
    ...memoryDebug,
    // Which plugin added what: every provider's outcome and, for the blocks sent, their text
    pluginContext: plugins.entries.length ? { text: plugins.text || null, entries: plugins.entries, budget: plugins.budget } : null,
    chatHistoryUsed: chatHistory,
    fold,
    templateId: chat.templateId,
    variableValues: Object.keys(variableValues).reduce((acc, key) => {
      // Truncate long values for debug display
      const val = variableValues[key];
      if (typeof val === 'string' && val.length > 200) {
        acc[key] = val.slice(0, 200) + '... (truncated)';
      } else if (Array.isArray(val)) {
        acc[key] = `[${val.length} items]`;
      } else {
        acc[key] = val;
      }
      return acc;
    }, {})
  } : null;

  // Process response to extract memories and get cleaned content (skip if memory disabled)
  let cleanedContent = result.content;
  let memoriesExtracted = 0;
  let memoriesProposed = 0;

  if (useMemory) {
    const extracted = await memoryExtractor.processResponse(
      result.content,
      {
        chatId,
        templateId: chat.templateId,
        userMessage,
        scope: memoryScope.chatWriteScope(chat)
      }
    );
    cleanedContent = extracted.response;
    memoriesExtracted = extracted.memoriesExtracted;
    memoriesProposed = extracted.memoriesProposed || 0;
  }

  // Which memories the reply drew on: every memory in the prompt, and where the reply cites each by its label
  const citations = buildCitations(relevantMemories, cleanedContent);
  const pluginCitations = pluginContext.citePluginContext(pluginContextUsed, cleanedContent);

  // Log turn response
  await chatService.logTurnResponse(chatId, turnNumber, {
    timestamp: new Date().toISOString(),
    success: true,
    rawContent: result.content,
    cleanedContent,
    provider: result.provider,
    model: result.model,
    duration: result.duration,
    usage: result.usage
  });

  // Log turn memory info
  await chatService.logTurnMemory(chatId, turnNumber, {
    timestamp: new Date().toISOString(),
    retrieved: memoryDebug.memoriesRetrieved,
    search: memoryDebug.memorySearch,
    selection: memoryDebug.memorySelection,
    citations,
    created: memoriesExtracted,
    memoryContextUsed: memoryContext || null
  });

  // Add assistant response to chat (with cleaned content) on the branch of the question. The model's reasoning,
  // when it wrote any, is kept apart from the text: it is shown on demand and never sent back as history.
  const thinking = typeof result.reasoning === 'string' && result.reasoning.trim()
    ? result.reasoning.trim().slice(0, THINKING_MAX_CHARS)
    : null;
  const reply = {
    role: 'assistant',
    content: cleanedContent,
    metadata: {
      provider: result.provider,
      model: result.model,
      duration: result.duration,
      memoriesUsed: relevantMemories.length,
      memoriesCreated: memoriesExtracted,
      memoriesProposed,
      ...(citations.length && { citations }),
      ...(pluginCitations.length && { pluginContext: pluginCitations }),
      ...(options.usePluginContext === false && { pluginContextOff: true }),
      ...(thinking && { thinking }),
      ...(retryOf && { retryOf }),
      ...(result.servedBy && { servedBy: result.servedBy }),
      ...(result.fallbackFrom && { fallbackFrom: result.fallbackFrom }),
      ...(policy && { policy }),
      ...(debugInfo && { debug: debugInfo })
    }
  };
  // A retry's reply is a child of its question, on its own branch (finishRetry); a turn's goes on the question's branch
  const messageResult = retryOf
    ? await chatService.finishRetry(chatId, branchId, userMessageId, reply)
    : await chatService.addMessage(chatId, reply, { branchId });
  if (!messageResult.success) {
    throw new HttpError(404, messageResult.error);
  }

  return {
    success: true,
    content: cleanedContent,
    provider: result.provider,
    model: result.model,
    duration: result.duration,
    memoriesUsed: relevantMemories.length,
    memoriesCreated: memoriesExtracted,
    memoriesProposed,
    citations,
    ...(pluginCitations.length && { pluginContext: pluginCitations }),
    ...(thinking && { thinking }),
    ...(result.servedBy && { servedBy: result.servedBy }),
    ...(result.fallbackFrom && { fallbackFrom: result.fallbackFrom }),
    ...(policy && { policy }),
    message: messageResult.message,
    ...(messageResult.branch && { branch: messageResult.branch }),
    chat: messageResult.chat,
    ...(debugInfo && { debug: debugInfo })
  };
}

/**
 * Test a template with sample values (dry run)
 */
async function testTemplate(templateId, sampleValues = {}, options = {}) {
  const template = promptService.getTemplate(templateId);
  if (!template) {
    return { success: false, error: `Template "${templateId}" not found` };
  }

  // Build the prompt without executing
  const buildResult = promptService.buildPrompt(templateId, sampleValues);
  if (!buildResult.success) {
    return buildResult;
  }

  // Optionally execute if requested
  if (options.execute) {
    return executePrompt(templateId, sampleValues, options);
  }

  // Just return the built prompt
  return {
    success: true,
    prompt: buildResult.prompt,
    template: {
      id: template.id,
      name: template.name
    },
    resolvedValues: buildResult.resolvedValues
  };
}

/**
 * Get available providers for UI dropdown
 */
function getAvailableProviders() {
  const { presets } = aiProvider.getProviders();

  return Object.entries(presets)
    .filter(([, preset]) => preset.enabled)
    .map(([key, preset]) => ({
      key,
      name: preset.name,
      harness: preset.harness,
      backend: preset.backend,
      models: preset.models
    }));
}

/**
 * Initialize prompt executor. The chat service finishes in the background (it never rejects).
 */
function initialize() {
  promptService.initialize();
  chatService.initialize();
  console.log(`🎯 Prompt executor initialized`);
}

module.exports = {
  initialize,
  executePrompt,
  executeChat,
  retryReply,
  testTemplate,
  resolveProvider,
  getAvailableProviders
};
