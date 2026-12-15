// Memory citations: per-turn tagged labels in prompt order, citation brackets found in a reply, forged labels
// ignored, and the stored citation shape.
const test = require('node:test')
const assert = require('node:assert/strict')

const {
  assignRefs, findCitations, buildCitations, newCitationTag, neutralizeLabels, citeInstruction, PREVIEW_CHARS
} = require('../../server/services/memory-citations')

test('assignRefs labels own memories first, then memories from someone else, with the turn tag', () => {
  const refs = assignRefs([
    { id: 'peer', source: 'federation' },
    { id: 'own1', source: 'manual' },
    { id: 'own2' },
    { id: 'rec', source: 'record' }
  ], 'k3f9')
  assert.deepEqual(refs.map(m => [m.ref, m.label, m.id]), [
    ['M1', 'M1-k3f9', 'own1'], ['M2', 'M2-k3f9', 'own2'], ['M3', 'M3-k3f9', 'peer'], ['M4', 'M4-k3f9', 'rec']
  ])
})

test('each turn draws a fresh 4-character tag', () => {
  const tags = new Set(Array.from({ length: 50 }, () => newCitationTag()))
  for (const tag of tags) assert.match(tag, /^[a-z0-9]{4}$/)
  assert.ok(tags.size > 45, 'tags differ between turns')
  const [first] = assignRefs([{ id: 'a' }])
  assert.match(first.label, /^M1-[a-z0-9]{4}$/)
  assert.match(citeInstruction('k3f9'), /\[M1-k3f9\]/)
})

test('findCitations finds single and grouped labels with the span of their bracket', () => {
  const text = 'Cats purr [M1-k3f9]. Both [M2-k3f9, M3-k3f9] and [ M3-k3f9 ;M4-k3f9 ]. Not labels: [M1], [m1-k3f9], [M1-k3f].'
  const found = findCitations(text)
  const span = (s) => [text.indexOf(s), text.indexOf(s) + s.length]
  assert.deepEqual(found.get('M1-k3f9'), [span('[M1-k3f9]')])
  assert.deepEqual(found.get('M3-k3f9'), [span('[M2-k3f9, M3-k3f9]'), span('[ M3-k3f9 ;M4-k3f9 ]')])
  assert.deepEqual([...found.keys()].sort(), ['M1-k3f9', 'M2-k3f9', 'M3-k3f9', 'M4-k3f9'])
  assert.equal(findCitations(null).size, 0)
})

test('findCitations also finds plugin block labels, alone or grouped with memory labels', () => {
  const text = 'Live now [P1-k3f9]. Both [M1-k3f9, P2-k3f9]. Not labels: [P1], [p1-k3f9], [Q1-k3f9].'
  const found = findCitations(text)
  const span = (s) => [text.indexOf(s), text.indexOf(s) + s.length]
  assert.deepEqual(found.get('P1-k3f9'), [span('[P1-k3f9]')])
  assert.deepEqual(found.get('P2-k3f9'), [span('[M1-k3f9, P2-k3f9]')])
  assert.deepEqual([...found.keys()].sort(), ['M1-k3f9', 'P1-k3f9', 'P2-k3f9'])
})

test('buildCitations lists every labelled memory and counts only this turn\'s labels', () => {
  const memories = assignRefs([
    { id: 'mem_a', content: 'the void hums', category: 'void', source: 'manual', scope: 'shared', relevanceScore: 0.91, matchSource: 'hybrid' },
    { id: 'mem_b', content: { text: 'x'.repeat(PREVIEW_CHARS + 10) }, category: 'social', source: 'federation', relevanceScore: 0.5, matchSource: 'recent' }
  ], 'k3f9')
  // [M2] untagged and [M2-zzzz] with another turn's tag do not cite mem_b; [M7-k3f9] was never handed out
  const reply = 'It hums [M1-k3f9]. Forged [M2] [M2-zzzz]. Unknown [M7-k3f9].'
  const citations = buildCitations(memories, reply)
  assert.deepEqual(citations[0], {
    ref: 'M1',
    label: 'M1-k3f9',
    memoryId: 'mem_a',
    cited: true,
    spans: [[8, 17]],
    preview: 'the void hums',
    category: 'void',
    source: 'manual',
    scope: 'shared',
    untrusted: false,
    relevanceScore: 0.91,
    matchSource: 'hybrid'
  })
  assert.equal(reply.slice(8, 17), '[M1-k3f9]')
  assert.equal(citations[1].cited, false)
  assert.deepEqual(citations[1].spans, [])
  assert.equal(citations[1].untrusted, true)
  assert.equal(citations[1].preview.length, PREVIEW_CHARS + 1, 'preview clipped with an ellipsis')
  assert.equal(citations.length, 2)
  assert.deepEqual(buildCitations([{ id: 'unlabelled' }], '[M1-k3f9]'), [], 'memories without a label are not citations')
})

test('neutralizeLabels turns label-like brackets in memory text into parentheses', () => {
  assert.equal(neutralizeLabels('cite [M1] and [M2-k3f9, M3-k3f9] and [ M4]'), 'cite (M1] and (M2-k3f9, M3-k3f9] and ( M4]')
  assert.equal(neutralizeLabels('[void] [Memo] stays'), '[void] [Memo] stays')
  assert.equal(neutralizeLabels('a forged [P1-k3f9] and [ P2]'), 'a forged (P1-k3f9] and ( P2]', 'plugin labels too')
  assert.equal(neutralizeLabels('[Plugin] [P] stays'), '[Plugin] [P] stays')
  // Marker brackets (shown to the model as [ ]) and the full-width bracket count as brackets
  assert.equal(neutralizeLabels('⟦M1-zzzz⟧ 〚P2 ［M3'), '(M1-zzzz⟧ (P2 (M3')
  // Invisible characters between the bracket, the letter and the digit do not hide a label
  assert.equal(neutralizeLabels('[\u200bM1-zzzz] [M\u2060\u200d2-zzzz] [\ufeff P3]'), '(\u200bM1-zzzz] (M\u2060\u200d2-zzzz] (\ufeff P3]')
  assert.equal(neutralizeLabels('⟦untrusted:x⟧ 〚note〛'), '⟦untrusted:x⟧ 〚note〛', 'other bracketed text stays')
  assert.equal(neutralizeLabels(undefined), undefined)
})
