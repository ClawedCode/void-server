// Spherical k-means over embedding vectors: each vector is scaled to unit length, so squared distance and cosine
// similarity order the same way. Seeded k-means++ start, so the same vectors give the same clusters. Async: seeding
// and every assignment pass yield to the event loop after about SLICE multiplications, so other requests wait a few
// milliseconds at a time, however many vectors there are (measured: about 15 ms at most for 5,000 768-dimension vectors).
const yieldToLoop = () => new Promise((resolve) => setImmediate(resolve))
const SLICE = 2e6

// mulberry32: a small seeded PRNG, enough to pick starting centroids repeatably
const seededRandom = (seed) => {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// The vectors as one Float32Array of unit-length rows; a zero vector stays zero
const normalizeRows = (vectors, dim) => {
  const data = new Float32Array(vectors.length * dim)
  vectors.forEach((vector, row) => {
    let norm = 0
    for (let j = 0; j < dim; j++) norm += vector[j] * vector[j]
    const scale = norm > 0 ? 1 / Math.sqrt(norm) : 0
    for (let j = 0; j < dim; j++) data[row * dim + j] = vector[j] * scale
  })
  return data
}

// Four running sums: about three times faster than one in V8 for these lengths
const dot = (a, aOffset, b, bOffset, dim) => {
  let s0 = 0
  let s1 = 0
  let s2 = 0
  let s3 = 0
  const end = dim - (dim % 4)
  let j = 0
  for (; j < end; j += 4) {
    s0 += a[aOffset + j] * b[bOffset + j]
    s1 += a[aOffset + j + 1] * b[bOffset + j + 1]
    s2 += a[aOffset + j + 2] * b[bOffset + j + 2]
    s3 += a[aOffset + j + 3] * b[bOffset + j + 3]
  }
  for (; j < dim; j++) s0 += a[aOffset + j] * b[bOffset + j]
  return s0 + s1 + s2 + s3
}

// Greedy k-means++: the first centroid at random; for each next one a few candidates are drawn with probability by
// squared distance to the nearest centroid so far, and the one that lowers the total distance most is kept. Fewer
// bad starts than plain k-means++ (two seeds in one group, none in another).
const seedCentroids = async (data, n, dim, k, random) => {
  const centroids = new Float32Array(k * dim)
  const nearest = new Float64Array(n).fill(Infinity)
  const trial = new Float64Array(n)
  const candidates = 2 + Math.floor(Math.log(k))
  const distance = (i, source, offset) => Math.max(0, 2 - 2 * dot(data, i * dim, source, offset, dim))
  const draw = (total) => {
    let target = random() * total
    for (let i = 0; i < n; i++) {
      target -= nearest[i]
      if (target <= 0) return i
    }
    return n - 1
  }
  const rowsPerSlice = Math.max(1, Math.floor(SLICE / dim))
  let pick = Math.floor(random() * n)
  for (let c = 0; c < k; c++) {
    centroids.set(data.subarray(pick * dim, pick * dim + dim), c * dim)
    let total = 0
    for (let i = 0; i < n; i++) {
      if (i > 0 && i % rowsPerSlice === 0) await yieldToLoop()
      const d = distance(i, centroids, c * dim)
      if (d < nearest[i]) nearest[i] = d
      total += nearest[i]
    }
    if (c === k - 1) break
    await yieldToLoop()
    if (total === 0) {
      pick = Math.floor(random() * n)
      continue
    }
    let bestTotal = Infinity
    for (let t = 0; t < candidates; t++) {
      const candidate = draw(total)
      let sum = 0
      for (let i = 0; i < n; i++) {
        if (i > 0 && i % rowsPerSlice === 0) await yieldToLoop()
        trial[i] = Math.min(nearest[i], distance(i, data, candidate * dim))
        sum += trial[i]
      }
      if (sum < bestTotal) {
        bestTotal = sum
        pick = candidate
      }
    }
  }
  return centroids
}

/**
 * Cluster `vectors` (arrays of numbers, all `dim` long) into `k` groups.
 * Returns { assignments: Int32Array (cluster of each vector), similarity: Float32Array (cosine of each vector to its
 * centroid), centroids: Float32Array (k unit rows), iterations }. A cluster that loses every member restarts at
 * the worst-fitting vector of a larger cluster.
 */
async function kmeans(vectors, k, { seed = 1, maxIterations = 30 } = {}) {
  const n = vectors.length
  if (n === 0) throw new Error('kmeans needs at least one vector')
  const dim = vectors[0].length
  if (!dim || vectors.some((v) => v.length !== dim)) throw new Error('kmeans needs vectors of one length')
  const clusters = Math.max(1, Math.min(k, n))
  const data = normalizeRows(vectors, dim)
  const centroids = await seedCentroids(data, n, dim, clusters, seededRandom(seed))
  const rowsPerSlice = Math.max(1, Math.floor(SLICE / (dim * clusters)))
  const sumRowsPerSlice = Math.max(1, Math.floor(SLICE / dim))
  const assignments = new Int32Array(n).fill(-1)
  const similarity = new Float32Array(n)
  const sums = new Float64Array(clusters * dim)
  const counts = new Int32Array(clusters)

  let iterations = 0
  for (; iterations < maxIterations; iterations++) {
    let changed = 0
    for (let i = 0; i < n; i++) {
      if (i > 0 && i % rowsPerSlice === 0) await yieldToLoop()
      let best = 0
      let bestScore = -Infinity
      for (let c = 0; c < clusters; c++) {
        const score = dot(data, i * dim, centroids, c * dim, dim)
        if (score > bestScore) {
          bestScore = score
          best = c
        }
      }
      if (assignments[i] !== best) changed++
      assignments[i] = best
      similarity[i] = bestScore
    }
    if (changed === 0) break

    sums.fill(0)
    counts.fill(0)
    for (let i = 0; i < n; i++) {
      if (i > 0 && i % sumRowsPerSlice === 0) await yieldToLoop()
      const c = assignments[i]
      counts[c]++
      for (let j = 0; j < dim; j++) sums[c * dim + j] += data[i * dim + j]
    }
    // A cluster left with no members restarts at the vector that fits its own cluster worst
    for (let c = 0; c < clusters; c++) {
      if (counts[c] > 0) continue
      let worst = -1
      for (let i = 0; i < n; i++) if (counts[assignments[i]] > 1 && (worst < 0 || similarity[i] < similarity[worst])) worst = i
      if (worst < 0) continue
      const from = assignments[worst]
      counts[from]--
      for (let j = 0; j < dim; j++) sums[from * dim + j] -= data[worst * dim + j]
      assignments[worst] = c
      similarity[worst] = 1
      counts[c] = 1
      for (let j = 0; j < dim; j++) sums[c * dim + j] = data[worst * dim + j]
    }
    for (let c = 0; c < clusters; c++) {
      if (counts[c] === 0) continue
      let norm = 0
      for (let j = 0; j < dim; j++) norm += sums[c * dim + j] * sums[c * dim + j]
      const scale = norm > 0 ? 1 / Math.sqrt(norm) : 0
      for (let j = 0; j < dim; j++) centroids[c * dim + j] = sums[c * dim + j] * scale
    }
    await yieldToLoop()
  }
  return { assignments, similarity, centroids, iterations }
}

module.exports = { kmeans, seededRandom }
