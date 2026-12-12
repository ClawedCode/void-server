// Takes: one spoken or sung render each, kept as data/void-plugin-vocals/takes/<id>.json (the request, its
// status and result; 0600) plus <id>.wav once done. Rendering is a job: one take at a time, at most
// MAX_WAITING waiting behind it (429 beyond). A job speaks the text with the chosen engine, then either
// normalises the speech (carrier "none") or vocodes it onto a synth or library carrier, and writes a mono
// 16-bit WAV at the speech's sample rate. Status changes go to the owner's sockets as { id, status } only.
// A take left queued or rendering by a restart is marked failed when the plugin loads.
const crypto = require('crypto')
const fsp = require('fs').promises
const { cleanText } = require('./engines')
const { parseCarrier, synthCarrier, fitCarrier } = require('./carrier')
const { parseVocoderOptions, vocode, normalize } = require('./vocoder')
const { bad, notFound, conflict, tooLarge, unsupported, tooMany, unprocessable } = require('./errors')

const LIMITS = Object.freeze({ waiting: 3, takes: 50, seconds: 90, carrierBytes: 50 * 1024 * 1024, voice: 200 })
const TAKE_ID = /^take-\d{8}-[0-9a-f]{6}$/
const KEYS = ['text', 'engine', 'voice', 'carrier', 'vocoder']
const ACTIVE = ['queued', 'rendering']
const FILE_MODE = 0o600

const newId = () => `take-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex')}`

const checkId = (id) => {
  if (typeof id !== 'string' || !TAKE_ID.test(id)) throw bad('Invalid take id')
  return id
}

// The request body of POST /takes -> { text, engine, voice, carrier, vocoder }
const parseTakeInput = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('The request body must be a JSON object')
  const unknown = Object.keys(body).filter(key => !KEYS.includes(key))
  if (unknown.length) throw bad(`Unknown field: ${unknown.join(', ')}`)
  const text = cleanText(body.text)
  if (typeof body.engine !== 'string') throw bad('engine is required')
  if (typeof body.voice !== 'string' || !body.voice || body.voice.length > LIMITS.voice) throw bad('voice is required')
  return { text, engine: body.engine, voice: body.voice, carrier: parseCarrier(body.carrier), vocoder: parseVocoderOptions(body.vocoder) }
}

function createTakes ({ dir, lib, engines, audio, emit, log, scrub = (text) => text }) {
  const jsonPath = (id) => lib.resolveInside(dir, `${id}.json`)
  const wavPath = (id) => lib.resolveInside(dir, `${id}.wav`)
  const read = (id) => lib.readJson(jsonPath(id), null)
  const patch = (id, changes) => lib.updateJson(jsonPath(id), null, (take) => ({ ...take, ...changes }), { mode: FILE_MODE })

  const ids = async () => (await fsp.readdir(dir).catch(() => []))
    .filter(name => name.endsWith('.json'))
    .map(name => name.slice(0, -5))
    .filter(id => TAKE_ID.test(id))

  const setStatus = async (id, changes) => {
    const take = await patch(id, changes)
    emit({ id, status: take.status })
    return take
  }

  // The library track's WAV for a library carrier (checked when the take is created and again when it renders)
  const carrierFile = async (trackId) => {
    const file = await audio.file(trackId)
    if (!file) throw notFound('The carrier track has no audio file in the library')
    if (file.format !== 'wav') throw unsupported(`The carrier track is ${file.format}; only WAV tracks can be carriers (render the track to WAV first)`)
    if (file.size > LIMITS.carrierBytes) throw tooLarge('The carrier track is larger than 50 MiB')
    return file
  }

  const carrierFor = async (take, sampleRate, length) => {
    if (take.carrier.type === 'synth') return synthCarrier(take.carrier, sampleRate, length)
    const file = await carrierFile(take.carrier.trackId)
    const track = audio.wav.parse(await fsp.readFile(file.path))
    return fitCarrier(track.samples, track.sampleRate, sampleRate, length)
  }

  // Speech, then the carrier and vocoder -> { durationSec, sampleRate, size }; the WAV is written as <id>.wav
  const produce = async (take) => {
    const speech = audio.wav.parse(await engines.synthesize(take))
    const { samples, sampleRate } = speech
    const seconds = samples.length / sampleRate
    if (seconds > LIMITS.seconds) throw unprocessable(`The speech is ${seconds.toFixed(1)} s long; takes are at most ${LIMITS.seconds} s, so shorten the text`)
    const out = take.carrier.type === 'none'
      ? normalize(samples, take.vocoder.peakDb)
      : await vocode({ modulator: samples, carrier: await carrierFor(take, sampleRate, samples.length), sampleRate, ...take.vocoder })
    const wav = audio.wav.encode({ sampleRate, samples: out })
    await lib.writeFileAtomic(wavPath(take.id), wav, { mode: FILE_MODE })
    return { durationSec: Math.round(seconds * 100) / 100, sampleRate, size: wav.length }
  }

  // ---- the job queue: one render at a time ----

  let chain = Promise.resolve()
  let waiting = 0
  let current = null

  const renderTake = async (id) => {
    current = id
    const take = await read(id)
    if (!take || take.status !== 'queued') {
      current = null
      return
    }
    await setStatus(id, { status: 'rendering', startedAt: new Date().toISOString() })
    const started = Date.now()
    await produce(take).then(
      async (result) => {
        await setStatus(id, { status: 'done', ...result, renderMs: Date.now() - started, finishedAt: new Date().toISOString() })
        log.info(`✅ Take ${id} rendered: ${result.durationSec} s, ${take.carrier.type} carrier`)
      },
      async (err) => {
        const error = scrub(String(err.message))
        await setStatus(id, { status: 'failed', error, finishedAt: new Date().toISOString() })
        log.warn(`❌ Take ${id} failed: ${error}`)
      }
    ).finally(() => { current = null })
  }

  const enqueue = (id) => {
    waiting += 1
    chain = chain
      .then(() => {
        waiting -= 1
        return renderTake(id)
      })
      .catch(err => log.error(`❌ Take ${id} could not be recorded: ${err.message}`))
  }

  // ---- API ----

  // Takes a restart left queued or rendering are failed, so none waits for a job that is gone
  const init = async () => {
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
    for (const id of await ids()) {
      const take = await read(id)
      if (ACTIVE.includes(take?.status)) await patch(id, { status: 'failed', error: 'Interrupted by a server restart; render it again' })
    }
  }

  const list = async () => {
    const takes = await Promise.all((await ids()).map(read))
    return takes.filter(Boolean).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  }

  const get = async (id) => {
    const take = await read(checkId(id))
    if (!take) throw notFound('Take not found')
    return take
  }

  const create = async (body) => {
    const spec = parseTakeInput(body)
    const voices = await engines.voices(spec.engine)
    if (!voices.some(v => v.id === spec.voice)) throw bad('Unknown voice for this engine; pick one from its voice list')
    if (spec.carrier.type === 'library') await carrierFile(spec.carrier.trackId)
    if (waiting >= LIMITS.waiting) throw tooMany(`${LIMITS.waiting} takes are already waiting; try again when one finishes`)
    if ((await ids()).length >= LIMITS.takes) throw conflict(`At most ${LIMITS.takes} takes are kept; delete some first`)

    const take = { id: newId(), status: 'queued', ...spec, createdAt: new Date().toISOString() }
    await lib.writeJsonAtomic(jsonPath(take.id), take, { mode: FILE_MODE })
    emit({ id: take.id, status: take.status })
    enqueue(take.id)
    return take
  }

  // -> the path of a finished take's WAV
  const audioPath = async (id) => {
    const take = await get(id)
    if (take.status !== 'done') throw conflict('The take has no audio yet')
    return wavPath(take.id)
  }

  // Into the audio library (via the audio capability), once
  const save = (id) => lib.withLock(`void-plugin-vocals:save:${checkId(id)}`, async () => {
    const take = await get(id)
    if (take.status !== 'done') throw conflict('Only a finished take can be saved')
    if (take.libraryTrackId) throw conflict(`This take is already in the library as ${take.libraryTrackId}`)
    const track = await audio.add(await fsp.readFile(wavPath(id)))
    const updated = await patch(id, { libraryTrackId: track.id, savedAt: new Date().toISOString() })
    return { take: updated, track }
  })

  const remove = async (id) => {
    const take = await get(id)
    if (current === take.id) throw conflict('The take is rendering; delete it when it has finished')
    await fsp.rm(wavPath(take.id), { force: true })
    await fsp.rm(jsonPath(take.id), { force: true })
    emit({ id: take.id, status: 'deleted' })
    return take
  }

  return { init, list, get, create, audioPath, save, remove }
}

module.exports = { createTakes }
