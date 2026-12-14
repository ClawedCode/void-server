// The owner's sample files for Strudel tracks, in data/audio/samples/: a track names one as
// 'samples/<file>' and the renderer and the live player send it with the page (lib/audio-render/strudel).
// Names follow the same rule as the Strudel checks (LOCAL_SAMPLE plus an audio extension), so every file
// uploaded here can be used. An upload is at most MAX_SAMPLE_FILE_BYTES, is refused unless its first bytes
// are an audio container that matches its extension, and never replaces a file of the same name: changing
// what an existing name sounds like would change every track that uses it without a trace. A file a track
// uses is only deleted when the caller says so (force), after it has been shown which tracks use it.
const crypto = require('crypto')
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
// MP4 major brands of audio files (ISO base media, iTunes audio and audiobooks, DASH); image (heic, avif,
// mif1) and video-only brands are not audio
const MP4_AUDIO_BRANDS = ['M4A ', 'M4B ', 'M4P ', 'mp41', 'mp42', 'isom', 'iso2', 'iso4', 'iso5', 'iso6', 'dash', 'MSNV']

const ascii = (buf, text, at = 0) => buf.length >= at + text.length && buf.toString('latin1', at, at + text.length) === text

// The length of an ID3v2 tag at the start (header, synchsafe size, optional footer), or 0
const id3Length = (buf) => {
  if (!ascii(buf, 'ID3') || buf.length < 10) return 0
  const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f)
  return 10 + size + (buf[5] & 0x10 ? 10 : 0)
}

// The container of bytes that start a file (after any ID3 tag), or null
const containerOf = (buf) => {
  if (ascii(buf, 'RIFF') && ascii(buf, 'WAVE', 8)) return 'wav'
  if (ascii(buf, 'OggS')) return 'ogg'
  if (ascii(buf, 'fLaC')) return 'flac'
  if (ascii(buf, 'ftyp', 4)) return MP4_AUDIO_BRANDS.some(brand => ascii(buf, brand, 8)) ? 'mp4' : null
  if (buf.length >= 4 && buf.readUInt32BE(0) === 0x1a45dfa3) return 'webm'
  if (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) {
    // MPEG frame sync: layer bits 00 are AAC's ADTS header, anything else an MPEG audio frame
    return (buf[1] & 0x06) === 0 ? 'aac' : 'mp3'
  }
  return null
}

// The audio container a file starts with, or null. Only the bytes decide: never the name or a claimed
// type. An ID3 tag (MP3s carry one, and so can FLAC and AAC files) is skipped: what follows decides.
// readAt(offset, length) -> Buffer reads the file; a Buffer can be passed instead.
const sniffAudioType = async (source) => {
  const readAt = Buffer.isBuffer(source) ? async (at, n) => source.subarray(at, at + n) : source
  const first = await readAt(0, SNIFF_BYTES)
  const skip = id3Length(first)
  return containerOf(skip ? await readAt(skip, SNIFF_BYTES) : first)
}

const extensionOf = (name) => path.extname(name).slice(1).toLowerCase()

// Why `name` cannot be a sample file name, or null
const nameProblem = (name) => {
  if (typeof name !== 'string' || !LOCAL_SAMPLE.test(`samples/${name}`) || !SAMPLE_FILE.test(name)) {
    return `A sample file name has ${NAME_RULE} (${EXTENSIONS.join(', ')})`
  }
  return null
}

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

  // lower-cased name -> [{ id, mood }] of the Strudel tracks whose code names 'samples/<name>'. Compared
  // without case: on a case-insensitive disk (macOS) 'samples/kick.wav' plays Kick.wav.
  const usage = async () => {
    const used = new Map()
    for (const track of await tracks()) {
      if (track.engine !== 'strudel') continue
      const code = await trackCode(track.id)
      if (typeof code !== 'string') continue
      for (const name of new Set([...sampleNamesIn(code)].map(n => n.toLowerCase()))) {
        if (!used.has(name)) used.set(name, [])
        used.get(name).push({ id: track.id, mood: track.mood || null })
      }
    }
    return used
  }

  // The file's container, read from its first bytes (and those after an ID3 tag)
  const sniffFile = async (file) => {
    const handle = await fsp.open(file, 'r')
    const readAt = async (at, n) => {
      const buf = Buffer.alloc(n)
      const { bytesRead } = await handle.read(buf, 0, n, at)
      return buf.subarray(0, bytesRead)
    }
    return sniffAudioType(readAt).finally(() => handle.close())
  }

  // The directory's file names, hidden files and the atomic writer's temporary files left out
  const names = async () => (await fsp.readdir(dir).catch(() => [])).filter(name => !name.startsWith('.') && !name.endsWith('.tmp'))

  // A regular file in the directory (symlinks and directories are not samples) -> its lstat, or null
  const statOf = async (name) => {
    const stat = await fsp.lstat(fileOf(name)).catch(() => null)
    return stat && stat.isFile() ? stat : null
  }

  // A file's entry: problem says why a track cannot use it (a name outside the rule, or not audio).
  // used: usage(), or null to leave usedBy out.
  const entryOf = async (name, stat, used) => {
    const type = await sniffFile(fileOf(name)).catch(() => null)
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
      ...(used ? { usedBy: used.get(name.toLowerCase()) || [] } : {})
    }
  }

  // -> [entry], by name
  const list = async () => {
    const used = await usage()
    const entries = []
    for (const name of (await names()).sort()) {
      const stat = await statOf(name)
      if (stat) entries.push(await entryOf(name, stat, used))
    }
    return entries
  }

  // Any file there by its exact name (a case-insensitive disk would also open KICK.wav for Kick.wav), in
  // the rule or not, so a file copied in by hand can be deleted too -> its entry without usedBy, and path
  const get = async (name) => {
    const stat = typeof name === 'string' && (await names()).includes(name) ? await statOf(name) : null
    if (!stat) throw new HttpError(404, 'No such sample file')
    return { ...(await entryOf(name, stat, null)), path: fileOf(name) }
  }

  // Writes a new sample file -> its entry. 400 bad name, 409 the name is taken, 413 too large, 415 not
  // audio or not the audio its extension says.
  const add = (name, bytes) => exclusive(async () => {
    assertName(name)
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new HttpError(400, 'The upload is empty')
    if (bytes.length > MAX_SAMPLE_FILE_BYTES) throw new HttpError(413, `A sample file is at most ${MAX_SAMPLE_FILE_BYTES / 1024 / 1024} MiB`)
    const type = await sniffAudioType(bytes)
    if (!type) throw new HttpError(415, `Not an audio file this server recognises (${Object.keys(TYPES).map(t => t.toUpperCase()).join(', ')})`)
    if (!TYPES[type].extensions.includes(extensionOf(name))) {
      throw new HttpError(415, `The file is ${type.toUpperCase()} audio: name it .${TYPES[type].extensions.join(' or .')}`)
    }
    // Any entry (a directory or link too) whose name differs only in case takes the name: on a
    // case-insensitive disk it is the same file, and tracks naming one would play the other
    const taken = (await names()).find(existing => existing.toLowerCase() === name.toLowerCase())
    if (taken) {
      throw new HttpError(409, `${taken} already exists: tracks that use it would change. Upload under another name, or delete it first`)
    }
    await writeFileAtomic(fileOf(name), bytes)
    return entryOf(name, await fsp.lstat(fileOf(name)), await usage())
  })

  // Deletes a sample file -> { name, usedBy }. 404 missing; 409 with usedBy when a track uses it and
  // force is not set.
  const remove = (name, { force = false } = {}) => exclusive(async () => {
    const entry = await get(name)
    const usedBy = (await usage()).get(name.toLowerCase()) || []
    if (usedBy.length && !force) {
      const err = new HttpError(409, `${usedBy.length} track${usedBy.length === 1 ? ' uses' : 's use'} ${name}: they will fail their checks until it is back`)
      err.usedBy = usedBy
      throw err
    }
    await fsp.unlink(entry.path)
    return { name, usedBy }
  })

  // The file a track's 'samples/<name>' plays: the exact name, else one differing only in case (what a
  // case-insensitive disk opens) -> its name and lstat, or null when there is no such regular file
  const resolve = async (name) => {
    const all = await names()
    const found = all.includes(name) ? name : all.find(n => n.toLowerCase() === String(name).toLowerCase())
    const stat = found ? await statOf(found) : null
    return stat ? { name: found, stat } : null
  }

  // name -> { size, mtimeMs, sha256, usable }: re-read only when the file's size or mtime changed
  const hashes = new Map()

  // The usable file 'samples/<name>' plays (at most MAX_SAMPLE_FILE_BYTES) -> { name, size, sha256 }, or
  // null. Hashes are cached, so asking again costs a directory read and a stat.
  const fingerprint = async (name) => {
    const file = await resolve(name)
    if (!file || file.stat.size > MAX_SAMPLE_FILE_BYTES) return null
    const { size, mtimeMs } = file.stat
    let known = hashes.get(file.name)
    if (!known || known.size !== size || known.mtimeMs !== mtimeMs) {
      const bytes = await fsp.readFile(fileOf(file.name))
      const entry = await entryOf(file.name, file.stat, null)
      known = { size, mtimeMs, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), usable: entry.usable }
      hashes.set(file.name, known)
    }
    return known.usable ? { name: file.name, size, sha256: known.sha256 } : null
  }

  // fingerprint() plus the bytes
  const read = async (name) => {
    const file = await fingerprint(name)
    return file && { ...file, bytes: await fsp.readFile(fileOf(file.name)) }
  }

  // Deletes those of `candidates` that exist and no track uses (files a removed peer track brought)
  // -> the names deleted
  const removeUnused = (candidates) => exclusive(async () => {
    const used = await usage()
    const present = await names()
    const removed = []
    for (const name of new Set(candidates)) {
      if (used.has(name.toLowerCase()) || !present.includes(name)) continue
      await fsp.unlink(fileOf(name))
      removed.push(name)
    }
    return removed
  })

  return { list, get, add, remove, read, fingerprint, removeUnused }
}

let shared = null
const getAudioSamples = () => shared || (shared = createAudioSamples())

module.exports = { createAudioSamples, getAudioSamples, sniffAudioType, nameProblem, MAX_SAMPLE_FILE_BYTES, EXTENSIONS }
