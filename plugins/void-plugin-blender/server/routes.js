// Owner-only API under /api/blender. Creating, cancelling and deleting renders and changing settings are
// audited (plugin.blender.*) with ids, the scene, output and size; never the title text.
const { publicScenes, frameCount } = require('./schema')

function createRouter ({ express, audit, requireOwner, blender, ffmpeg, settings, renders }) {
  const router = express.Router()
  router.use(requireOwner)

  router.get('/status', async (req, res) => {
    const [status, ffmpegReady, saved] = await Promise.all([blender.detect(), ffmpeg.ffmpegToolsAvailable(), settings.get()])
    res.json({ success: true, blender: status, ffmpeg: ffmpegReady, settings: saved })
  })

  router.put('/settings', async (req, res) => {
    const saved = await settings.update(req.body)
    audit(req, 'settings.update', null, { keys: Object.keys(req.body) })
    res.json({ success: true, settings: saved })
  })

  router.get('/scenes', (req, res) => {
    res.json({ success: true, ...publicScenes() })
  })

  router.get('/renders', async (req, res) => {
    res.json({ success: true, renders: await renders.list() })
  })

  router.post('/renders', async (req, res) => {
    const render = await renders.create(req.body)
    const { output, width, height } = render.params
    audit(req, 'render.create', render.id, { scene: render.scene, output, width, height, frames: output === 'png' ? 1 : frameCount(render.params) })
    res.status(202).json({ success: true, render })
  })

  router.get('/renders/:id', async (req, res) => {
    res.json({ success: true, render: await renders.get(req.params.id) })
  })

  // The finished PNG or MP4 (never a flagged video); ?download=1 asks the browser to save it
  router.get('/renders/:id/file', async (req, res) => {
    const { path, contentType, name } = await renders.fileOf(req.params.id)
    res.sendFile(path, {
      headers: {
        'Content-Type': contentType,
        'Content-Disposition': `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${name}"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store'
      }
    })
  })

  router.post('/renders/:id/cancel', async (req, res) => {
    const render = await renders.cancel(req.params.id)
    audit(req, 'render.cancel', render.id)
    res.json({ success: true, render })
  })

  router.delete('/renders/:id', async (req, res) => {
    const render = await renders.remove(req.params.id)
    audit(req, 'render.delete', render.id)
    res.json({ success: true })
  })

  return router
}

module.exports = { createRouter }
