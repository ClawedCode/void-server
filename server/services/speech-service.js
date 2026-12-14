/**
 * Speech service
 *
 * The local speech-to-text engine for chat dictation (lib/speech/whisper.js), made once: whisper.cpp in a
 * local Docker sandbox, or the owner's own whisper-cli in native mode, with pinned model files in
 * data/speech/models. ADR 0032, docs/CHAT.md "Voice".
 */
const { createSpeechEngine } = require('../lib/speech/whisper')

let instance = null
const getSpeechEngine = () => instance || (instance = createSpeechEngine())

module.exports = { getSpeechEngine }
