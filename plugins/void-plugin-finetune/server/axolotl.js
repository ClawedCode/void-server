// Axolotl config generation and log parsing.
//
//   parseTrainingForm(body)                 the training form with every field bounded (throws a 400)
//   generateConfig({ form, format, paths }) the Axolotl YAML for a dataset format and file paths
//   parseProgress(line, progress)           step/total, loss, eval loss and epoch from a trainer log line
//
// Strings in the YAML are always JSON-quoted (valid YAML double-quoted scalars), and floats are written with a
// decimal point, never as 1e-5, because PyYAML (YAML 1.1) would read an exponent without a dot as a string.
const { bad } = require('./errors')
const { AXOLOTL_TYPES } = require('./dataset')

const DEFAULT_FORM = {
  baseModel: '',
  adapter: 'qlora',
  loraR: 16,
  loraAlpha: 32,
  loraDropout: 0.05,
  sequenceLen: 2048,
  microBatchSize: 2,
  gradientAccumulationSteps: 4,
  numEpochs: 3,
  learningRate: 0.0002,
  chatTemplate: 'tokenizer_default'
}

const ADAPTERS = ['qlora', 'lora']
// Axolotl's built-in chat templates the form offers; tokenizer_default uses the base model's own template
const CHAT_TEMPLATES = ['tokenizer_default', 'chatml', 'llama3', 'mistral_v1', 'gemma', 'qwen_25', 'phi_3']
// A Hugging Face repo id: owner/name, each part starting with a letter or digit
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/

// [field, kind, min, max]
const BOUNDS = [
  ['loraR', 'int', 1, 256],
  ['loraAlpha', 'int', 1, 1024],
  ['loraDropout', 'number', 0, 0.5],
  ['sequenceLen', 'int', 128, 32768],
  ['microBatchSize', 'int', 1, 64],
  ['gradientAccumulationSteps', 'int', 1, 256],
  ['numEpochs', 'int', 1, 50],
  ['learningRate', 'number', 0.000001, 0.01]
]

function parseTrainingForm (body = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('the training form must be an object')
  const form = { ...DEFAULT_FORM }
  const baseModel = body.baseModel
  if (typeof baseModel !== 'string' || !MODEL_ID.test(baseModel) || baseModel.includes('..')) {
    throw bad('baseModel must be a Hugging Face model id such as NousResearch/Llama-3.2-1B')
  }
  form.baseModel = baseModel
  if (body.adapter !== undefined) {
    if (!ADAPTERS.includes(body.adapter)) throw bad(`adapter must be one of ${ADAPTERS.join(', ')}`)
    form.adapter = body.adapter
  }
  if (body.chatTemplate !== undefined) {
    if (!CHAT_TEMPLATES.includes(body.chatTemplate)) throw bad(`chatTemplate must be one of ${CHAT_TEMPLATES.join(', ')}`)
    form.chatTemplate = body.chatTemplate
  }
  for (const [field, kind, min, max] of BOUNDS) {
    const value = body[field]
    if (value === undefined) continue
    const valid = typeof value === 'number' && Number.isFinite(value) && (kind !== 'int' || Number.isInteger(value)) && value >= min && value <= max
    if (!valid) throw bad(`${field} must be ${kind === 'int' ? 'a whole number' : 'a number'} from ${min} to ${max}`)
    form[field] = value
  }
  return form
}

// ---- YAML ----

const yamlNumber = (n) => {
  if (Number.isInteger(n)) return String(n)
  const s = String(n)
  return /e/i.test(s) ? n.toFixed(12).replace(/0+$/, '') : s
}

const yamlScalar = (value) => {
  if (typeof value === 'number') return yamlNumber(value)
  if (typeof value === 'boolean') return String(value)
  return JSON.stringify(String(value))
}

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

const yamlLines = (value, indent) => {
  const pad = ' '.repeat(indent)
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      if (!isMap(item)) return [`${pad}- ${yamlScalar(item)}`]
      const [first, ...rest] = yamlLines(item, indent + 2)
      return [`${pad}- ${first.slice(indent + 2)}`, ...rest]
    })
  }
  return Object.entries(value).flatMap(([key, v]) => {
    if (isMap(v) || Array.isArray(v)) return [`${pad}${key}:`, ...yamlLines(v, indent + 2)]
    return [`${pad}${key}: ${yamlScalar(v)}`]
  })
}

const toYaml = (value) => `${yamlLines(value, 0).join('\n')}\n`

// ---- config ----

const checkPath = (value, name) => {
  if (typeof value !== 'string' || !value || /[\u0000-\u001f\u007f]/.test(value)) throw bad(`${name} path is not usable`)
  return value
}

// The dataset entry for a format; `extra` adds the split for test_datasets
const datasetEntry = (format, filePath, extra = {}) => {
  const entry = { path: filePath, ds_type: 'json', ...extra, type: AXOLOTL_TYPES[format] }
  if (format === 'alpaca') return entry
  const chat = { ...entry, field_messages: format === 'sharegpt' ? 'conversations' : 'messages' }
  const mapped = format === 'sharegpt'
    ? {
        ...chat,
        message_property_mappings: { role: 'from', content: 'value' },
        roles: { user: ['human'], assistant: ['gpt'], system: ['system'] }
      }
    : chat
  return { ...mapped, roles_to_train: ['assistant'], train_on_eos: 'turn' }
}

function generateConfig ({ form, format, paths }) {
  if (!Object.hasOwn(AXOLOTL_TYPES, format)) throw bad('unknown dataset format')
  const train = checkPath(paths.train, 'train')
  const val = paths.val ? checkPath(paths.val, 'validation') : null
  const qlora = form.adapter === 'qlora'
  const config = {
    base_model: form.baseModel,
    load_in_8bit: false,
    load_in_4bit: qlora,
    adapter: form.adapter,
    lora_r: form.loraR,
    lora_alpha: form.loraAlpha,
    lora_dropout: form.loraDropout,
    lora_target_linear: true,
    ...(format !== 'alpaca' && { chat_template: form.chatTemplate }),
    datasets: [datasetEntry(format, train)],
    ...(val && { test_datasets: [datasetEntry(format, val, { split: 'train' })] }),
    val_set_size: 0,
    dataset_prepared_path: checkPath(paths.prepared, 'prepared'),
    output_dir: checkPath(paths.output, 'output'),
    sequence_len: form.sequenceLen,
    sample_packing: false,
    pad_to_sequence_len: true,
    micro_batch_size: form.microBatchSize,
    gradient_accumulation_steps: form.gradientAccumulationSteps,
    num_epochs: form.numEpochs,
    learning_rate: form.learningRate,
    optimizer: qlora ? 'paged_adamw_8bit' : 'adamw_torch',
    lr_scheduler: 'cosine',
    warmup_ratio: 0.05,
    bf16: 'auto',
    tf32: false,
    gradient_checkpointing: true,
    logging_steps: 1,
    save_strategy: 'epoch',
    ...(val && { eval_strategy: 'epoch' })
  }
  return `# Generated by void-plugin-finetune. Axolotl QLoRA/LoRA config.\n${toYaml(config)}`
}

// ---- progress ----

// A bare training progress bar: " 12%|█▏   | 12/100 [00:30<...". Bars with a description (dataset maps,
// tokenizing) start with text before the percentage and are ignored.
const PROGRESS_BAR = /^\s*\d{1,3}%\|[^|]*\|\s*(\d+)\/(\d+)\s*\[/
const metric = (name) => new RegExp(`'${name}':\\s*'?(-?\\d+(?:\\.\\d+)?(?:[eE]-?\\d+)?)'?`)
const LOSS = metric('loss')
const EVAL_LOSS = metric('eval_loss')
const EPOCH = metric('epoch')

function parseProgress (line, progress = {}) {
  const next = { ...progress }
  const bar = PROGRESS_BAR.exec(line)
  if (bar) {
    next.step = Number(bar[1])
    next.total = Number(bar[2])
  }
  if (line.includes('{') && !line.includes("'train_loss'")) {
    const loss = LOSS.exec(line)
    const evalLoss = EVAL_LOSS.exec(line)
    const epoch = EPOCH.exec(line)
    if (loss) next.loss = Number(loss[1])
    if (evalLoss) next.evalLoss = Number(evalLoss[1])
    if ((loss || evalLoss) && epoch) next.epoch = Number(epoch[1])
  }
  return next
}

module.exports = { DEFAULT_FORM, parseTrainingForm, generateConfig, toYaml, parseProgress }
