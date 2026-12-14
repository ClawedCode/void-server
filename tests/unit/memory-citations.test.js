// Memory citations: labels in prompt order, citation brackets found in a reply, and the stored citation shape.
const test = require('node:test')
const assert = require('node:assert/strict')

const { assignRefs, findCitations, buildCitations, PREVIEW_CHARS } = require('../../server/services/memory-citations')

test('assignRefs labels own memories first, then memories from someone else, in rank order', () => {
  const refs = assignRefs([
    { id: 'peer', source: 'federation' },
    { id: 'own1', source: 'manual' },
    { id: 'own2' },
    { id: 'rec', source: 'record' }
  ])
  assert.deepEqual(refs.map(m => [m.ref, m.id]), [['M1', 'own1'], ['M2', 'own2'], ['M3', 'peer'], ['M4', 'rec']])
})

test('findCitations finds single and grouped labels with the span of their bracket', () => {
  const text = 'Cats purr [M1]. Both hold [M2, M3] and [ M3 ;M4 ]. Not a label: [M], [m1], [Memory].'
  const found = findCitations(text)
  const span = (s) => [text.indexOf(s), text.indexOf(s) + s.length]
  assert.deepEqual(found.get('M1'), [span('[M1]')])
  assert.deepEqual(found.get('M2'), [span('[M2, M3]')])
  assert.deepEqual(found.get('M3'), [span('[M2, M3]'), span('[ M3 ;M4 ]')])
  assert.deepEqual(found.get('M4'), [span('[ M3 ;M4 ]')])
  assert.deepEqual([...found.keys()].sort(), ['M1', 'M2', 'M3', 'M4'])
  assert.equal(findCitations(null).size, 0)
})

test('buildCitations lists every labelled memory, cited or not, and ignores labels the turn did not hand out', () => {
  const memories = assignRefs([
    { id: 'mem_a', content: 'the void hums', category: 'void', source: 'manual', scope: 'shared', relevanceScore: 0.91, matchSource: 'hybrid' },
    { id: 'mem_b', content: { text: 'x'.repeat(PREVIEW_CHARS + 10) }, category: 'social', source: 'federation', relevanceScore: 0.5, matchSource: 'recent' }
  ])
  const reply = 'It hums [M1]. Unknown [M7].'
  const citations = buildCitations(memories, reply)
  assert.deepEqual(citations[0], {
    ref: 'M1',
    memoryId: 'mem_a',
    cited: true,
    spans: [[8, 12]],
    preview: 'the void hums',
    category: 'void',
    source: 'manual',
    scope: 'shared',
    untrusted: false,
    relevanceScore: 0.91,
    matchSource: 'hybrid'
  })
  assert.equal(reply.slice(8, 12), '[M1]')
  assert.equal(citations[1].cited, false)
  assert.deepEqual(citations[1].spans, [])
  assert.equal(citations[1].untrusted, true)
  assert.equal(citations[1].preview.length, PREVIEW_CHARS + 1, 'preview clipped with an ellipsis')
  assert.equal(citations.length, 2)
  assert.deepEqual(buildCitations([{ id: 'unlabelled' }], '[M1]'), [], 'memories without a label are not citations')
})
