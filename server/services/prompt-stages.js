/**
 * Staged prompts: a prompt run as an ordered series of AI calls, each stage seeing the inputs,
 * stored variables and earlier stages' outputs it names.
 *
 * A staged prompt is a directory stages/<name>/ holding stage-config.json and one <stage>.md
 * template per stage. Shipped ones live in data_template/prompts/stages/, the user's own in
 * data/prompts/stages/; a user directory with the same name replaces the shipped one entirely.
 * Configs are validated strictly every time they are loaded. Format: docs/PROMPTS.md.
 *
 * Every AI call goes through the normal provider path (resolveProvider + provider.generate), so
 * retries, fallbacks, cooldowns and the usage ledger apply; calls are tagged prompt-stage:<name>.
 */

const fs = require('fs');
const path = require('path');
const { dataPath } = require('../utils/data-dir');
const { lint, render, tagNames } = require('../lib/prompt-template');
const { resolveInside } = require('../lib/safe-path');
const { TIERS, PRESET_ID_RE } = require('./ai/constants');

const SHIPPED_DIR = path.resolve(__dirname, '../../data_template/prompts/stages');
const USER_DIR = dataPath('prompts', 'stages');
const CONFIG_FILE = 'stage-config.json';

// Staged prompt and stage names: plain lower-case directory and file names. The usage ledger keeps
// 64 characters of a feature, so "prompt-stage:" plus a name always fits.
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const INPUT_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const STAGE_OUTPUT_RE = /^stages\.([^.]+)\.output$/;
const TOP_KEYS = ['description', 'inputs', 'stages'];
const INPUT_KEYS = ['name', 'description', 'required'];
const STAGE_KEYS = ['name', 'description', 'tier', 'preset', 'provider', 'output', 'include', 'maxTokens', 'temperature'];
const OUTPUTS = ['text', 'json'];
const MAX_TOKENS = 200000;
const FENCED = /^```[A-Za-z]*\s*([\s\S]*?)\s*```$/;
const JSON_REMINDER = '\n\nYour previous reply was not valid JSON. Reply again with valid JSON only: no code fences and no text before or after it.';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOwn = (value, key) => isPlainObject(value) && Object.prototype.hasOwnProperty.call(value, key);
const isStagedName = (name) => typeof name === 'string' && NAME_RE.test(name);
const listOr = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} or ${items.at(-1)}` : items[0]);

function readJsonFile(file) {
  const text = fs.readFileSync(file, 'utf8');
  try {
    return { value: JSON.parse(text) };
  } catch (err) {
    return { error: err.message };
  }
}

function parseJsonOutput(content) {
  const text = typeof content === 'string' ? content.trim() : '';
  const body = text.match(FENCED)?.[1] ?? text;
  try {
    return { ok: true, value: JSON.parse(body) };
  } catch {
    return { ok: false };
  }
}

// [{ name, description, required }]; strings are shorthand for a required input.
function validateInputs(inputs, err) {
  if (inputs === undefined) return [];
  if (!Array.isArray(inputs)) {
    err('"inputs" must be an array');
    return [];
  }
  const seen = new Set();
  const valid = [];
  inputs.forEach((entry, i) => {
    const input = typeof entry === 'string' ? { name: entry } : entry;
    const where = `inputs[${i}]${typeof input?.name === 'string' ? ` (${input.name})` : ''}`;
    if (!isPlainObject(input)) return err(`${where}: must be a name or an object`);
    for (const key of Object.keys(input)) if (!INPUT_KEYS.includes(key)) err(`${where}: unknown key "${key}"`);
    if (input.name === 'stages') return err(`inputs[${i}]: "stages" is reserved for stage outputs`);
    if (!INPUT_NAME_RE.test(input.name ?? '')) return err(`${where}: "name" must be letters, digits, "_" or "-"`);
    if (seen.has(input.name)) return err(`${where}: duplicate input "${input.name}"`);
    if (input.description !== undefined && typeof input.description !== 'string') err(`${where}: "description" must be a string`);
    if (input.required !== undefined && typeof input.required !== 'boolean') err(`${where}: "required" must be true or false`);
    seen.add(input.name);
    valid.push({ name: input.name, description: input.description || '', required: input.required !== false });
  });
  return valid;
}

function validateInclude(stage, { inputNames, earlier, allNames, hasVariable, err }) {
  if (stage.include === undefined) return [];
  if (!Array.isArray(stage.include)) {
    err('"include" must be an array of element names');
    return [];
  }
  const seen = new Set();
  for (const element of stage.include) {
    if (typeof element !== 'string') {
      err('"include" entries must be strings');
      continue;
    }
    if (seen.has(element)) {
      err(`element "${element}" is listed twice`);
      continue;
    }
    seen.add(element);
    const unknown = (why) => err(`unknown element "${element}": ${why}`);
    const output = STAGE_OUTPUT_RE.exec(element);
    if (output) {
      const target = output[1];
      if (target === stage.name) unknown('a stage cannot include its own output');
      else if (earlier.has(target)) continue;
      else if (allNames.has(target)) unknown(`stage "${target}" runs after "${stage.name}"`);
      else unknown(`there is no stage "${target}"`);
    } else if (element.startsWith('stages.') || element === 'stages') {
      unknown('stage outputs are included as stages.<name>.output');
    } else if (!inputNames.has(element) && !hasVariable(element)) {
      unknown('not an input or a stored variable');
    }
  }
  return stage.include.filter(e => typeof e === 'string');
}

/**
 * Strict validation of a parsed stage-config.json. Returns { errors, description, inputs, stages }
 * where stages holds the normalized config of each stage that has a usable name.
 */
function validateConfig(config, { configFile, hasVariable }) {
  const errors = [];
  const err = (message) => errors.push({ file: configFile, message });
  if (!isPlainObject(config)) {
    err('must be a JSON object');
    return { errors, description: '', inputs: [], stages: [] };
  }
  for (const key of Object.keys(config)) if (!TOP_KEYS.includes(key)) err(`unknown key "${key}"`);
  if (config.description !== undefined && typeof config.description !== 'string') err('"description" must be a string');
  const inputs = validateInputs(config.inputs, err);

  const list = Array.isArray(config.stages) ? config.stages : [];
  if (!list.length) err('"stages" must be a non-empty array');
  const allNames = new Set(list.map(s => s?.name).filter(isStagedName));
  const inputNames = new Set(inputs.map(i => i.name));
  const earlier = new Set();
  const stages = [];

  list.forEach((stage, i) => {
    const where = `stages[${i}]${typeof stage?.name === 'string' ? ` (${stage.name})` : ''}`;
    const stageErr = (message) => err(`${where}: ${message}`);
    if (!isPlainObject(stage)) return stageErr('must be an object');
    for (const key of Object.keys(stage)) if (!STAGE_KEYS.includes(key)) stageErr(`unknown key "${key}"`);
    const named = isStagedName(stage.name);
    if (!named) stageErr('"name" must be lower-case letters, digits, "_" or "-" (at most 48)');
    else if (earlier.has(stage.name)) stageErr(`duplicate stage name "${stage.name}"`);
    if (stage.description !== undefined && typeof stage.description !== 'string') stageErr('"description" must be a string');
    if (!TIERS.includes(stage.tier)) stageErr(`unknown tier ${JSON.stringify(stage.tier)} (use ${listOr(TIERS)})`);
    if (stage.preset !== undefined && stage.provider !== undefined) stageErr('set "preset" or "provider", not both');
    for (const key of ['preset', 'provider']) {
      if (stage[key] !== undefined && !(typeof stage[key] === 'string' && PRESET_ID_RE.test(stage[key]))) stageErr(`"${key}" must be a preset id`);
    }
    const output = stage.output ?? 'text';
    if (!OUTPUTS.includes(output)) stageErr('"output" must be "text" or "json"');
    if (stage.maxTokens !== undefined && !(Number.isInteger(stage.maxTokens) && stage.maxTokens >= 1 && stage.maxTokens <= MAX_TOKENS)) {
      stageErr(`"maxTokens" must be a whole number from 1 to ${MAX_TOKENS}`);
    }
    if (stage.temperature !== undefined && !(typeof stage.temperature === 'number' && stage.temperature >= 0 && stage.temperature <= 2)) {
      stageErr('"temperature" must be a number from 0 to 2');
    }
    const include = validateInclude(stage, { inputNames, earlier, allNames, hasVariable, err: stageErr });
    if (!named) return;
    earlier.add(stage.name);
    stages.push({
      name: stage.name,
      description: typeof stage.description === 'string' ? stage.description : '',
      tier: stage.tier,
      preset: stage.preset ?? stage.provider ?? null,
      output,
      include,
      ...(stage.maxTokens !== undefined && { maxTokens: stage.maxTokens }),
      ...(stage.temperature !== undefined && { temperature: stage.temperature })
    });
  });

  return { errors, description: typeof config.description === 'string' ? config.description : '', inputs, stages };
}

// A name a template looks up outside any section must be (inside) an included element.
const isCovered = (name, include) => include.some(e => name === e || name.startsWith(`${e}.`) || e.startsWith(`${name}.`));

function checkStageTemplate(stage, template, file) {
  const errors = lint(template).map(e => ({ file, ...e }));
  if (errors.length) return errors;
  return tagNames(template)
    .filter(t => t.depth === 0 && !isCovered(t.name, stage.include))
    .map(t => ({ file, line: t.line, column: t.column, message: `{{${t.name}}} is not an element of stage "${stage.name}" (add it to "include")` }));
}

function createPromptStages({
  shippedDir = SHIPPED_DIR,
  userDir = USER_DIR,
  getVariable = (id) => require('./prompt-service').getVariable(id),
  resolveProvider = (template, options) => require('./prompt-executor').resolveProvider(template, options),
  now = Date.now
} = {}) {
  const isDir = (dir) => fs.existsSync(dir) && fs.statSync(dir).isDirectory();

  function locate(name) {
    const user = resolveInside(userDir, name);
    if (isDir(user)) return { dir: user, source: 'user' };
    const shipped = resolveInside(shippedDir, name);
    if (isDir(shipped)) return { dir: shipped, source: 'shipped' };
    return null;
  }

  /**
   * A staged prompt with its stages, templates and every validation error
   * ({ file, line?, column?, message }), or null when there is none by that name.
   */
  function getStaged(name) {
    if (!isStagedName(name)) return null;
    const found = locate(name);
    if (!found) return null;
    const { dir, source } = found;
    const rel = (file) => `stages/${name}/${file}`;
    const configFile = rel(CONFIG_FILE);
    const empty = { name, source, description: '', inputs: [], stages: [] };

    if (!fs.existsSync(path.join(dir, CONFIG_FILE))) return { ...empty, errors: [{ file: configFile, message: 'missing' }] };
    const parsed = readJsonFile(path.join(dir, CONFIG_FILE));
    if (parsed.error) return { ...empty, errors: [{ file: configFile, message: `invalid JSON: ${parsed.error}` }] };

    const hasVariable = (id) => !!getVariable(id);
    const { errors, description, inputs, stages } = validateConfig(parsed.value, { configFile, hasVariable });
    const loaded = [];
    for (const stage of stages) {
      const file = rel(`${stage.name}.md`);
      const full = path.join(dir, `${stage.name}.md`);
      if (!fs.existsSync(full)) {
        errors.push({ file, message: 'missing: every stage needs its template file' });
        continue;
      }
      const template = fs.readFileSync(full, 'utf8');
      errors.push(...checkStageTemplate(stage, template, file));
      loaded.push({ ...stage, file, template });
    }
    const stageFiles = new Set(stages.map(s => `${s.name}.md`));
    for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.md') && !stageFiles.has(f)).sort()) {
      errors.push({ file: rel(file), message: 'not a stage in stage-config.json' });
    }
    return { name, source, description, inputs, stages: loaded, errors };
  }

  /** Every staged prompt (user and shipped, user first when both exist), as summaries. */
  function listStaged() {
    const names = new Set();
    for (const dir of [userDir, shippedDir]) {
      if (!isDir(dir)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory() && isStagedName(entry.name)) names.add(entry.name);
      }
    }
    return [...names].sort().map(name => {
      const staged = getStaged(name);
      return {
        name,
        source: staged.source,
        description: staged.description,
        inputs: staged.inputs,
        stages: staged.stages.map(s => s.name),
        valid: staged.errors.length === 0,
        errorCount: staged.errors.length
      };
    });
  }

  // The view a stage renders with: only its included elements.
  function stageView(stage, values, outputs) {
    const view = Object.create(null);
    for (const element of stage.include) {
      const output = STAGE_OUTPUT_RE.exec(element);
      if (output) {
        view.stages ??= Object.create(null);
        view.stages[output[1]] = { output: outputs[output[1]] };
      } else {
        view[element] = values[element] !== undefined ? values[element] : getVariable(element)?.content;
      }
    }
    return view;
  }

  async function callStage(stagedName, stage, prompt) {
    const resolved = await resolveProvider(stage.preset ? { provider: { preset: stage.preset } } : null, {});
    if (resolved.error) {
      const { code, reason, fix, presetId } = resolved.error;
      return { success: false, error: reason, code, fix, presetId };
    }
    const options = {
      modelType: stage.tier,
      feature: `prompt-stage:${stagedName}`,
      ...(stage.temperature !== undefined && { temperature: stage.temperature }),
      ...(stage.maxTokens !== undefined && { max_tokens: stage.maxTokens })
    };
    let calls = 0;
    const generate = (text) => {
      calls++;
      return resolved.provider.generate(text, options);
    };
    const meta = (result) => ({
      preset: resolved.key,
      calls,
      ...(result.servedBy && { servedBy: result.servedBy }),
      ...(result.fallbackFrom && { fallbackFrom: result.fallbackFrom }),
      ...(result.model && { model: result.model }),
      ...(result.usage && { usage: result.usage })
    });
    const failed = (result) => ({ success: false, error: result.error || 'unknown error', kind: result.kind, meta: meta(result) });

    let result = await generate(prompt);
    if (!result.success) return failed(result);
    if (stage.output === 'text') return { success: true, output: result.content, meta: meta(result) };

    let parsed = parseJsonOutput(result.content);
    if (!parsed.ok) {
      result = await generate(prompt + JSON_REMINDER);
      if (!result.success) return failed(result);
      parsed = parseJsonOutput(result.content);
    }
    if (!parsed.ok) {
      return { success: false, error: `Stage "${stage.name}" did not return valid JSON after one retry`, kind: 'invalid-json', meta: meta(result) };
    }
    return { success: true, output: parsed.value, meta: { ...meta(result), jsonRetried: calls > 1 } };
  }

  /**
   * Run a staged prompt's stages in order. inputs: { [inputName]: value }. With dryRun, every
   * stage is rendered and nothing is sent: earlier outputs and missing inputs become placeholders.
   * Returns null when there is no staged prompt by that name; otherwise
   * { success, name, source, dryRun, outputs, stages: [...], durationMs } or a failure naming
   * failedStage. A failed stage stops the run.
   */
  async function runStaged(name, inputs = {}, { dryRun = false } = {}) {
    const staged = getStaged(name);
    if (!staged) return null;
    if (staged.errors.length) {
      const [first] = staged.errors;
      const at = first.line ? `:${first.line}:${first.column}` : '';
      return {
        success: false,
        code: 'STAGED_INVALID',
        error: `Staged prompt "${name}" has ${staged.errors.length} error(s); first: ${first.file}${at} ${first.message}`,
        errors: staged.errors
      };
    }
    if (!isPlainObject(inputs)) return { success: false, code: 'INVALID_INPUTS', error: 'inputs must be an object' };

    const values = Object.create(null);
    const missing = [];
    for (const input of staged.inputs) {
      if (hasOwn(inputs, input.name) && inputs[input.name] !== undefined) values[input.name] = inputs[input.name];
      else if (dryRun) values[input.name] = `[${input.name}]`;
      else if (input.required) missing.push(input.name);
    }
    if (missing.length) {
      return { success: false, code: 'MISSING_INPUTS', error: `Missing required input${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}`, missing };
    }

    const runStart = now();
    const outputs = {};
    const results = [];
    for (const stage of staged.stages) {
      const prompt = render(stage.template, stageView(stage, values, outputs));
      const entry = { name: stage.name, format: stage.output, tier: stage.tier, prompt };
      if (dryRun) {
        outputs[stage.name] = `[output of stage "${stage.name}"]`;
        results.push({ ...entry, preset: stage.preset });
        continue;
      }
      const started = now();
      const outcome = await callStage(name, stage, prompt);
      const timed = { ...entry, ...outcome.meta, durationMs: now() - started };
      if (!outcome.success) {
        results.push({ ...timed, error: outcome.error });
        console.log(`❌ Staged prompt ${name}: stage ${stage.name} failed: ${outcome.error}`);
        return {
          success: false,
          name,
          failedStage: stage.name,
          error: outcome.kind === 'invalid-json' ? outcome.error : `Stage "${stage.name}" failed: ${outcome.error}`,
          ...(outcome.code && { code: outcome.code }),
          ...(outcome.kind && { kind: outcome.kind }),
          ...(outcome.fix && { fix: outcome.fix }),
          ...(outcome.presetId && { presetId: outcome.presetId }),
          stages: results,
          outputs,
          durationMs: now() - runStart
        };
      }
      outputs[stage.name] = outcome.output;
      results.push({ ...timed, output: outcome.output });
    }
    const durationMs = now() - runStart;
    if (!dryRun) console.log(`✅ Staged prompt ${name}: ${results.length} stage(s) in ${durationMs}ms`);
    return { success: true, name, source: staged.source, dryRun, outputs, stages: results, durationMs };
  }

  return { getStaged, listStaged, runStaged };
}

const defaultStages = createPromptStages();

module.exports = {
  createPromptStages,
  isStagedName,
  validateConfig,
  getStaged: defaultStages.getStaged,
  listStaged: defaultStages.listStaged,
  runStaged: defaultStages.runStaged,
  SHIPPED_DIR,
  USER_DIR
};
