// Spherical k-means (server/lib/kmeans.js): repeatable for a seed, finds well-separated groups, copes with more
// clusters than vectors and with zero vectors, and keeps the event loop free between passes.
const test = require('node:test')
const assert = require('node:assert/strict')
const { kmeans, seededRandom } = require('../../server/lib/kmeans')

// `groups` directions in `dim` dimensions, `each` noisy vectors around each
const blobs = (groups, each, dim, seed = 3) => {
  const random = seededRandom(seed)
  const vectors = []
  const labels = []
  for (let g = 0; g < groups; g++) {
    for (let i = 0; i < each; i++) {
      const v = Array.from({ length: dim }, () => (random() - 0.5) * 0.2)
      v[g] += 1
      vectors.push(v)
      labels.push(g)
    }
  }
  return { vectors, labels }
}

test('kmeans separates well-separated groups and is repeatable for a seed', async () => {
  const { vectors, labels } = blobs(4, 30, 16)
  const a = await kmeans(vectors, 4, { seed: 7 })
  const b = await kmeans(vectors, 4, { seed: 7 })
  assert.deepEqual([...a.assignments], [...b.assignments])
  // Every true group maps onto exactly one cluster
  for (let g = 0; g < 4; g++) {
    const found = new Set(labels.map((l, i) => (l === g ? a.assignments[i] : null)).filter((c) => c !== null))
    assert.equal(found.size, 1, `group ${g} split over ${[...found]}`)
  }
  assert.equal(new Set(a.assignments).size, 4)
  for (const s of a.similarity) assert.ok(s > 0.8 && s <= 1.0001)
})

test('kmeans asks for no more clusters than vectors and handles zero vectors', async () => {
  const result = await kmeans([[1, 0], [0, 1], [0, 0]], 10)
  assert.equal(result.centroids.length, 3 * 2)
  assert.equal(result.assignments.length, 3)
  for (const c of result.assignments) assert.ok(c >= 0 && c < 3)
})

test('kmeans refuses empty input and vectors of mixed length', async () => {
  await assert.rejects(kmeans([], 2), /at least one vector/)
  await assert.rejects(kmeans([[1, 0], [1, 0, 0]], 2), /one length/)
})

test('kmeans yields to the event loop between passes', async () => {
  const { vectors } = blobs(6, 50, 32)
  let ran = false
  setImmediate(() => { ran = true })
  const pending = kmeans(vectors, 6, { seed: 1 })
  assert.equal(ran, false, 'the first pass runs before anything else')
  const result = await pending
  assert.ok(result.iterations >= 1)
  assert.equal(ran, true, 'other work ran before it finished')
})
