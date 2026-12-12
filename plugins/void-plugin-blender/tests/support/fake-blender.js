// A stand-in for Blender behind the runner interface ({ done, kill }): it reads the job file it is given after
// `--`, writes what the studio script would (still.png or frames/f_0001.png ..., and result.json) and prints
// Blender-like progress lines. `behaviour` picks a failure: 'refuse' (STUDIO_ERROR), 'crash', 'hang' (until
// killed or timed out) or 'gate' (waits for release()).
const fs = require('fs')
const path = require('path')
const { encodePng } = require('../../../../server/lib/media-quality')

const tinyPng = () => encodePng({ width: 2, height: 2, data: Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]) })

function createFakeBlender () {
  const runs = []
  let behaviour = 'ok'
  let release = null

  const run = (file, args, options = {}) => {
    const entry = { file, args, options, killed: false }
    runs.push(entry)
    if (args[0] === '--version') return { done: Promise.resolve({ ok: true, code: 0, stdout: 'Blender 5.3.0\n', stderr: '' }), kill: () => {} }
    const jobFile = args[args.indexOf('--') + 1]
    entry.job = JSON.parse(fs.readFileSync(jobFile, 'utf8'))
    const dir = path.dirname(jobFile)
    let finish = null
    const done = new Promise((resolve) => { finish = resolve })
    const kill = () => {
      entry.killed = true
      finish({ ok: false, code: null, stdout: '', stderr: '', killed: true, timedOut: false, overflow: false })
    }

    const render = () => {
      const { params } = entry.job
      if (behaviour === 'refuse') return finish({ ok: false, code: 3, stdout: '', stderr: 'Read prefs...\nSTUDIO_ERROR width must be between 64 and 1920\n' })
      if (behaviour === 'crash') return finish({ ok: false, code: 1, stdout: '', stderr: 'Traceback...\nRuntimeError: Error: no GPU\n' })
      const frames = params.output === 'png' ? 1 : Math.round(params.fps * params.durationSec)
      if (params.output === 'png') {
        fs.writeFileSync(path.join(dir, 'still.png'), tinyPng())
        options.onOutput?.(`00:01.00  render           | Saved: '${path.join(dir, 'still.png')}'`)
      } else {
        fs.mkdirSync(path.join(dir, 'frames'))
        options.onOutput?.(`STUDIO_FRAMES ${frames}`)
        for (let i = 1; i <= frames; i++) {
          const name = path.join(dir, 'frames', `f_${String(i).padStart(4, '0')}.png`)
          fs.writeFileSync(name, tinyPng())
          options.onOutput?.(`Fra:${i} Mem:12.00M | Rendering 16 / 16 samples`)
          options.onOutput?.(`00:0${i % 10}.10  render           | Saved: '${name}'`)
        }
      }
      fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ scene: entry.job.scene, engine: 'BLENDER_EEVEE', frames, blender: '5.3.0' }))
      finish({ ok: true, code: 0, stdout: 'STUDIO_DONE\n', stderr: '', killed: false, timedOut: false, overflow: false })
    }

    if (behaviour === 'hang') {
      if (options.timeout < 1000) setTimeout(() => finish({ ok: false, code: null, stdout: '', stderr: '', timedOut: true, killed: false, overflow: false }), options.timeout)
    } else if (behaviour === 'gate') {
      release = render
    } else {
      setImmediate(render)
    }
    return { done, kill }
  }

  return {
    run,
    runs,
    set: (next) => { behaviour = next },
    release: () => release?.()
  }
}

module.exports = { createFakeBlender, tinyPng }
