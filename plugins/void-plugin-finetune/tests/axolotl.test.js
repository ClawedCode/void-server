// Axolotl config generation: form bounds, the YAML text (types per dataset format, numbers PyYAML reads as
// floats, quoted strings) and progress parsing from trainer log lines.
const test = require('node:test')
const assert = require('node:assert/strict')
const { parseTrainingForm, generateConfig, toYaml, parseProgress, DEFAULT_FORM } = require('../server/axolotl')
require('./support/core-lib')

const paths = { train: '/data/ds/train.jsonl', val: '/data/ds/val.jsonl', output: '/data/jobs/j1/out', prepared: '/data/jobs/j1/prepared' }

test('the default form is valid and fills every field', () => {
  const form = parseTrainingForm({ baseModel: 'NousResearch/Llama-3.2-1B' })
  assert.deepEqual(form, { ...DEFAULT_FORM, baseModel: 'NousResearch/Llama-3.2-1B' })
})

test('bounds are enforced field by field', () => {
  const ok = { baseModel: 'org/model' }
  const bad = [
    [{ baseModel: '' }, /baseModel/],
    [{ baseModel: 'no-org' }, /baseModel/],
    [{ baseModel: 'org/../etc' }, /baseModel/],
    [{ baseModel: 'org/model\nadapter: lora' }, /baseModel/],
    [{ baseModel: 'org/model"; rm -rf /' }, /baseModel/],
    [{ ...ok, adapter: 'full' }, /adapter/],
    [{ ...ok, loraR: 0 }, /loraR/],
    [{ ...ok, loraR: 512 }, /loraR/],
    [{ ...ok, loraR: 8.5 }, /loraR/],
    [{ ...ok, loraAlpha: 5000 }, /loraAlpha/],
    [{ ...ok, loraDropout: 0.9 }, /loraDropout/],
    [{ ...ok, sequenceLen: 64 }, /sequenceLen/],
    [{ ...ok, sequenceLen: 100000 }, /sequenceLen/],
    [{ ...ok, microBatchSize: 0 }, /microBatchSize/],
    [{ ...ok, gradientAccumulationSteps: 1000 }, /gradientAccumulationSteps/],
    [{ ...ok, numEpochs: 0 }, /numEpochs/],
    [{ ...ok, learningRate: 0.5 }, /learningRate/],
    [{ ...ok, learningRate: '2e-4' }, /learningRate/],
    [{ ...ok, chatTemplate: 'custom-jinja' }, /chatTemplate/]
  ]
  for (const [input, error] of bad) assert.throws(() => parseTrainingForm(input), error, JSON.stringify(input))
  assert.equal(parseTrainingForm({ ...ok, learningRate: 0.000001 }).learningRate, 0.000001)
})

test('the YAML for a chat dataset uses chat_template with messages and trains on assistant turns', () => {
  const yaml = generateConfig({ form: parseTrainingForm({ baseModel: 'org/model' }), format: 'chat', paths })
  assert.match(yaml, /^base_model: "org\/model"$/m)
  assert.match(yaml, /^adapter: "qlora"$/m)
  assert.match(yaml, /^load_in_4bit: true$/m)
  assert.match(yaml, /^lora_r: 16$/m)
  assert.match(yaml, /^learning_rate: 0\.0002$/m)
  assert.match(yaml, /^chat_template: "tokenizer_default"$/m)
  assert.match(yaml, /^datasets:\n {2}- path: "\/data\/ds\/train\.jsonl"\n {4}ds_type: "json"\n {4}type: "chat_template"\n {4}field_messages: "messages"/m)
  assert.match(yaml, /roles_to_train:\n {6}- "assistant"/)
  assert.match(yaml, /^test_datasets:\n {2}- path: "\/data\/ds\/val\.jsonl"/m)
  assert.match(yaml, /^ {4}split: "train"$/m)
  assert.match(yaml, /^val_set_size: 0$/m)
  assert.match(yaml, /^output_dir: "\/data\/jobs\/j1\/out"$/m)
})

test('alpaca and sharegpt map to their Axolotl types; no validation file means no test_datasets', () => {
  const form = parseTrainingForm({ baseModel: 'org/model', adapter: 'lora' })
  const alpaca = generateConfig({ form, format: 'alpaca', paths: { ...paths, val: null } })
  assert.match(alpaca, /^ {4}type: "alpaca"$/m)
  assert.doesNotMatch(alpaca, /test_datasets/)
  assert.doesNotMatch(alpaca, /chat_template/)
  assert.match(alpaca, /^load_in_4bit: false$/m)
  assert.match(alpaca, /^adapter: "lora"$/m)
  const sharegpt = generateConfig({ form, format: 'sharegpt', paths })
  assert.match(sharegpt, /field_messages: "conversations"/)
  assert.match(sharegpt, /message_property_mappings:\n {6}role: "from"\n {6}content: "value"/)
  assert.match(sharegpt, /roles:\n {6}user:\n {8}- "human"\n {6}assistant:\n {8}- "gpt"/)
  assert.throws(() => generateConfig({ form, format: 'csv', paths }), /format/)
})

test('paths with control characters are refused', () => {
  const form = parseTrainingForm({ baseModel: 'org/model' })
  assert.throws(() => generateConfig({ form, format: 'chat', paths: { ...paths, train: '/a\nb' } }), /path/)
})

test('toYaml writes floats PyYAML reads as floats and quotes every string', () => {
  assert.equal(toYaml({ a: 0.000001, b: 1e-5, c: 3, d: true, e: 'x: y', f: [1, 'two'] }),
    'a: 0.000001\nb: 0.00001\nc: 3\nd: true\ne: "x: y"\nf:\n  - 1\n  - "two"\n')
})

test('progress is parsed from trainer progress bars and loss dictionaries', () => {
  let p = {}
  p = parseProgress(' 12%|█▏        | 12/100 [00:30<03:40,  2.50s/it]', p)
  assert.deepEqual(p, { step: 12, total: 100 })
  p = parseProgress("{'loss': 1.2345, 'grad_norm': 0.5, 'learning_rate': 0.0002, 'epoch': 0.12}", p)
  assert.deepEqual(p, { step: 12, total: 100, loss: 1.2345, epoch: 0.12 })
  p = parseProgress("{'loss': '0.9876', 'epoch': '0.5'}", p)
  assert.equal(p.loss, 0.9876)
  p = parseProgress("{'eval_loss': 1.1, 'epoch': 1.0}", p)
  assert.equal(p.evalLoss, 1.1)
  // dataset tokenizing bars carry a description and are not training steps
  assert.deepEqual(parseProgress('Tokenizing Prompts (num_proc=8): 100%|██████████| 500/500 [00:01<00:00]', { step: 3, total: 10 }), { step: 3, total: 10 })
  assert.deepEqual(parseProgress('nothing to see', {}), {})
})
