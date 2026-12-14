// client/src/lib/memoryGraph.js and client/src/lib/graphLayout.js: the plain logic behind the memory
// Visualization tab (indexing, grouping, filters, colors, paths, timeline geometry) and the force layout, which must
// settle a graph of thousands of memories without NaN and keep grouped memories near their group.
const test = require('node:test')
const assert = require('node:assert/strict')

const loadGraph = () => import('../../client/src/lib/memoryGraph.js')
const loadLayout = () => import('../../client/src/lib/graphLayout.js')

const graphData = {
  nodes: [
    { id: 'a', type: 'memory', category: 'void', timestamp: '2026-01-01T00:00:00Z', tags: ['loom'], importance: 1, contentPreview: 'Weaving the loom' },
    { id: 'b', type: 'memory', category: 'glitch', timestamp: '2026-02-01T00:00:00Z', tags: [], importance: 0, contentPreview: 'A bug in the pattern' },
    { id: 'c', type: 'memory', category: 'void', timestamp: '2026-03-01T00:00:00Z', tags: ['entropy'], contentPreview: 'Heat death' },
    { id: '@ana', type: 'user', username: 'ana' }
  ],
  edges: [
    { source: 'a', target: 'b', type: 'relates_to' },
    { source: 'b', target: '@ana', type: 'mentions' },
    { source: 'c', target: 'gone', type: 'relates_to' }
  ]
}

test('indexGraph maps ids to indexes, splits memories from users and drops edges to unknown nodes', async () => {
  const { indexGraph } = await loadGraph()
  const g = indexGraph(graphData)
  assert.deepEqual(g.memoryIdx, [0, 1, 2])
  assert.deepEqual(g.userIdx, [3])
  assert.deepEqual([...g.edgePairs], [0, 1, 1, 3])
  assert.deepEqual([...g.edgeTypes], [0, 1])
  assert.deepEqual(g.neighbors[1], [0, 3])
  assert.equal(g.indexById.get('@ana'), 3)
})

test('layoutGroups groups by category or topic and leaves users out', async () => {
  const { layoutGroups } = await loadGraph()
  const byCategory = layoutGroups(graphData.nodes, 'category')
  assert.deepEqual(byCategory.labels, ['glitch', 'void'])
  assert.deepEqual([...byCategory.groups], [1, 0, 1, -1])
  const clusters = { clusters: [{ label: 'loom' }, { label: 'bugs' }], assignments: { a: 0, b: 1 } }
  const byTopic = layoutGroups(graphData.nodes, 'topic', clusters)
  assert.deepEqual([...byTopic.groups], [0, 1, -1, -1])
  assert.equal(layoutGroups(graphData.nodes, 'topic', null), null, 'no clusters yet: free layout')
  assert.equal(layoutGroups(graphData.nodes, 'none'), null)
})

test('visibilityMask applies categories, search, the time cutoff and shows users only beside a shown memory', async () => {
  const { indexGraph, visibilityMask } = await loadGraph()
  const g = indexGraph(graphData)
  assert.deepEqual([...visibilityMask(g, {})], [1, 1, 1, 1])
  assert.deepEqual([...visibilityMask(g, { categories: { glitch: false } })], [1, 0, 1, 0], 'ana only mentioned by b')
  assert.deepEqual([...visibilityMask(g, { showUsers: false })], [1, 1, 1, 0])
  assert.deepEqual([...visibilityMask(g, { search: 'LOOM' })], [1, 0, 0, 0])
  assert.deepEqual([...visibilityMask(g, { search: 'ana' })], [0, 0, 0, 1], 'a username matches')
  assert.deepEqual([...visibilityMask(g, { until: Date.parse('2026-02-15T00:00:00Z') })], [1, 1, 0, 1])
})

test('node colors come from theme keys: category, topic palette, or an age blend', async () => {
  const { nodeColorSpec, timeRange, topicColorKey, nodeScale } = await loadGraph()
  const categoryKeyOf = c => `category-${c}`
  const range = timeRange(graphData.nodes)
  assert.deepEqual(range, { min: Date.parse('2026-01-01T00:00:00Z'), max: Date.parse('2026-03-01T00:00:00Z') })
  const [a, b, , user] = graphData.nodes
  assert.deepEqual(nodeColorSpec(a, 'category', { categoryKeyOf }), { key: 'category-void' })
  assert.deepEqual(nodeColorSpec(user, 'category', { categoryKeyOf }), { key: 'textPrimary' })
  assert.deepEqual(nodeColorSpec(a, 'topic', { categoryKeyOf, assignments: { a: 13 } }), { key: topicColorKey(13) })
  assert.equal(topicColorKey(13), topicColorKey(1), 'the palette cycles')
  assert.deepEqual(nodeColorSpec(b, 'topic', { categoryKeyOf, assignments: {} }), { key: 'categoryOther' })
  const age = nodeColorSpec(a, 'age', { categoryKeyOf, range })
  assert.deepEqual(age, { from: 'textTertiary', to: 'primary', t: 0 })
  assert.ok(nodeScale(a) > nodeScale(b))
})

test('pathInGraph keeps the path nodes and steps the loaded graph holds, counting the rest', async () => {
  const { indexGraph, pathInGraph } = await loadGraph()
  const g = indexGraph(graphData)
  const path = { found: true, nodes: [{ id: 'a' }, { id: 'b' }, { id: 'old' }, { id: 'c' }] }
  const shown = pathInGraph(path, g.indexById)
  assert.deepEqual([...shown.nodes].sort(), [0, 1, 2])
  assert.deepEqual(shown.segments, [[0, 1]])
  assert.equal(shown.missing, 1)
  assert.deepEqual(pathInGraph({ found: false }, g.indexById).segments, [])
})

test('matchMemories ranks exact ids, then text starting with the query, then containing it, then tags', async () => {
  const { matchMemories } = await loadGraph()
  assert.deepEqual(matchMemories(graphData.nodes, 'heat').map(n => n.id), ['c'])
  assert.deepEqual(matchMemories(graphData.nodes, 'the').map(n => n.id), ['b', 'a'], 'contains, newest first')
  assert.deepEqual(matchMemories(graphData.nodes, 'entropy').map(n => n.id), ['c'])
  assert.deepEqual(matchMemories(graphData.nodes, ' '), [])
})

test('timeline geometry stacks categories, scales to the largest bucket and finds the bucket under a point', async () => {
  const { timelineColumns, timelineCategories, runningTotals, bucketAtX, eventsInBucket } = await loadGraph()
  const buckets = [
    { start: '2026-03-02', end: '2026-03-03', total: 4, categories: { void: 3, glitch: 1 } },
    { start: '2026-03-03', end: '2026-03-04', total: 0, categories: {} },
    { start: '2026-03-04', end: '2026-03-05', total: 2, categories: { glitch: 2 } }
  ]
  const order = timelineCategories(buckets)
  assert.deepEqual(order, ['glitch', 'void'], 'three each: ties go by name')
  const { columns, columnWidth, max } = timelineColumns(buckets, { width: 300, height: 100, order })
  assert.equal(max, 4)
  assert.equal(columnWidth, 100)
  assert.equal(columns[0].segments.reduce((s, seg) => s + seg.height, 0), 100)
  assert.deepEqual(columns[1].segments, [])
  assert.equal(columns[2].x, 200)
  assert.deepEqual(runningTotals(buckets, 10), [14, 14, 16])
  assert.equal(bucketAtX(0, 300, 3), 0)
  assert.equal(bucketAtX(299, 300, 3), 2)
  assert.equal(bucketAtX(500, 300, 3), 2)
  assert.equal(bucketAtX(10, 300, 0), -1)
  const events = [{ at: '2026-03-02T10:00:00Z' }, { at: '2026-03-04T00:00:00Z' }]
  assert.equal(eventsInBucket(events, buckets[0]).length, 1)
})

test('the layout settles thousands of nodes without NaN and keeps grouped nodes near their own anchor', async () => {
  const { createLayoutState, layoutStep, ALPHA_MIN, boundingRadius } = await loadLayout()
  const count = 3000
  const groupCount = 6
  const edges = new Uint32Array(count * 2)
  for (let i = 0; i < count; i++) {
    edges[i * 2] = i
    edges[i * 2 + 1] = (i + groupCount) % count // within the same group
  }
  const groups = Int32Array.from({ length: count }, (_, i) => i % groupCount)
  const state = createLayoutState({ count, edges, groups, groupCount })
  const started = Date.now()
  let steps = 0
  while (state.alpha > ALPHA_MIN && steps < 1000) {
    layoutStep(state)
    steps++
  }
  assert.ok(steps <= 320, `settles in about 300 steps (${steps})`)
  assert.ok(Date.now() - started < 30000)
  assert.ok(state.pos.every(Number.isFinite))
  assert.ok(boundingRadius(state.pos, count) > 0)

  // Nearer its own anchor than any other, for nearly every node
  let home = 0
  for (let i = 0; i < count; i++) {
    let best = -1
    let bestDistance = Infinity
    for (let g = 0; g < groupCount; g++) {
      const d = Math.hypot(...[0, 1, 2].map(axis => state.pos[i * 3 + axis] - state.anchors[g * 3 + axis]))
      if (d < bestDistance) {
        bestDistance = d
        best = g
      }
    }
    if (best === groups[i]) home++
  }
  assert.ok(home / count > 0.95, `${home} of ${count} nodes beside their group`)
})

test('the layout starts the same for the same graph and spreads nodes that start on one spot', async () => {
  const { createLayoutState, layoutStep } = await loadLayout()
  const a = createLayoutState({ count: 50, edges: new Uint32Array() })
  const b = createLayoutState({ count: 50, edges: new Uint32Array() })
  assert.deepEqual([...a.pos], [...b.pos])
  const stacked = createLayoutState({ count: 2, edges: new Uint32Array() })
  stacked.pos.fill(0)
  for (let i = 0; i < 20; i++) layoutStep(stacked)
  assert.ok(Math.hypot(stacked.pos[0] - stacked.pos[3], stacked.pos[1] - stacked.pos[4], stacked.pos[2] - stacked.pos[5]) > 0.5)
})

// ADR 0021 links: entities, supersession, contradictions, typed relations, and links the owner revoked
const reasoned = {
  nodes: [
    { id: 'new', type: 'memory', category: 'void', timestamp: '2026-03-01T00:00:00Z', contentPreview: 'Ada drinks coffee' },
    { id: 'old', type: 'memory', category: 'void', timestamp: '2025-03-01T00:00:00Z', contentPreview: 'Ada drinks tea', superseded: true },
    { id: 'far', type: 'memory', category: 'glitch', timestamp: '2025-01-01T00:00:00Z', contentPreview: 'Bob builds looms' },
    { id: 'ent_ada', type: 'entity', name: 'Ada Lovelace', entityKind: 'person' },
    { id: 'ent_bob', type: 'entity', name: 'Bob', entityKind: 'person' }
  ],
  edges: [
    { source: 'new', target: 'old', type: 'supersedes' },
    { source: 'new', target: 'far', type: 'contradicts' },
    { source: 'old', target: 'far', type: 'relates_to', kind: 'supports', revoked: true },
    { source: 'new', target: 'ent_ada', type: 'mentions' },
    { source: 'old', target: 'ent_ada', type: 'mentions' },
    { source: 'far', target: 'ent_bob', type: 'mentions' },
    { source: 'far', target: 'ent_ada', type: 'mentions', revoked: true }
  ]
}

test('indexGraph codes link kinds, lists entities and keeps revoked links out of neighbours and the layout', async () => {
  const { indexGraph, EDGE } = await loadGraph()
  const g = indexGraph(reasoned)
  assert.deepEqual(g.memoryIdx, [0, 1, 2])
  assert.deepEqual(g.entityIdx, [3, 4])
  assert.deepEqual([...g.edgeTypes], [EDGE.supersedes, EDGE.contradicts, EDGE.typed, EDGE.entity, EDGE.entity, EDGE.entity, EDGE.entity])
  assert.deepEqual([...g.edgeRevoked], [0, 0, 1, 0, 0, 0, 1])
  assert.equal(g.layoutPairs.length, 10, 'five live links pull the layout')
  assert.deepEqual(g.neighbors[3], [0, 1], 'a revoked mention does not count')
  assert.deepEqual(g.neighbors[1], [0, 3], 'the revoked relation does not count')
})

test('revoked links hide by default; the owner can show them', async () => {
  const { indexGraph, edgeMask } = await loadGraph()
  const g = indexGraph(reasoned)
  assert.deepEqual([...edgeMask(g)], [1, 1, 0, 1, 1, 1, 0])
  assert.deepEqual([...edgeMask(g, { showRevoked: true })], [1, 1, 1, 1, 1, 1, 1])
})

test('an entity shows beside a shown memory, matches the search by name, and can narrow the graph to its neighbourhood', async () => {
  const { indexGraph, visibilityMask } = await loadGraph()
  const g = indexGraph(reasoned)
  assert.deepEqual([...visibilityMask(g, {})], [1, 1, 1, 1, 1])
  assert.deepEqual([...visibilityMask(g, { showEntities: false })], [1, 1, 1, 0, 0])
  assert.deepEqual([...visibilityMask(g, { categories: { glitch: false } })], [1, 1, 0, 1, 0], 'Bob is named only by a hidden memory')
  assert.deepEqual([...visibilityMask(g, { search: 'lovelace' })], [0, 0, 0, 1, 0], 'an entity name matches')
  assert.deepEqual([...visibilityMask(g, { entityFocus: 3 })], [1, 1, 0, 1, 0], 'only the memories that name Ada, not the revoked mention')
  assert.deepEqual([...visibilityMask(g, { entityFocus: 3, showEntities: false })], [1, 1, 0, 1, 0], 'the focused entity stays')
  assert.deepEqual([...visibilityMask(g, { entityFocus: 3, until: Date.parse('2026-01-01T00:00:00Z') })], [0, 1, 0, 1, 0])
})

test('link colors and fades: kinds apart, supersession fades toward the older memory, superseded memories dimmed', async () => {
  const { EDGE, edgeColorKey, edgeFade, nodeFade, nodeColorSpec, nodeScale } = await loadGraph()
  const keys = Object.values(EDGE).map(edgeColorKey)
  assert.equal(new Set(keys).size, keys.length, 'every kind has its own theme color')
  assert.equal(edgeColorKey(EDGE.contradicts), 'error')
  const supersedes = edgeFade(EDGE.supersedes, false)
  assert.ok(supersedes.end > supersedes.start, 'brighter at the newer end')
  assert.deepEqual(edgeFade(EDGE.relates, false), { start: 0, end: 0 })
  assert.ok(edgeFade(EDGE.relates, true).start > 0, 'a revoked link is faded when shown')
  assert.ok(nodeFade({ type: 'memory', superseded: true }) > 0)
  assert.equal(nodeFade({ type: 'memory' }), 0)
  assert.deepEqual(nodeColorSpec({ type: 'entity' }, 'age', {}), { key: 'secondary' })
  assert.equal(nodeScale({ type: 'entity' }), 1.3)
})
