/**
 * Prompts REST API Routes
 * Manages templates and variables
 */

const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const promptService = require('../services/prompt-service');
const promptExecutor = require('../services/prompt-executor');
const promptHistory = require('../services/prompt-history');
const promptStages = require('../services/prompt-stages');
const { lint, tagNames } = require('../lib/prompt-template');
const { verboseErrorHandler } = require('../middleware/error-handler');

// ============================================================================
// Template Routes
// ============================================================================

/**
 * GET /api/prompts/templates
 * List all templates (with isCore flag)
 */
router.get('/templates', (req, res) => {
  const templates = promptService.getTemplates().map(t => ({
    ...t,
    isCore: promptService.isCoreTemplate(t.id)
  }));
  res.json({ success: true, templates });
});

/**
 * GET /api/prompts/templates/core
 * Get list of core template IDs
 */
router.get('/templates/core', (req, res) => {
  const coreIds = promptService.getCoreTemplateIds();
  res.json({ success: true, coreIds });
});

/**
 * GET /api/prompts/templates/:id
 * Get a single template
 */
router.get('/templates/:id', (req, res) => {
  const template = promptService.getTemplate(req.params.id);

  if (!template) {
    return res.status(404).json({ success: false, error: 'Template not found' });
  }

  res.json({ success: true, template });
});

/**
 * POST /api/prompts/templates
 * Create a new template
 */
router.post('/templates', (req, res) => {
  const result = promptService.createTemplate(req.body);

  if (!result.success) {
    return res.status(400).json(result);
  }

  res.status(201).json(result);
});

/**
 * PUT /api/prompts/templates/:id
 * Update a template
 */
router.put('/templates/:id', (req, res) => {
  const result = promptService.updateTemplate(req.params.id, req.body);

  if (!result.success) {
    return res.status(400).json(result);
  }

  res.json(result);
});

/**
 * DELETE /api/prompts/templates/:id
 * Delete a template (core templates cannot be deleted)
 */
router.delete('/templates/:id', (req, res) => {
  const result = promptService.deleteTemplate(req.params.id);

  if (!result.success) {
    return res.status(400).json(result);
  }

  res.json(result);
});

/**
 * POST /api/prompts/templates/:id/reset
 * Reset a core template to its default value
 */
router.post('/templates/:id/reset', (req, res) => {
  const result = promptService.resetTemplate(req.params.id);

  if (!result.success) {
    return res.status(400).json(result);
  }

  res.json(result);
});

/**
 * POST /api/prompts/templates/:id/test
 * Test a template with sample values
 */
router.post('/templates/:id/test', async (req, res) => {
  const { values, execute } = req.body;

  const result = await promptExecutor.testTemplate(req.params.id, values || {}, {
    execute: execute === true
  });

  res.json(result);
});

/**
 * POST /api/prompts/templates/validate
 * Validate template syntax
 */
router.post('/templates/validate', (req, res) => {
  const { template } = req.body;

  if (!template) {
    return res.status(400).json({ success: false, error: 'Template content required' });
  }

  const result = promptService.validateTemplate(template);
  res.json({ success: true, ...result });
});

// ============================================================================
// Variable Routes
// ============================================================================

/**
 * GET /api/prompts/variables
 * List all variables (with isCore flag)
 */
router.get('/variables', (req, res) => {
  const variables = promptService.getVariables().map(v => ({
    ...v,
    isCore: promptService.isCoreVariable(v.id)
  }));
  res.json({ success: true, variables });
});

/**
 * GET /api/prompts/variables/core
 * Get list of core variable IDs
 */
router.get('/variables/core', (req, res) => {
  const coreIds = promptService.getCoreVariableIds();
  res.json({ success: true, coreIds });
});

/**
 * GET /api/prompts/variables/usage
 * Get variable usage across templates
 */
router.get('/variables/usage', (req, res) => {
  const usage = promptService.getVariableUsage();
  res.json({ success: true, usage });
});

/**
 * GET /api/prompts/variables/:id
 * Get a single variable
 */
router.get('/variables/:id', (req, res) => {
  const variable = promptService.getVariable(req.params.id);

  if (!variable) {
    return res.status(404).json({ success: false, error: 'Variable not found' });
  }

  res.json({ success: true, variable });
});

/**
 * POST /api/prompts/variables
 * Create a new variable
 */
router.post('/variables', (req, res) => {
  const result = promptService.createVariable(req.body);

  if (!result.success) {
    return res.status(400).json(result);
  }

  res.status(201).json(result);
});

/**
 * PUT /api/prompts/variables/:id
 * Update a variable
 */
router.put('/variables/:id', (req, res) => {
  const result = promptService.updateVariable(req.params.id, req.body);

  if (!result.success) {
    return res.status(400).json(result);
  }

  res.json(result);
});

/**
 * DELETE /api/prompts/variables/:id
 * Delete a variable (core variables cannot be deleted)
 */
router.delete('/variables/:id', (req, res) => {
  const result = promptService.deleteVariable(req.params.id);

  if (!result.success) {
    return res.status(400).json(result);
  }

  res.json(result);
});

/**
 * POST /api/prompts/variables/:id/reset
 * Reset a core variable to its default value
 */
router.post('/variables/:id/reset', (req, res) => {
  const result = promptService.resetVariable(req.params.id);

  if (!result.success) {
    return res.status(400).json(result);
  }

  res.json(result);
});

// ============================================================================
// History Routes (templates and variables)
// ============================================================================

const KIND = ':kind(templates|variables)';
const currentItem = (kind, id) => (kind === 'templates' ? promptService.getTemplate(id) : promptService.getVariable(id));
const notFound = (res, error) => res.status(404).json({ success: false, error });

// Every history route needs the item to exist.
router.use(`/${KIND}/:id/history`, (req, res, next) => {
  if (!currentItem(req.params.kind, req.params.id)) return notFound(res, 'Not found');
  next();
});

/**
 * GET /api/prompts/:kind/:id/history
 * List saved versions, newest first (summaries without the item)
 */
router.get(`/${KIND}/:id/history`, (req, res) => {
  res.json({ success: true, versions: promptHistory.listVersions(req.params.kind, req.params.id) });
});

/**
 * GET /api/prompts/:kind/:id/history/diff?from=<version|current>&to=<version|current>
 * Line diff between two versions
 */
router.get(`/${KIND}/:id/history/diff`, (req, res) => {
  const { kind, id } = req.params;
  const { from, to = 'current' } = req.query;
  if (typeof from !== 'string' || typeof to !== 'string') {
    return res.status(400).json({ success: false, error: 'from and to versions required' });
  }
  const diff = promptHistory.diffVersions(kind, id, from, to, currentItem(kind, id));
  if (!diff) return notFound(res, 'Version not found');
  res.json({ success: true, diff });
});

/**
 * GET /api/prompts/:kind/:id/history/:version
 * One saved version, with the item
 */
router.get(`/${KIND}/:id/history/:version`, (req, res) => {
  const version = promptHistory.getVersion(req.params.kind, req.params.id, req.params.version);
  if (!version) return notFound(res, 'Version not found');
  res.json({ success: true, version });
});

/**
 * POST /api/prompts/:kind/:id/history/:version/revert
 * Restore a version; saved as a new version, nothing is removed from the history
 */
router.post(`/${KIND}/:id/history/:version/revert`, (req, res) => {
  const { kind, id, version } = req.params;
  const result = kind === 'templates' ? promptService.revertTemplate(id, version) : promptService.revertVariable(id, version);
  if (!result.success) return notFound(res, result.error);
  res.json(result);
});

// ============================================================================
// Lint and Staged Prompt Routes
// ============================================================================

/**
 * POST /api/prompts/lint
 * Lint one template body: { valid, errors: [{ line, column, message }], names }
 */
router.post('/lint', (req, res) => {
  const template = req.body?.template;
  if (typeof template !== 'string') {
    return res.status(400).json({ success: false, error: 'template (a string) required' });
  }
  const errors = lint(template);
  const names = [...new Set(tagNames(template).map(t => t.name))];
  res.json({ success: true, valid: errors.length === 0, errors, names });
});

// Runs call AI (possibly a paid backend) once per stage, so they get their own limit.
const stageRunLimiter = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  handler: (req, res) => res.status(429).json({ success: false, error: 'Too many staged prompt runs; try again in a minute' })
});

const RUN_STATUS = { STAGED_INVALID: 400, MISSING_INPUTS: 400, INVALID_INPUTS: 400, PRESET_NOT_READY: 409, NO_PRESET_ASSIGNED: 409 };

router.use('/stages/:name', (req, res, next) => {
  if (!promptStages.isStagedName(req.params.name)) {
    return res.status(400).json({ success: false, error: 'Invalid staged prompt name' });
  }
  next();
});

/**
 * GET /api/prompts/stages
 * List staged prompts (user ones replace shipped ones of the same name)
 */
router.get('/stages', (req, res) => {
  res.json({ success: true, stages: promptStages.listStaged() });
});

/**
 * GET /api/prompts/stages/:name
 * One staged prompt: config, stage templates and validation errors
 */
router.get('/stages/:name', (req, res) => {
  const staged = promptStages.getStaged(req.params.name);
  if (!staged) return notFound(res, 'Staged prompt not found');
  res.json({ success: true, staged });
});

/**
 * POST /api/prompts/stages/:name/lint
 * Validate a staged prompt's config and lint its stage files
 */
router.post('/stages/:name/lint', (req, res) => {
  const staged = promptStages.getStaged(req.params.name);
  if (!staged) return notFound(res, 'Staged prompt not found');
  res.json({ success: true, valid: staged.errors.length === 0, errors: staged.errors });
});

/**
 * POST /api/prompts/stages/:name/run
 * Run the stages in order: { inputs, dryRun }. dryRun renders every stage without calling AI.
 */
router.post('/stages/:name/run', stageRunLimiter, async (req, res) => {
  const { inputs = {}, dryRun } = req.body || {};
  const result = await promptStages.runStaged(req.params.name, inputs, { dryRun: dryRun === true });
  if (!result) return notFound(res, 'Staged prompt not found');
  res.status(RUN_STATUS[result.code] || 200).json(result);
});

// ============================================================================
// Execution Routes
// ============================================================================

/**
 * POST /api/prompts/execute
 * Execute a template with variables
 */
router.post('/execute', async (req, res) => {
  const { templateId, variables, providerOverride, modelType, settings } = req.body;

  if (!templateId) {
    return res.status(400).json({ success: false, error: 'templateId required' });
  }

  const result = await promptExecutor.executePrompt(templateId, variables || {}, {
    providerOverride,
    modelType,
    settings
  });

  if (!result.success && (result.code === 'PRESET_NOT_READY' || result.code === 'NO_PRESET_ASSIGNED')) {
    return res.status(409).json(result);
  }

  res.json(result);
});

/**
 * GET /api/prompts/providers
 * Get available providers for template configuration
 */
router.get('/providers', (req, res) => {
  const providers = promptExecutor.getAvailableProviders();
  res.json({ success: true, providers });
});

// Prompt test and run results show why a run failed, so unexpected errors keep their (scrubbed) message.
router.use(['/templates/:id/test', '/stages/:name/run', '/execute'], verboseErrorHandler);

module.exports = router;
