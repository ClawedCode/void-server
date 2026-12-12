// Owner-only API under /api/vocals. Creating, saving and deleting takes and changing settings are audited
// (plugin.vocals.*) with ids, the engine, voice, carrier type and text length; never the text.
function createRouter ({ express, audit, requireOwner, engines, settings, takes, audio }) {
  const router = express.Router()
  router.use(requireOwner)

  router.get('/engines', async (req, res) => {
    res.json({ success: true, engines: await engines.detect(), settings: await settings.get() })
  })

  router.get('/engines/:id/voices', async (req, res) => {
    res.json({ success: true, voices: await engines.voices(req.params.id) })
  })

  router.put('/settings', async (req, res) => {
    const saved = await settings.update(req.body)
    audit(req, 'settings.update', null, { keys: Object.keys(req.body) })
    res.json({ success: true, settings: saved })
  })

  // Library tracks that can be a carrier (WAV audio)
  router.get('/carriers', async (req, res) => {
    res.json({ success: true, tracks: (await audio.list()).filter(track => track.format === 'wav') })
  })

  router.get('/takes', async (req, res) => {
    res.json({ success: true, takes: await takes.list() })
  })

  router.post('/takes', async (req, res) => {
    const take = await takes.create(req.body)
    audit(req, 'take.create', take.id, { engine: take.engine, voice: take.voice, carrier: take.carrier.type, textLength: take.text.length })
    res.status(202).json({ success: true, take })
  })

  router.get('/takes/:id', async (req, res) => {
    res.json({ success: true, take: await takes.get(req.params.id) })
  })

  router.get('/takes/:id/audio', async (req, res) => {
    const file = await takes.audioPath(req.params.id)
    res.sendFile(file, {
      headers: {
        'Content-Type': 'audio/wav',
        'Content-Disposition': `inline; filename="${req.params.id}.wav"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store'
      }
    })
  })

  router.post('/takes/:id/save', async (req, res) => {
    const { take, track } = await takes.save(req.params.id)
    audit(req, 'take.save', take.id, { track: track.id })
    res.json({ success: true, take, track })
  })

  router.delete('/takes/:id', async (req, res) => {
    const take = await takes.remove(req.params.id)
    audit(req, 'take.delete', take.id, { saved: Boolean(take.libraryTrackId) })
    res.json({ success: true })
  })

  return router
}

module.exports = { createRouter }
