// The owner's sample files for Strudel tracks, in data/audio/samples/: a track names one as
// 'samples/<file>' and the renderer and the live player send it with the page (lib/audio-render/strudel).
// Names follow the same rule as the Strudel checks (LOCAL_SAMPLE plus an audio extension), so every file
// uploaded here can be used. An upload is at most MAX_SAMPLE_FILE_BYTES, is refused unless its first bytes
// are an audio container that matches its extension, and never replaces a file of the same name: changing
// what an existing name sounds like would change every track that uses it without a trace. A file a track
// uses is only deleted when the caller says so (force), after it has been shown which tracks use it.
const fsp = require('fs').promises
const path = require('path')
const { dataPath } = require('../utils/data-dir')
const { HttpError } = require('../lib/http-error')
const { withLock, writeFileAtomic } = require('../lib/atomic-json')
const { resolveInside } = require('../lib/safe-path')
const { LOCAL_SAMPLE, sampleNamesIn } = require('../lib/audio-render/strudel/validate')
const { SAMPLE_FILE } = require('../lib/audio-render/validate')
const library = require('./audio-library-service')

const MAX_SAMPLE_FILE_BYTES = 16 * 1024 * 1024
const NAME_RULE = 'letters, digits, ".", "_" and "-", starting with a letter or digit, at most 127 characters, ending in an audio extension'

// Audio containers by their first bytes -> { type, contentType, extensions }
const TYPES = {
  wav: { contentType: 'audio/wav', extensions: ['wav'] },
  mp3: { contentType: 'audio/mpeg', extensions: ['mp3'] },
  ogg: { contentType: 'audio/ogg', extensions: ['ogg', 'oga', 'opus'] },
  flac: { contentType: 'audio/flac', extensions: ['flac'] },
  mp4: { contentType: 'audio/mp4', extensions: ['m4a'] },
  aac: { contentType: 'audio/aac', extensions: ['aac'] },
  webm: { contentType: 'audio/webm', extensions: ['webm'] }
}
const EXTENSIONS = Object.values(TYPES).flatMap(t => t.extensions)
const SNIFF_BYTES = 12

const ascii = (buf, text, at = 0) => buf.length >= at + text.length && buf.toString('latin1', at, at + text.length) === text

// The audio container a file starts with, or null. Only the bytes decide: never the name or a claimed type.
const sniffAudioType = (buf) => {
  if (ascii(buf, 'RIFF') && ascii(buf, 'WAVE', 8)) return 'wav'
  if (ascii(buf, 'OggS')) return 'ogg'
  if (ascii(buf, 'fLaC')) return 'flac'
  if (ascii(buf, 'ftyp', 4)) return 'mp4'
  if (buf.length >= 4 && buf.readUInt32BE(0) === 0x1a45dfa3) return 'webm'
  if (ascii(buf, 'ID3')) return 'mp3'
  if (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) {
    // MPEG frame sync: layer bits 00 are AAC's ADTS header, anything else an MPEG audio frame
    return (buf[1] & 0x06) === 0 ? 'aac' : 'mp3'
  }
  return null
}

const extensionOf = (name) => path.extname(name).slice(1).toLowerCase()

// Why `name` cannot be a sample file name, or null
const nameProblem = (name) => {
  if (typeof name !== 'string' || !LOCAL_SAMPLE.test(`samples/${name}`) || !SAMPLE_FILE.test(name)) {
    return `A sample file name has ${NAME_RULE} (${EXTENSIONS.join(', ')})`
  }
  return null
}

// One path segment that is not hidden: what get and remove accept
const isPlainName = (name) => typeof name === 'string' && name.length > 0 && name.length <= 255 && !name.startsWith('.') && !/[/\\\0]/.test(name)

const assertName = (name) => {
  const problem = nameProblem(name)
  if (problem) throw new HttpError(400, problem)
  return name
}

/**
 * dir: the samples directory; tracks(): the library's tracks as getAllTracks gives them; trackCode(id):
 * a track's code or null.
 */
const createAudioSamples = ({
  dir = dataPath('audio', 'samples'),
  tracks = () => library.getAllTracks(),
  trackCode = async (id) => (await library.getTrackById(id))?.audioCode ?? null
} = {}) => {
  const fileOf = (name) => resolveInside(dir, name)
  // Uploads and deletes run one at a time
  const exclusive = (fn) => withLock(`audio-samples:${path.resolve(dir)}`, fn)

  // name -> [{ id, mood }] of the Strudel tracks whose code names 'samples/<name>'
  const usage = async () => {
    const used = new Map()
    for (const track of await tracks()) {
      if (track.engine !== 'strudel') continue
      const code = await trackCode(track.id)
      if (typeof code !== 'string') continue
      for (const name of sampleNamesIn(code)) {
        if (!used.has(name)) used.set(name, [])
        used.get(name).push({ id: track.id, mood: track.mood || null })
      }
    }
    return used
  }

  const head = async (file) => {
    const handle = await fsp.open(file, 'r')
    const buf = Buffer.alloc(SNIFF_BYTES)
    const { bytesRead } = await handle.read(buf, 0, SNIFF_BYTES, 0).finally(() => handle.close())
    return buf.subarray(0, bytesRead)
  }

  // A regular file in the directory (symlinks and directories are not samples) -> its lstat, or null
  const statOf = async (name) => {
    const stat = await fsp.lstat(fileOf(name)).catch(() => null)
    return stat && stat.isFile() ? stat : null
  }

  // A file's entry: problem says why a track cannot use it (a name outside the rule, or not audio)
  const entryOf = async (name, stat, used) => {
    const type = sniffAudioType(await head(fileOf(name)).catch(() => Buffer.alloc(0)))
    const problem = nameProblem(name) ||
      (!type ? 'Not an audio file this server recognises' : null) ||
      (!TYPES[type].extensions.includes(extensionOf(name)) ? `The file is ${type.toUpperCase()} audio but its name ends in .${extensionOf(name)}` : null)
    return {
      name,
      ref: `samples/${name}`,
      size: stat.size,
      modifiedAt: stat.mtime.toISOString(),
      type,
      contentType: type ? TYPES[type].contentType : 'application/octet-stream',
      usable: !problem,
      problem,
      usedBy: used.get(name) || []
    }
  }

  // -> [entry], by name; hidden files (starting with ".") are left out
  const list = async () => {
    const names = (await fsp.readdir(dir).catch(() => [])).filter(name => !name.startsWith('.')).sort()
    const used = await usage()
    const entries = []
    for (const name of names) {
      const stat = await statOf(name)
      if (stat) entries.push(await entryOf(name, stat, used))
    }
    return entries
  }

  // Any file there, its name in the rule or not (so a file copied in by hand can be deleted too)
  const get = async (name) => {
    const stat = isPlainName(name) ? await statOf(name) : null
    if (!stat) throw new HttpError(404, 'No such sample file')
    return { ...(await entryOf(name, stat, await usage())), path: fileOf(name) }
  }

  // Writes a new sample file -> its entry. 400 bad name, 409 the name is taken, 413 too large, 415 not
  // audio or not the audio its extension says.
  const add = (name, bytes) => exclusive(async () => {
    assertName(name)
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new HttpError(400, 'The upload is empty')
    if (bytes.length > MAX_SAMPLE_FILE_BYTES) throw new HttpError(413, `A sample file is at most ${MAX_SAMPLE_FILE_BYTES / 1024 / 1024} MiB`)
    const type = sniffAudioType(bytes)
    if (!type) throw new HttpError(415, `Not an audio file this server recognises (${Object.keys(TYPES).map(t => t.toUpperCase()).join(', ')})`)
    if (!TYPES[type].extensions.includes(extensionOf(name))) {
      throw new HttpError(415, `The file is ${type.toUpperCase()} audio: name it .${TYPES[type].extensions.join(' or .')}`)
    }
    // lstat, not statOf: a directory or link of that name also takes it (and a case-insensitive disk
    // finds Kick.wav for kick.wav)
    if (await fsp.lstat(fileOf(name)).catch(() => null)) {
      throw new HttpError(409, `${name} already exists: tracks that use it would change. Upload under another name, or delete it first`)
    }
    await writeFileAtomic(fileOf(name), bytes)
    return entryOf(name, await fsp.lstat(fileOf(name)), await usage())
  })

  // Deletes a sample file -> { name, usedBy }. 404 missing; 409 with usedBy when a track uses it and
  // force is not set.
  const remove = (name, { force = false } = {}) => exclusive(async () => {
    const entry = await get(name)
    if (entry.usedBy.length && !force) {
      const err = new HttpError(409, `${entry.usedBy.length} track${entry.usedBy.length === 1 ? ' uses' : 's use'} ${name}: they will fail their checks until it is back`)
      err.usedBy = entry.usedBy
      throw err
    }
    await fsp.unlink(entry.path)
    return { name, usedBy: entry.usedBy }
  })

  return { list, get, add, remove }
}

let shared = null
const getAudioSamples = () => shared || (shared = createAudioSamples())

module.exports = { createAudioSamples, getAudioSamples, sniffAudioType, nameProblem, MAX_SAMPLE_FILE_BYTES, EXTENSIONS }
