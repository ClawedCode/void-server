// A few numbers and one paragraph describing a soundtrack analysis (soundtrack-analysis.js), for a
// model that sees a video's frames but cannot hear it: duration, average and peak level, how much is
// silent, the strongest frequency bands, the loudest moments and the level over eight segments.
const SILENT_DB = -50
const TIMELINE_SEGMENTS = 8
const LOUDEST = 3
// Loudest moments closer together than this count as one
const LOUDEST_GAP_SEC = 0.5

const round1 = (x) => Math.round(x * 10) / 10

// A level byte (0..255 on [floor, 0] dB) back to dB; 0 is the floor
const levelDb = (byte, floorDb) => floorDb + (byte / 255) * -floorDb

const meanPowerDb = (bytes, floorDb) => {
  if (!bytes.length) return floorDb
  let power = 0
  for (const b of bytes) power += b ? 10 ** (levelDb(b, floorDb) / 10) : 0
  power /= bytes.length
  return power > 0 ? Math.max(floorDb, 10 * Math.log10(power)) : floorDb
}

const loudestMoments = (level, frameRate) => {
  const order = [...level.keys()].filter(i => level[i] > 0).sort((a, b) => level[b] - level[a] || a - b)
  const picked = []
  for (const i of order) {
    const t = i / frameRate
    if (picked.every(p => Math.abs(p - t) >= LOUDEST_GAP_SEC)) picked.push(t)
    if (picked.length === LOUDEST) break
  }
  return picked.sort((a, b) => a - b).map(t => Math.round(t * 100) / 100)
}

const summaryText = ({ durationSec, meanLevelDb, peakDb, silentFraction, dominantBands, loudestAt, timeline }) => {
  if (peakDb === null) return `Soundtrack: ${durationSec.toFixed(1)} s, silent throughout.`
  const parts = [
    `Soundtrack: ${durationSec.toFixed(1)} s, average level ${meanLevelDb} dB, peak ${peakDb} dB (0 dB is full scale)`,
    silentFraction > 0 ? `silent (below ${SILENT_DB} dB) ${Math.round(silentFraction * 100)}% of the time` : 'never silent',
    dominantBands.length ? `strongest bands: ${dominantBands.join(', ')}` : null,
    loudestAt.length ? `loudest at ${loudestAt.map(t => `${t.toFixed(2)} s`).join(', ')}` : null
  ].filter(Boolean)
  const levels = timeline.map(s => `${s.t.toFixed(1)} s ${s.db} dB`).join(', ')
  return `${parts.join('; ')}. Level over time: ${levels}.`
}

// analysis: analyzeSamples' result (planes as Uint8Arrays). -> { present, durationSec, meanLevelDb, peakDb,
// silentFraction, dominantBands, loudestAt, timeline: [{ t, db }], summary }
const summarizeSoundtrack = (analysis) => {
  const { planes, frameCount, frameRate, levelFloorDb: floorDb, bands, durationSec } = analysis
  const level = planes.level
  const silentByte = Math.ceil(((SILENT_DB - floorDb) / -floorDb) * 255)
  const silentFrames = level.reduce((n, b) => n + (b < silentByte ? 1 : 0), 0)
  const peakByte = planes.peak.reduce((m, b) => Math.max(m, b), 0)

  const bandMeans = bands.map(({ id, label }) => ({ label, mean: planes[id].reduce((s, b) => s + b, 0) / Math.max(1, frameCount) }))
  const strongest = Math.max(0, ...bandMeans.map(b => b.mean))
  // Bands within 12 dB of the strongest, strongest first, at most three
  const dominantBands = bandMeans
    .filter(b => b.mean > 0 && strongest - b.mean <= (12 / -floorDb) * 255)
    .sort((a, b) => b.mean - a.mean)
    .slice(0, 3)
    .map(b => b.label)

  const segments = Math.min(TIMELINE_SEGMENTS, Math.max(1, frameCount))
  const timeline = Array.from({ length: segments }, (_, s) => {
    const from = Math.floor((s * frameCount) / segments)
    const to = Math.max(from + 1, Math.floor(((s + 1) * frameCount) / segments))
    return { t: round1(from / frameRate), db: round1(meanPowerDb(level.subarray(from, to), floorDb)) }
  })

  const facts = {
    present: true,
    durationSec: Math.round(durationSec * 100) / 100,
    meanLevelDb: round1(meanPowerDb(level, floorDb)),
    peakDb: peakByte ? round1(20 * Math.log10(peakByte / 255)) : null,
    silentFraction: frameCount ? Math.round((silentFrames / frameCount) * 100) / 100 : 1,
    dominantBands: peakByte ? dominantBands : [],
    loudestAt: loudestMoments(level, frameRate),
    timeline
  }
  return { ...facts, summary: summaryText(facts) }
}

module.exports = { summarizeSoundtrack }
