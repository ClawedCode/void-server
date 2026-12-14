// whisper.cpp model files for dictation, in data/speech/models/ (docs/DATA.md). Each is fetched only when the
// owner asks, from one pinned revision of the whisper.cpp model repository, and kept only if its SHA-256
// matches (utils/verified-download.js). The weights are OpenAI's Whisper models (MIT) in ggml form.
const fs = require('fs')
const fsp = fs.promises
const path = require('path')
const { HttpError } = require('../http-error')
const { dataPath } = require('../../utils/data-dir')
const { downloadVerified } = require('../../utils/verified-download')

const REPOSITORY = 'https://huggingface.co/ggerganov/whisper.cpp'
// The repository answers with a redirect to its CDN (us.aws.cdn.hf.co today); nothing else is followed
const HOSTS = ['huggingface.co', 'hf.co']
const REVISION = '5359861c739e955e79d9a303bcbc70fb988958b1'

// english: an English-only model (better for English at its size); otherwise it hears about 100 languages
const MODELS = Object.freeze([
  { id: 'tiny.en', name: 'Tiny (English)', english: true, bytes: 77704715, sha256: '921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f' },
  { id: 'base.en', name: 'Base (English)', english: true, bytes: 147964211, sha256: 'a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002' },
  { id: 'base', name: 'Base (multilingual)', english: false, bytes: 147951465, sha256: '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe' },
  { id: 'small', name: 'Small (multilingual)', english: false, bytes: 487601967, sha256: '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b' }
].map(Object.freeze))
const DEFAULT_MODEL = 'base.en'

const fileName = (model) => `ggml-${model.id}.bin`
const urlOf = (model) => `${REPOSITORY}/resolve/${REVISION}/${fileName(model)}`

// A model id from a request -> its catalog entry, or a 400
const modelById = (id) => {
  const model = MODELS.find(m => m.id === id)
  if (!model) throw new HttpError(400, `model must be one of ${MODELS.map(m => m.id).join(', ')}`)
  return model
}

const createModelStore = ({ dir = dataPath('speech', 'models'), download = downloadVerified } = {}) => {
  const pathOf = (model) => path.join(dir, fileName(model))

  // A model counts as installed when its file is there at the pinned size (the hash was checked on download)
  const installed = async (model) => {
    const stat = await fsp.stat(pathOf(model)).catch(() => null)
    return !!stat && stat.isFile() && stat.size === model.bytes
  }

  // -> [{ id, name, english, bytes, installed }]
  const list = () => Promise.all(MODELS.map(async (m) => ({ id: m.id, name: m.name, english: m.english, bytes: m.bytes, installed: await installed(m) })))

  // The path of an installed model's file, or null
  const fileOf = async (id) => {
    const model = modelById(id)
    return (await installed(model)) ? pathOf(model) : null
  }

  // Fetches and verifies a model, reporting progress in tenths -> the list entry
  const install = async (id, { emit = () => {}, signal } = {}) => {
    const model = modelById(id)
    await fsp.mkdir(dir, { recursive: true })
    emit(`Downloading ${fileName(model)} (${Math.round(model.bytes / 1e6)} MB) from ${REPOSITORY} at ${REVISION.slice(0, 12)}`)
    let reported = 0
    await download(urlOf(model), pathOf(model), {
      sha256: model.sha256,
      maxBytes: model.bytes,
      allowedHosts: HOSTS,
      signal,
      onProgress: (seen) => {
        const tenth = Math.floor((seen / model.bytes) * 10)
        if (tenth > reported) {
          reported = tenth
          emit(`${tenth * 10}%`)
        }
      }
    })
    emit('SHA-256 verified')
    return { id: model.id, name: model.name, english: model.english, bytes: model.bytes, installed: await installed(model) }
  }

  const remove = async (id) => {
    const model = modelById(id)
    await fsp.rm(pathOf(model), { force: true })
    await fsp.rm(`${pathOf(model)}.partial`, { force: true })
  }

  return { list, fileOf, install, remove, dir }
}

module.exports = { createModelStore, modelById, urlOf, MODELS, DEFAULT_MODEL, REPOSITORY, REVISION }
