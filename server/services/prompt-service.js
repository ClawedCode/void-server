/**
 * Prompt Service
 * Manages templates and variables for prompt generation
 */

const fs = require('fs');
const path = require('path');
const { dataPath } = require('../utils/data-dir');
const { writeJsonAtomicSync } = require('../lib/atomic-json');
const { loadManifest, upgradeShippedDefaults } = require('../lib/prompt-defaults');
const history = require('./prompt-history');

const CONFIG_DIR = dataPath('prompts');
const TEMPLATE_DIR = path.resolve(__dirname, '../../data_template/prompts');
const TEMPLATES_PATH = path.join(CONFIG_DIR, 'templates.json');
const VARIABLES_PATH = path.join(CONFIG_DIR, 'variables.json');
const TEMPLATE_TEMPLATES_PATH = path.join(TEMPLATE_DIR, 'templates.json');
const TEMPLATE_VARIABLES_PATH = path.join(TEMPLATE_DIR, 'variables.json');

let templatesData = null;
let variablesData = null;
let defaultTemplates = null;
let defaultVariables = null;

/**
 * Load default templates from data_template (cached)
 */
function getDefaultTemplates() {
  if (!defaultTemplates) {
    if (fs.existsSync(TEMPLATE_TEMPLATES_PATH)) {
      defaultTemplates = JSON.parse(fs.readFileSync(TEMPLATE_TEMPLATES_PATH, 'utf8'));
    } else {
      defaultTemplates = { templates: {} };
    }
  }
  return defaultTemplates;
}

/**
 * Load default variables from data_template (cached)
 */
function getDefaultVariables() {
  if (!defaultVariables) {
    if (fs.existsSync(TEMPLATE_VARIABLES_PATH)) {
      defaultVariables = JSON.parse(fs.readFileSync(TEMPLATE_VARIABLES_PATH, 'utf8'));
    } else {
      defaultVariables = { variables: {} };
    }
  }
  return defaultVariables;
}

/**
 * Check if a template is a core template (defined in data_template)
 */
function isCoreTemplate(id) {
  const defaults = getDefaultTemplates();
  return !!defaults.templates[id];
}

/**
 * Check if a variable is a core variable (defined in data_template)
 */
function isCoreVariable(id) {
  const defaults = getDefaultVariables();
  return !!defaults.variables[id];
}

/**
 * Get list of core template IDs
 */
function getCoreTemplateIds() {
  const defaults = getDefaultTemplates();
  return Object.keys(defaults.templates);
}

/**
 * Get list of core variable IDs
 */
function getCoreVariableIds() {
  const defaults = getDefaultVariables();
  return Object.keys(defaults.variables);
}

/**
 * Ensure config directory exists
 */
function ensureConfigDir() {
  if (!fs.existsSync(CONFIG_DIR)) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
  }
}

/**
 * Check if a config file is empty or has no meaningful content
 */
function isEmptyConfig(filePath, key) {
  if (!fs.existsSync(filePath)) return true;
  const content = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return !content[key] || Object.keys(content[key]).length === 0;
}

/**
 * Replace stored items that are untouched copies of an earlier shipped default with the current
 * default (see lib/prompt-defaults.js). Mutates `items`; returns the upgrades for the history.
 * Idempotent: an upgraded item hashes as the current default and is skipped next time.
 */
function findDefaultUpgrades(kind, items, defaults) {
  const manifest = loadManifest()?.[kind];
  if (!manifest) return [];
  const upgrades = upgradeShippedDefaults({ kind, stored: items, defaults, manifest });
  for (const { id, next } of upgrades) items[id] = next;
  return upgrades;
}

// Recorded after the upgraded file is saved, so history never runs ahead of what is stored.
function recordDefaultUpgrades(kind, upgrades) {
  for (const { id, previous, next } of upgrades) {
    history.recordVersion(kind, id, next, { reason: 'default-upgrade', previous });
  }
}

/**
 * Load templates from disk and merge missing core templates
 */
function loadTemplates() {
  ensureConfigDir();

  // Copy from data_template if file doesn't exist OR is empty
  if (isEmptyConfig(TEMPLATES_PATH, 'templates')) {
    if (fs.existsSync(TEMPLATE_TEMPLATES_PATH)) {
      fs.copyFileSync(TEMPLATE_TEMPLATES_PATH, TEMPLATES_PATH);
      console.log('📋 Initialized templates from data_template');
    } else if (!fs.existsSync(TEMPLATES_PATH)) {
      writeJsonAtomicSync(TEMPLATES_PATH, { templates: {} });
    }
  }
  templatesData = JSON.parse(fs.readFileSync(TEMPLATES_PATH, 'utf8'));

  // Merge any missing core templates
  const defaults = getDefaultTemplates();
  let merged = 0;
  for (const [id, template] of Object.entries(defaults.templates)) {
    if (!templatesData.templates[id]) {
      templatesData.templates[id] = template;
      merged++;
    }
  }
  const upgrades = findDefaultUpgrades('templates', templatesData.templates, defaults.templates);
  if (merged > 0 || upgrades.length > 0) {
    saveTemplates();
    if (merged > 0) console.log(`📋 Added ${merged} missing core template(s)`);
  }
  recordDefaultUpgrades('templates', upgrades);

  return templatesData;
}

/**
 * Save templates to disk
 */
function saveTemplates() {
  if (!templatesData) return;
  writeJsonAtomicSync(TEMPLATES_PATH, templatesData);
}

/**
 * Load variables from disk and merge missing core variables
 */
function loadVariables() {
  ensureConfigDir();

  // Copy from data_template if file doesn't exist OR is empty
  if (isEmptyConfig(VARIABLES_PATH, 'variables')) {
    if (fs.existsSync(TEMPLATE_VARIABLES_PATH)) {
      fs.copyFileSync(TEMPLATE_VARIABLES_PATH, VARIABLES_PATH);
      console.log('📋 Initialized variables from data_template');
    } else if (!fs.existsSync(VARIABLES_PATH)) {
      writeJsonAtomicSync(VARIABLES_PATH, { variables: {} });
    }
  }
  variablesData = JSON.parse(fs.readFileSync(VARIABLES_PATH, 'utf8'));

  // Merge any missing core variables
  const defaults = getDefaultVariables();
  let merged = 0;
  for (const [id, variable] of Object.entries(defaults.variables)) {
    if (!variablesData.variables[id]) {
      variablesData.variables[id] = variable;
      merged++;
    }
  }
  const upgrades = findDefaultUpgrades('variables', variablesData.variables, defaults.variables);
  if (merged > 0 || upgrades.length > 0) {
    saveVariables();
    if (merged > 0) console.log(`📋 Added ${merged} missing core variable(s)`);
  }
  recordDefaultUpgrades('variables', upgrades);

  return variablesData;
}

/**
 * Save variables to disk
 */
function saveVariables() {
  if (!variablesData) return;
  writeJsonAtomicSync(VARIABLES_PATH, variablesData);
}

// ============================================================================
// Template CRUD
// ============================================================================

/**
 * Get all templates
 */
function getTemplates() {
  if (!templatesData) loadTemplates();
  return Object.values(templatesData.templates);
}

/**
 * Get template by ID
 */
function getTemplate(id) {
  if (!templatesData) loadTemplates();
  return templatesData.templates[id] || null;
}

/**
 * Create a new template
 */
function createTemplate(data) {
  if (!templatesData) loadTemplates();

  const id = data.id || `template-${Date.now()}`;

  if (templatesData.templates[id]) {
    return { success: false, error: `Template with ID "${id}" already exists` };
  }

  const now = new Date().toISOString();
  const template = {
    id,
    name: data.name || 'Untitled Template',
    description: data.description || '',
    template: data.template || '',
    variables: data.variables || [],
    provider: data.provider || null,
    settings: data.settings || {},
    createdAt: now,
    updatedAt: now
  };

  templatesData.templates[id] = template;
  saveTemplates();
  history.recordVersion('templates', id, template, { reason: 'create' });

  console.log(`📝 Created template: ${template.name}`);
  return { success: true, template };
}

/**
 * Update an existing template
 */
function updateTemplate(id, updates) {
  if (!templatesData) loadTemplates();

  if (!templatesData.templates[id]) {
    return { success: false, error: `Template "${id}" not found` };
  }

  const template = templatesData.templates[id];

  templatesData.templates[id] = {
    ...template,
    ...updates,
    id, // Prevent ID change
    updatedAt: new Date().toISOString()
  };

  saveTemplates();
  history.recordVersion('templates', id, templatesData.templates[id], { reason: 'update', previous: template });

  console.log(`✏️ Updated template: ${templatesData.templates[id].name}`);
  return { success: true, template: templatesData.templates[id] };
}

/**
 * Delete a template (core templates cannot be deleted)
 */
function deleteTemplate(id) {
  if (!templatesData) loadTemplates();

  if (!templatesData.templates[id]) {
    return { success: false, error: `Template "${id}" not found` };
  }

  if (isCoreTemplate(id)) {
    return { success: false, error: `Cannot delete core template "${id}". You can reset it to defaults instead.` };
  }

  const name = templatesData.templates[id].name;
  delete templatesData.templates[id];
  saveTemplates();

  console.log(`🗑️ Deleted template: ${name}`);
  return { success: true, message: `Deleted template "${name}"` };
}

/**
 * Reset a core template to its default value
 */
function resetTemplate(id) {
  if (!templatesData) loadTemplates();
  const defaults = getDefaultTemplates();

  if (!defaults.templates[id]) {
    return { success: false, error: `Template "${id}" is not a core template and cannot be reset` };
  }

  const previous = templatesData.templates[id];
  templatesData.templates[id] = { ...defaults.templates[id] };
  saveTemplates();
  history.recordVersion('templates', id, templatesData.templates[id], { reason: 'reset', previous });

  console.log(`🔄 Reset template to default: ${templatesData.templates[id].name}`);
  return { success: true, template: templatesData.templates[id] };
}

// ============================================================================
// Variable CRUD
// ============================================================================

/**
 * Get all variables
 */
function getVariables() {
  if (!variablesData) loadVariables();
  return Object.values(variablesData.variables);
}

/**
 * Get variable by ID
 */
function getVariable(id) {
  if (!variablesData) loadVariables();
  return variablesData.variables[id] || null;
}

/**
 * Create a new variable
 */
function createVariable(data) {
  if (!variablesData) loadVariables();

  const id = data.id || `var-${Date.now()}`;

  if (variablesData.variables[id]) {
    return { success: false, error: `Variable with ID "${id}" already exists` };
  }

  const variable = {
    id,
    name: data.name || 'Untitled Variable',
    category: data.category || 'general',
    description: data.description || '',
    content: data.content || ''
  };

  variablesData.variables[id] = variable;
  saveVariables();
  history.recordVersion('variables', id, variable, { reason: 'create' });

  console.log(`📝 Created variable: ${variable.name}`);
  return { success: true, variable };
}

/**
 * Update an existing variable
 */
function updateVariable(id, updates) {
  if (!variablesData) loadVariables();

  if (!variablesData.variables[id]) {
    return { success: false, error: `Variable "${id}" not found` };
  }

  const variable = variablesData.variables[id];

  variablesData.variables[id] = {
    ...variable,
    ...updates,
    id // Prevent ID change
  };

  saveVariables();
  history.recordVersion('variables', id, variablesData.variables[id], { reason: 'update', previous: variable });

  console.log(`✏️ Updated variable: ${variablesData.variables[id].name}`);
  return { success: true, variable: variablesData.variables[id] };
}

/**
 * Delete a variable (core variables cannot be deleted)
 */
function deleteVariable(id) {
  if (!variablesData) loadVariables();

  if (!variablesData.variables[id]) {
    return { success: false, error: `Variable "${id}" not found` };
  }

  if (isCoreVariable(id)) {
    return { success: false, error: `Cannot delete core variable "${id}". You can reset it to defaults instead.` };
  }

  const name = variablesData.variables[id].name;
  delete variablesData.variables[id];
  saveVariables();

  console.log(`🗑️ Deleted variable: ${name}`);
  return { success: true, message: `Deleted variable "${name}"` };
}

/**
 * Reset a core variable to its default value
 */
function resetVariable(id) {
  if (!variablesData) loadVariables();
  const defaults = getDefaultVariables();

  if (!defaults.variables[id]) {
    return { success: false, error: `Variable "${id}" is not a core variable and cannot be reset` };
  }

  const previous = variablesData.variables[id];
  variablesData.variables[id] = { ...defaults.variables[id] };
  saveVariables();
  history.recordVersion('variables', id, variablesData.variables[id], { reason: 'reset', previous });

  console.log(`🔄 Reset variable to default: ${variablesData.variables[id].name}`);
  return { success: true, variable: variablesData.variables[id] };
}

// ============================================================================
// History
// ============================================================================

/**
 * Restore a version from an item's history. The restored state is saved as a new version
 * (reason "revert"); no history is removed.
 */
function revertItem(kind, id, version) {
  const isTemplate = kind === 'templates';
  const store = isTemplate ? (templatesData || loadTemplates()).templates : (variablesData || loadVariables()).variables;
  const label = isTemplate ? 'Template' : 'Variable';
  const current = store[id];
  if (!current) {
    return { success: false, error: `${label} "${id}" not found` };
  }
  const snapshot = history.getVersion(kind, id, version);
  if (!snapshot) {
    return { success: false, error: `Version "${version}" of ${label.toLowerCase()} "${id}" not found` };
  }

  const next = { ...snapshot.item, id };
  if (isTemplate) {
    if (current.createdAt) next.createdAt = current.createdAt;
    next.updatedAt = new Date().toISOString();
  }
  store[id] = next;
  if (isTemplate) saveTemplates();
  else saveVariables();
  const saved = history.recordVersion(kind, id, next, { reason: 'revert', revertedFrom: version });

  console.log(`⏪ Reverted ${label.toLowerCase()} ${id} to version ${version}`);
  return { success: true, item: next, version: saved.version };
}

function revertTemplate(id, version) {
  const { item, ...rest } = revertItem('templates', id, version);
  return item ? { ...rest, template: item } : rest;
}

function revertVariable(id, version) {
  const { item, ...rest } = revertItem('variables', id, version);
  return item ? { ...rest, variable: item } : rest;
}

// ============================================================================
// Template Building
// ============================================================================

/**
 * Build a prompt from a template with variable substitution
 * Supports Mustache-like syntax: {{variableName}}
 * Also supports sections: {{#varName}}content{{/varName}} (renders if var exists)
 */
function buildPrompt(templateId, providedValues = {}) {
  if (!templatesData) loadTemplates();
  if (!variablesData) loadVariables();

  const template = templatesData.templates[templateId];
  if (!template) {
    return { success: false, error: `Template "${templateId}" not found` };
  }

  let result = template.template;

  // Resolve variable values - merge stored variables with provided values
  const resolvedValues = {};

  for (const varName of template.variables) {
    // Check provided values first, then fall back to stored variable content
    if (providedValues[varName] !== undefined) {
      resolvedValues[varName] = providedValues[varName];
    } else if (variablesData.variables[varName]) {
      resolvedValues[varName] = variablesData.variables[varName].content;
    } else {
      resolvedValues[varName] = '';
    }
  }

  // Also include any extra provided values not in template.variables
  for (const [key, value] of Object.entries(providedValues)) {
    if (resolvedValues[key] === undefined) {
      resolvedValues[key] = value;
    }
  }

  // Process sections first: {{#varName}}content{{/varName}}
  const sectionRegex = /\{\{#(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/g;
  result = result.replace(sectionRegex, (match, varName, content) => {
    const value = resolvedValues[varName];
    // If value is truthy (exists and not empty), render the content
    if (value && (Array.isArray(value) ? value.length > 0 : true)) {
      // An array renders the body once per item, {{.}} standing for the item (chat history);
      // a body without {{.}} gets the items joined with newlines
      if (Array.isArray(value)) {
        if (!content.includes('{{.}}')) return value.join('\n');
        return value.map(item => content.replace(/\{\{\.\}\}/g, () => String(item))).join('');
      }
      // Otherwise substitute the variable in the content (a function, so `$&` in values stays literal)
      return content.replace(new RegExp(`\\{\\{${varName}\\}\\}`, 'g'), () => value);
    }
    return '';
  });

  // Then substitute simple variables: {{variableName}}
  const varRegex = /\{\{(\w+)\}\}/g;
  result = result.replace(varRegex, (match, varName) => {
    const value = resolvedValues[varName];
    if (Array.isArray(value)) {
      return value.join('\n');
    }
    return value !== undefined ? value : match;
  });

  return {
    success: true,
    prompt: result.trim(),
    template,
    resolvedValues
  };
}

/**
 * Validate a template's syntax
 */
function validateTemplate(templateStr) {
  const errors = [];

  // Check for unmatched section tags
  const openSections = [];
  const sectionOpenRegex = /\{\{#(\w+)\}\}/g;
  const sectionCloseRegex = /\{\{\/(\w+)\}\}/g;

  let match;
  while ((match = sectionOpenRegex.exec(templateStr)) !== null) {
    openSections.push(match[1]);
  }

  while ((match = sectionCloseRegex.exec(templateStr)) !== null) {
    const idx = openSections.indexOf(match[1]);
    if (idx === -1) {
      errors.push(`Unmatched closing tag: {{/${match[1]}}}`);
    } else {
      openSections.splice(idx, 1);
    }
  }

  for (const unclosed of openSections) {
    errors.push(`Unclosed section tag: {{#${unclosed}}}`);
  }

  // Extract all variable references
  const varRegex = /\{\{#?(\w+)\}\}/g;
  const variables = new Set();
  while ((match = varRegex.exec(templateStr)) !== null) {
    variables.add(match[1]);
  }

  return {
    valid: errors.length === 0,
    errors,
    variables: [...variables]
  };
}

/**
 * Get variables used by templates
 */
function getVariableUsage() {
  if (!templatesData) loadTemplates();
  if (!variablesData) loadVariables();

  const usage = {};

  for (const variable of Object.values(variablesData.variables)) {
    usage[variable.id] = {
      variable,
      usedBy: []
    };
  }

  for (const template of Object.values(templatesData.templates)) {
    for (const varId of template.variables || []) {
      if (usage[varId]) {
        usage[varId].usedBy.push({
          id: template.id,
          name: template.name
        });
      }
    }
  }

  return usage;
}

/**
 * Initialize prompt service
 */
function initialize() {
  loadTemplates();
  loadVariables();
  console.log(`📋 Prompt service initialized (${Object.keys(templatesData.templates).length} templates, ${Object.keys(variablesData.variables).length} variables)`);
}

module.exports = {
  initialize,
  loadTemplates,
  loadVariables,
  saveTemplates,
  saveVariables,
  getTemplates,
  getTemplate,
  createTemplate,
  updateTemplate,
  deleteTemplate,
  resetTemplate,
  revertTemplate,
  isCoreTemplate,
  getCoreTemplateIds,
  getVariables,
  getVariable,
  createVariable,
  updateVariable,
  deleteVariable,
  resetVariable,
  revertVariable,
  isCoreVariable,
  getCoreVariableIds,
  buildPrompt,
  validateTemplate,
  getVariableUsage
};
