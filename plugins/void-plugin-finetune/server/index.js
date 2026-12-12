// Fine-tune plugin: server entry. Touches void-server only through ctx.
// Builds curated JSONL datasets from the owner's chats and memories (datasets capability) and runs Axolotl
// training jobs locally, over ssh or on an HTTP runner. Jobs are followed by the plugin's worker (worker
// capability), which the loader starts while the plugin is enabled and the plugin-workers feature is on.
// Nothing runs until the owner acts: no probe, export or job starts on its own.
const fs = require('fs')
const path = require('path')
const { useCore } = require('./errors')
const { createSafety } = require('./safety')
const { createDatasetStore } = require('./dataset-store')
const { createSettings } = require('./settings')
const { createRunner, detectEnvironment } = require('./commands')
const { createJobManager } = require('./jobs')
const { createOllama } = require('./ollama')
const { createRouter } = require('./routes')

const ENVIRONMENT_TTL_MS = 10 * 60 * 1000
const FAKE_TRAINER = path.join(__dirname, '..', 'support', 'fake-axolotl.js')

// Detects the training environment on first use and caches it; refresh() detects again
const createEnvironment = (detect) => {
  let cached = null
  let at = 0
  const refresh = () => {
    at = Date.now()
    cached = detect().catch((error) => { cached = null; throw error })
    return cached
  }
  return { get: () => (cached && Date.now() - at < ENVIRONMENT_TTL_MS ? cached : refresh()), refresh }
}

module.exports = async function finetunePlugin (app, ctx) {
  useCore(ctx.lib)
  const { express, datasets, ai, secrets, notify, worker } = ctx.services
  if (!datasets || !secrets || !worker) throw new Error('void-plugin-finetune needs the datasets, secrets and worker capabilities')
  const { resolveInside } = ctx.lib

  // Test seam, off unless set: local jobs run the bundled fake trainer instead of Axolotl
  const fakeTrainer = process.env.VOID_FINETUNE_FAKE_TRAINER === '1' && fs.existsSync(FAKE_TRAINER) ? FAKE_TRAINER : null
  if (fakeTrainer) ctx.log.warn('⚠️ VOID_FINETUNE_FAKE_TRAINER=1: local jobs run the test trainer, not Axolotl')

  const run = createRunner()
  const safety = createSafety({ scrubSecrets: ctx.lib.scrubSecrets, secretKinds: ctx.lib.secretKinds })
  const store = createDatasetStore({ dir: resolveInside(ctx.dataDir, 'datasets'), lib: ctx.lib })
  const settings = createSettings({ file: resolveInside(ctx.dataDir, 'settings.json'), lib: ctx.lib })
  const environment = createEnvironment(() => detectEnvironment({ run, fakeTrainer }))
  const manager = createJobManager({
    dir: resolveInside(ctx.dataDir, 'jobs'),
    lib: ctx.lib,
    datasets: store,
    environment: environment.get,
    settings: settings.get,
    secrets,
    notify,
    scrub: ctx.lib.scrubSecrets,
    log: ctx.log,
    run,
    fakeTrainer,
    mountPath: ctx.mountPath
  })

  worker.register({ start: () => manager.start(), stop: () => manager.stop() })

  app.use(ctx.apiPath, createRouter({
    express,
    lib: ctx.lib,
    audit: ctx.audit,
    requireOwner: ctx.guards.requireOwner,
    datasets,
    ai,
    secrets,
    safety,
    store,
    settings,
    environment,
    manager,
    ollama: createOllama({ run }),
    workerStatus: worker.status
  }))
  ctx.log.info(`🎓 Fine-tune API mounted at ${ctx.apiPath}`)
}
