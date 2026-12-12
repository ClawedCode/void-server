// Dataset building: sources, formats, the secret and untrusted filters, dedupe, length filters, the seeded
// split and token estimates. Pure functions over synthetic chats and memories; the real scrubber is used.
const test = require('node:test')
const assert = require('node:assert/strict')
const bip39 = require('bip39')
const { scrub, secretKinds } = require('../../../server/lib/scrub')
const { createSafety } = require('../server/safety')
const { parseSpec, buildDataset, formatRecord, splitIds, normalizedHash, estimateTokens, AXOLOTL_TYPES } = require('../server/dataset')
require('./support/core-lib')

const safety = createSafety({ scrubSecrets: scrub, secretKinds })
const alnum = (n) => Array.from({ length: n }, (_, i) => 'aB3dE5gH7jK9mN2pQ4sT6vW8xY'[(i * 7) % 26]).join('')
const base58 = (n) => Array.from({ length: n }, (_, i) => '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'[(i * 13 + 5) % 58]).join('')

const turn = (role, content, timestamp = '2026-03-01T10:00:00Z') => ({ role, content, timestamp })

const chat = (id, messages, extra = {}) => ({ id, title: `Chat ${id}`, space: null, createdAt: '2026-03-01T00:00:00Z', messages, ...extra })

const CHATS = [
  chat('c1', [
    turn('user', 'How do I water a fern properly?'),
    turn('assistant', 'Keep the soil moist but never soggy, and mist the fronds.'),
    turn('user', 'And how much light does it want?'),
    turn('assistant', 'Bright, indirect light; direct sun scorches the fronds.')
  ]),
  chat('c2', [
    turn('assistant', 'Leading assistant message is dropped.'),
    turn('user', 'Name a good first houseplant.'),
    turn('user', 'Something hard to kill.'),
    turn('assistant', 'A snake plant tolerates low light and missed waterings.'),
    turn('user', 'Trailing user message without a reply.')
  ], { space: 'garden' }),
  chat('c3', [
    turn('user', 'Here is my key, keep it safe please'),
    turn('assistant', `Stored: ${['sk', alnum(40)].join('-')}`)
  ])
]

const MEMORIES = [
  { id: 'mem_1', text: 'The owner prefers terracotta pots for succulents.', context: '', category: 'social', scope: 'shared', tags: ['plants', 'pots'], source: 'manual', untrusted: false },
  { id: 'mem_2', text: 'A peer server claims ferns like full sun.', context: '', category: 'void', scope: 'shared', tags: [], source: 'federation', untrusted: true },
  { id: 'mem_3', text: 'Work notes live in the blue notebook on the desk.', context: '', category: 'social', scope: 'space:work', tags: [], source: 'manual', untrusted: false },
  { id: 'mem_4', text: 'the owner prefers   TERRACOTTA pots for succulents.', context: '', category: 'social', scope: 'shared', tags: ['plants', 'pots'], source: 'manual', untrusted: false }
]

const spec = (overrides = {}) => parseSpec({
  format: 'chat',
  chats: { enabled: true },
  memories: { enabled: true },
  filters: { minChars: 10, maxChars: 10000, dedupe: true },
  split: { validation: 0, seed: 1 },
  ...overrides
})

test('parseSpec fills defaults and rejects bad input', () => {
  const s = parseSpec({})
  assert.equal(s.format, 'chat')
  assert.equal(s.chats.unit, 'conversation')
  assert.equal(s.memories.includeUntrusted, false)
  assert.equal(s.filters.dedupe, true)
  assert.equal(s.split.validation, 0.1)
  assert.throws(() => parseSpec({ format: 'csv' }), /format/)
  assert.throws(() => parseSpec({ split: { validation: 0.9 } }), /validation/)
  assert.throws(() => parseSpec({ filters: { minChars: 50, maxChars: 10 } }), /maxChars/)
  assert.throws(() => parseSpec({ chats: { from: 'yesterday' } }), /from/)
  assert.throws(() => parseSpec({ chats: { ids: ['../x'] } }), /ids/)
  assert.throws(() => parseSpec({ memories: { scopes: ['nowhere'] } }), /scope/)
  assert.throws(() => parseSpec({ exclude: 'all' }), /exclude/)
  assert.throws(() => parseSpec({ systemPrompt: 'x'.repeat(5000) }), /systemPrompt/)
})

test('chat conversations keep alternating user/assistant turns; leading assistant and trailing user turns are dropped', async () => {
  const result = await buildDataset({ chats: CHATS.slice(0, 2), memories: [], spec: spec({ memories: { enabled: false } }), safety })
  const c2 = result.items.find(i => i.id === 'chat:c2')
  assert.deepEqual(c2.turns.map(t => t.role), ['user', 'assistant'])
  assert.equal(c2.turns[0].content, 'Name a good first houseplant.\n\nSomething hard to kill.')
  assert.equal(result.train.length, 2)
  assert.deepEqual(result.train[0].messages.map(m => m.role), ['user', 'assistant', 'user', 'assistant'])
})

test('exchange unit makes one item per user/assistant pair', async () => {
  const result = await buildDataset({ chats: CHATS.slice(0, 1), memories: [], spec: spec({ chats: { enabled: true, unit: 'exchange' }, memories: { enabled: false } }), safety })
  assert.deepEqual(result.items.map(i => i.id), ['chat:c1#1', 'chat:c1#2'])
  assert.equal(result.train[1].messages[0].content, 'And how much light does it want?')
})

test('chat filters: ids, spaces and a date range on message timestamps', async () => {
  const dated = [chat('d1', [turn('user', 'Old question about soil?', '2025-01-01T00:00:00Z'), turn('assistant', 'Old answer about soil.', '2025-01-01T00:00:01Z'),
    turn('user', 'New question about soil?', '2026-05-01T00:00:00Z'), turn('assistant', 'New answer about soil.', '2026-05-01T00:00:01Z')])]
  const byRange = await buildDataset({ chats: dated, memories: [], spec: spec({ chats: { enabled: true, from: '2026-01-01', to: '2026-12-31' }, memories: { enabled: false } }), safety })
  assert.equal(byRange.items[0].turns[0].content, 'New question about soil?')
  const bySpace = await buildDataset({ chats: CHATS, memories: [], spec: spec({ chats: { enabled: true, spaces: ['garden'] }, memories: { enabled: false } }), safety })
  assert.deepEqual(bySpace.items.map(i => i.id), ['chat:c2'])
  const byId = await buildDataset({ chats: CHATS, memories: [], spec: spec({ chats: { enabled: true, ids: ['c1'] }, memories: { enabled: false } }), safety })
  assert.deepEqual(byId.items.map(i => i.id), ['chat:c1'])
})

test('memories become deterministic instruction pairs, filtered by category and scope', async () => {
  const result = await buildDataset({ chats: [], memories: MEMORIES, spec: spec({ chats: { enabled: false }, memories: { enabled: true, categories: ['social'], scopes: ['shared'] }, filters: { dedupe: false, minChars: 1, maxChars: 10000 } }), safety })
  assert.deepEqual(result.items.map(i => i.id), ['memory:mem_1', 'memory:mem_4'])
  assert.deepEqual(result.items[0].turns, [
    { role: 'user', content: 'What do you remember about plants and pots?' },
    { role: 'assistant', content: 'The owner prefers terracotta pots for succulents.' }
  ])
  const untagged = await buildDataset({ chats: [], memories: [MEMORIES[2]], spec: spec({ chats: { enabled: false } }), safety })
  assert.equal(untagged.items[0].turns[0].content, 'Share a memory from the social category.')
})

test('untrusted memories (federation, marketplace) are skipped by default and counted', async () => {
  const result = await buildDataset({ chats: [], memories: MEMORIES, spec: spec({ chats: { enabled: false } }), safety })
  assert.ok(!result.items.some(i => i.id === 'memory:mem_2'))
  assert.equal(result.stats.untrustedSkipped, 1)
  const opted = await buildDataset({ chats: [], memories: MEMORIES, spec: spec({ chats: { enabled: false }, memories: { enabled: true, includeUntrusted: true } }), safety })
  const item = opted.items.find(i => i.id === 'memory:mem_2')
  assert.equal(item.untrusted, true)
  assert.equal(opted.stats.untrustedSkipped, 0)
})

test('items with secrets are dropped with a visible count and their text is not returned', async () => {
  const mnemonic = bip39.wordlists.english.slice(300, 312)
  const memories = [
    { id: 'k1', text: `My seed is ${mnemonic.join(' ')}`, category: 'economic', scope: 'shared', tags: [], source: 'manual', untrusted: false },
    { id: 'k2', text: `Numbered: ${mnemonic.map((w, i) => `${i + 1}. ${w}`).join(' ')}`, category: 'economic', scope: 'shared', tags: [], source: 'manual', untrusted: false },
    { id: 'k3', text: `Signing key is ${base58(88)} keep it`, category: 'economic', scope: 'shared', tags: [], source: 'manual', untrusted: false },
    { id: 'k4', text: `Keypair file: [${Array.from({ length: 64 }, (_, i) => (i * 37) % 256).join(',')}]`, category: 'economic', scope: 'shared', tags: [], source: 'manual', untrusted: false },
    { id: 'k5', text: `db password = Hunter2${alnum(6)} for prod`, category: 'economic', scope: 'shared', tags: [], source: 'manual', untrusted: false },
    { id: 'ok', text: 'A perfectly ordinary memory about pots.', category: 'social', scope: 'shared', tags: [], source: 'manual', untrusted: false }
  ]
  const result = await buildDataset({ chats: CHATS, memories, spec: spec(), safety })
  const dropped = result.items.filter(i => i.reason === 'secret')
  assert.deepEqual(dropped.map(i => i.id).sort(), ['chat:c3', 'memory:k1', 'memory:k2', 'memory:k3', 'memory:k4', 'memory:k5'])
  assert.ok(dropped.every(i => i.turns === undefined), 'secret items carry no text')
  assert.equal(result.stats.dropped.secret, 6)
  assert.ok(result.stats.secretKinds['api-key'] >= 1)
  assert.ok(result.stats.secretKinds.mnemonic >= 2)
  const text = JSON.stringify(result.train)
  assert.ok(!text.includes(mnemonic[3]) && !text.includes('Hunter2'))
})

test('dedupe drops normalised duplicates, keeping the first', async () => {
  assert.equal(normalizedHash([{ role: 'user', content: 'A  b' }]), normalizedHash([{ role: 'user', content: ' a b ' }]))
  assert.notEqual(normalizedHash([{ role: 'user', content: 'a b' }]), normalizedHash([{ role: 'assistant', content: 'a b' }]))
  const result = await buildDataset({ chats: [], memories: MEMORIES, spec: spec({ chats: { enabled: false } }), safety })
  assert.equal(result.items.find(i => i.id === 'memory:mem_4').reason, 'duplicate')
  assert.equal(result.stats.dropped.duplicate, 1)
  const off = await buildDataset({ chats: [], memories: MEMORIES, spec: spec({ chats: { enabled: false }, filters: { dedupe: false, minChars: 1, maxChars: 10000 } }), safety })
  assert.equal(off.items.find(i => i.id === 'memory:mem_4').status, 'kept')
})

test('length filters and owner exclusions', async () => {
  const result = await buildDataset({
    chats: CHATS.slice(0, 2),
    memories: [],
    spec: spec({ memories: { enabled: false }, filters: { minChars: 10, maxChars: 150, dedupe: true }, exclude: ['chat:c2'] }),
    safety
  })
  assert.equal(result.items.find(i => i.id === 'chat:c1').reason, 'too_long')
  assert.equal(result.items.find(i => i.id === 'chat:c2').status, 'excluded')
  assert.equal(result.stats.kept, 0)
  const short = await buildDataset({ chats: CHATS.slice(0, 1), memories: [], spec: spec({ memories: { enabled: false }, filters: { minChars: 5000, maxChars: 10000 } }), safety })
  assert.equal(short.items[0].reason, 'too_short')
})

test('the split is deterministic for a seed and changes with it', async () => {
  const ids = Array.from({ length: 50 }, (_, i) => `memory:m${i}`)
  const a = splitIds(ids, { validation: 0.2, seed: 7 })
  const b = splitIds([...ids].reverse(), { validation: 0.2, seed: 7 })
  const c = splitIds(ids, { validation: 0.2, seed: 8 })
  assert.equal(a.size, 10)
  assert.deepEqual([...a].sort(), [...b].sort(), 'input order does not matter')
  assert.notDeepEqual([...a].sort(), [...c].sort())
  assert.equal(splitIds(['one'], { validation: 0.2, seed: 1 }).size, 0, 'a single item stays in train')
  assert.equal(splitIds(ids.slice(0, 3), { validation: 0.01, seed: 1 }).size, 1, 'a non-zero ratio keeps at least one validation item')
  assert.equal(splitIds(ids, { validation: 0, seed: 1 }).size, 0)

  const memories = ids.map((id, i) => ({ id: id.slice(7), text: `Memory number ${i} about something distinct ${i * 7}.`, category: 'social', scope: 'shared', tags: [], source: 'manual', untrusted: false }))
  const run = () => buildDataset({ chats: [], memories, spec: spec({ chats: { enabled: false }, split: { validation: 0.2, seed: 7 } }), safety })
  const [r1, r2] = await Promise.all([run(), run()])
  assert.deepEqual(r1.val, r2.val)
  assert.equal(r1.val.length, 10)
  assert.equal(r1.train.length, 40)
  assert.equal(r1.stats.train, 40)
  assert.equal(r1.stats.val, 10)
})

test('formats: chat, alpaca and sharegpt records, with the system prompt where the format has one', () => {
  const turns = [
    { role: 'user', content: 'q1' }, { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'q2' }, { role: 'assistant', content: 'a2' }
  ]
  assert.deepEqual(formatRecord(turns, 'chat', 'Be kind.'), {
    messages: [{ role: 'system', content: 'Be kind.' }, ...turns]
  })
  assert.deepEqual(formatRecord(turns, 'chat', ''), { messages: turns })
  assert.deepEqual(formatRecord(turns, 'sharegpt', 'Be kind.'), {
    conversations: [
      { from: 'system', value: 'Be kind.' },
      { from: 'human', value: 'q1' }, { from: 'gpt', value: 'a1' },
      { from: 'human', value: 'q2' }, { from: 'gpt', value: 'a2' }
    ]
  })
  assert.deepEqual(formatRecord(turns, 'alpaca', 'ignored'), { instruction: 'q2', input: 'User: q1\n\nAssistant: a1', output: 'a2' })
  assert.deepEqual(formatRecord(turns.slice(0, 2), 'alpaca', ''), { instruction: 'q1', input: '', output: 'a1' })
  assert.deepEqual(Object.keys(AXOLOTL_TYPES).sort(), ['alpaca', 'chat', 'sharegpt'])
})

test('token estimates are about four characters per token plus a few per turn', async () => {
  assert.equal(estimateTokens([{ role: 'user', content: 'x'.repeat(40) }]), 14)
  const result = await buildDataset({ chats: CHATS.slice(0, 1), memories: [], spec: spec({ memories: { enabled: false } }), safety })
  assert.equal(result.stats.tokens, result.items[0].tokens)
  assert.ok(result.stats.tokens > 20)
})

test('an optional rewrite hook replaces memory turns, and its output is checked for secrets again', async () => {
  const rewrite = async (memory) => (memory.id === 'mem_1'
    ? [{ role: 'user', content: 'Which pots suit succulents?' }, { role: 'assistant', content: 'Terracotta ones.' }]
    : memory.id === 'mem_3'
      ? [{ role: 'user', content: 'Where are the notes?' }, { role: 'assistant', content: `Here: ${['sk', alnum(40)].join('-')}` }]
      : null)
  const result = await buildDataset({ chats: [], memories: MEMORIES, spec: spec({ chats: { enabled: false }, filters: { dedupe: false, minChars: 1, maxChars: 10000 } }), safety, rewrite })
  assert.equal(result.items.find(i => i.id === 'memory:mem_1').turns[0].content, 'Which pots suit succulents?')
  assert.equal(result.items.find(i => i.id === 'memory:mem_3').reason, 'secret')
  assert.equal(result.stats.rewrite.rewritten, 2)
  assert.equal(result.stats.rewrite.fallback, 1)
})
