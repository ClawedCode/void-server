/**
 * Plugin Audio
 *
 * ctx.services.audio for plugins that declare the "audio" capability: the owner's audio library
 * (data/audio/library/, see docs/DATA.md) and the WAV codec. list() gives the tracks that have an audio
 * file, file(trackId) that file, and add(wav) stores a WAV as an audio-only track (no Tone.js code, so
 * federation never exports it) with the same audio checks as a rendered track, tagged
 * source "plugin:<name>" and audited under the plugin's name. Plugins call add only from an owner action.
 * Every call answers 503 while the Audio feature is off.
 */
const crypto = require('crypto')
const path = require('path')
const { HttpError } = require('../../lib/http-error')
const { assertSafeId, isSafeId } = require('../../lib/safe-path')
const { parseWav, encodeWav } = require('../../lib/audio/wav')
const { checkRenderedAudio } = require('../../lib/audio-render/checks')
const { AUDIO_CONTENT_TYPES } = require('../audio-library-service')

const FEATURE = 'audio'
const MAX_WAV_BYTES = 100 * 1024 * 1024

const day = () => new Date().toISOString().slice(0, 10).replace(/-/g, '')

function createPluginAudio({ library, isEnabled, audit, pluginName }) {
  const source = `plugin:${pluginName}`
  const short = pluginName.replace(/^void-plugin-/, '')
  const req = { auditActor: { type: 'plugin', label: pluginName } }

  const assertEnabled = () => {
    if (!isEnabled(FEATURE)) throw new HttpError(503, 'Audio is turned off (Settings › Features)')
  }

  // -> [{ id, mood, source, generatedAt, format, size }] for every track with an audio file
  const list = async () => {
    assertEnabled()
    const listed = []
    // One track at a time: a large library would otherwise start thousands of stat calls at once
    for (const track of await library.getAllTracks()) {
      const audio = isSafeId(track.id) ? await library.findTrackAudio(track.id) : null
      if (audio) listed.push({ id: track.id, mood: track.mood, source: track.source, generatedAt: track.generatedAt, format: audio.ext, size: audio.size })
    }
    return listed
  }

  // -> { path, contentType, name, format, size } of the track's audio, or null
  const file = async (trackId) => {
    assertEnabled()
    assertSafeId(trackId, 'track id')
    const found = await library.findTrackAudio(trackId)
    return found
      ? { path: found.file, contentType: AUDIO_CONTENT_TYPES[found.ext], name: path.basename(found.file), format: found.ext, size: found.size }
      : null
  }

  // wav: a WAV Buffer (at most 100 MiB). -> the new library track
  const add = async (wav) => {
    assertEnabled()
    if (!Buffer.isBuffer(wav) || !wav.length) throw new HttpError(400, 'audio.add takes a non-empty WAV Buffer')
    if (wav.length > MAX_WAV_BYTES) throw new HttpError(413, 'The WAV is larger than 100 MiB')
    const decoded = parseWav(wav)
    const check = checkRenderedAudio([decoded.samples], decoded.sampleRate)
    const id = `${short}-${day()}-${crypto.randomBytes(3).toString('hex')}`
    const track = await library.addAudioTrack(id, wav, {
      source,
      render: {
        file: `${id}.wav`,
        format: 'wav',
        size: wav.length,
        sampleRate: decoded.sampleRate,
        channels: decoded.channels,
        renderedAt: new Date().toISOString(),
        check
      }
    })
    audit.record(req, 'audio.library.add', id, { size: wav.length, durationSec: check.stats.durationSec })
    return track
  }

  return { list, file, add, wav: { parse: parseWav, encode: encodeWav } }
}

module.exports = { createPluginAudio }
