// Training jobs: create, queue, run, track, cancel and recover them.
//
// States: queued -> preparing -> running -> succeeded | failed | cancelled, plus interrupted (the server
// restarted and the job's process was gone, or it restarted mid-preparation). One job is active at a time;
// queued jobs start in creation order. Every job lives in jobs/<id>/: job.json (the record, with a ring buffer
// of the last log lines, scrubbed), config.yml, and for local and ssh jobs train.log and exit.json.
//
// Targets
//   local  `axolotl train config.yml` (or accelerate + the axolotl module) on this machine
//   ssh    mkdir + scp to <host>:<remote dir>/<job id>/, then `ssh -- host axolotl train <dir>/config.yml`
//   http   the runner contract in README.md: POST /jobs, GET /jobs/:id, GET /jobs/:id/logs, POST /jobs/:id/cancel
//
// Local and ssh processes start through launch.js, detached in their own process group with output to
// train.log, so they outlive a server restart; launch.js writes exit.json when the command ends. After a restart
// a running job is reattached when its pid is alive and its command line is our launcher for this job,
// finished from exit.json when that exists, and marked interrupted otherwise. Cancel sends SIGTERM to the
// process group (SIGKILL after a grace period) and, for ssh, also stops the remote process.
const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')
const { StringDecoder } = require('string_decoder')
const { bad, notFound, conflict } = require('./errors')
const { parseTrainingForm, generateConfig, parseProgress } = require('./axolotl')
const { createRunner, localTrainCommand, remoteCommands, checkJobId } = require('./commands')
const { newId } = require('./dataset-store')

const STATES = ['queued', 'preparing', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted']
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'interrupted'])
const TRANSITIONS = {
  queued: ['preparing', 'cancelled'],
  preparing: ['running', 'failed', 'cancelled', 'interrupted'],
  running: ['succeeded', 'failed', 'cancelled', 'interrupted']
}
const canTransition = (from, to) => (TRANSITIONS[from] || []).includes(to)

const TARGETS = ['local', 'ssh', 'http']
const TOKEN_SECRET = 'RUNNER_TOKEN'
const SHIM = path.join(__dirname, 'launch.js')
const TAIL_LINES = 200
const MAX_LINE = 400
const MAX_LOG_READ = 1024 * 1024
const MAX_RESPONSE = 1024 * 1024
const MAX_HTTP_FAILURES = 30
const REMOTE_ID = /^[A-Za-z0-9_-]{1,80}$/
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g
const PROGRESS_LINE = /^\s*\d{1,3}%\|/

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

const alive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

// SIGTERM/SIGKILL to the whole process group (the launcher and the trainer), or the process alone on Windows
const killGroup = (pid, signal) => {
  for (const target of process.platform === 'win32' ? [pid] : [-pid, pid]) {
    try {
      process.kill(target, signal)
      return true
    } catch { /* try the next form */ }
  }
  return false
}

// Our launcher for this job: its command line names launch.js and the job's own exit file
const defaultIsOurs = (run) => async (pid, job) => {
  if (process.platform === 'win32') return false
  const result = await run('ps', ['-ww', '-o', 'command=', '-p', String(pid)], { timeout: 5000 })
  return result.ok && result.stdout.includes(SHIM) && result.stdout.includes(job.id)
}

function createJobManager ({
  dir, lib, datasets, environment, settings, secrets, notify, scrub, log,
  run = createRunner(), fetch = globalThis.fetch, fakeTrainer = null, mountPath = '/finetune',
  pollMs = 2000, killAfterMs = 15000, launchCommand = (cmd) => cmd, onSpawn = () => {}, isOurs = defaultIsOurs(run)
}) {
  const { readJson, writeJsonAtomic, updateJson, resolveInside } = lib
  const jobDir = (id) => resolveInside(dir, checkJobId(id))
  const jobFile = (id) => resolveInside(jobDir(id), 'job.json')
  const decoders = new Map() // id -> { decoder, partial } for the log reader
  const preparing = new Map() // id -> AbortController of the running preparation step
  let timer = null
  let ticking = null
  let lastCreated = 0

  // Queued jobs start in createdAt order, so two jobs created in the same millisecond must not tie
  const creationTime = () => {
    lastCreated = Math.max(Date.now(), lastCreated + 1)
    return new Date(lastCreated).toISOString()
  }

  // ---- records ----

  const load = (id) => readJson(jobFile(id), null)
  const mutate = (id, fn) => updateJson(jobFile(id), null, (job) => (job ? { ...fn(job), updatedAt: new Date().toISOString() } : job), { mode: 0o600 })

  const moveTo = (id, to, fields = {}) => mutate(id, (job) => {
    if (!canTransition(job.state, to)) throw conflict(`job ${job.state} cannot become ${to}`)
    return { ...job, ...fields, state: to, ...(TERMINAL.has(to) && { endedAt: fields.endedAt || new Date().toISOString() }) }
  })

  const loadAll = async () => {
    if (!fs.existsSync(dir)) return []
    const ids = (await fs.promises.readdir(dir)).filter(name => /^job-[0-9]{8}-[0-9a-f]{6}$/.test(name))
    const jobs = (await Promise.all(ids.map(load))).filter(Boolean)
    return jobs.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  const publicJob = ({ logOffset, ...job }, { withTail = true } = {}) => {
    if (withTail) return job
    const { tail, ...rest } = job
    return rest
  }

  // ---- notifications ----

  const NOTICES = {
    succeeded: { title: 'Fine-tune job finished', priority: 'normal' },
    failed: { title: 'Fine-tune job failed', priority: 'high' },
    interrupted: { title: 'Fine-tune job interrupted', priority: 'high' }
  }

  const announce = (job) => {
    const notice = NOTICES[job.state]
    if (!notice || !notify) return
    const detail = job.state === 'succeeded' ? `Adapter: ${job.adapterPath || 'see the job'}` : (job.error || '')
    Promise.resolve()
      .then(() => notify({ ...notice, body: clip(`${job.datasetName} on ${job.form.baseModel} (${job.target}). ${detail}`, 1900), dedupKey: `job-${job.id}`, link: mountPath }))
      .catch(err => log.warn(`⚠️ Notification for ${job.id} failed: ${err.message}`))
  }

  const finish = async (id, to, fields = {}) => {
    const job = await moveTo(id, to, fields)
    log.info(`${to === 'succeeded' ? '✅' : to === 'cancelled' ? '🛑' : '❌'} Fine-tune job ${id} ${to}`)
    announce(job)
    return job
  }

  // ---- log tail ----

  const cleanLine = (line) => clip(scrub(line.replace(ANSI, '').replace(CONTROL, '')).trim(), MAX_LINE)

  // Appends lines to the ring buffer; consecutive progress-bar updates replace each other
  const appendTail = (tail, lines) => {
    const next = [...tail]
    for (const raw of lines) {
      const line = cleanLine(raw)
      if (!line) continue
      if (PROGRESS_LINE.test(line) && PROGRESS_LINE.test(next.at(-1) || '')) next[next.length - 1] = line
      else next.push(line)
    }
    return next.slice(-TAIL_LINES)
  }

  // New complete lines of jobs/<id>/train.log since the stored offset
  const readLog = async (job) => {
    const file = resolveInside(jobDir(job.id), 'train.log')
    if (!fs.existsSync(file)) return { lines: [], offset: job.logOffset || 0 }
    const offset = job.logOffset || 0
    const size = (await fs.promises.stat(file)).size
    if (size <= offset) return { lines: [], offset }
    const length = Math.min(size - offset, MAX_LOG_READ)
    const handle = await fs.promises.open(file, 'r')
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, offset)
    await handle.close()
    const state = decoders.get(job.id) || { decoder: new StringDecoder('utf8'), partial: '' }
    decoders.set(job.id, state)
    const parts = (state.partial + state.decoder.write(buffer.subarray(0, bytesRead))).split(/\r\n|\r|\n/)
    state.partial = parts.pop()
    return { lines: parts, offset: offset + bytesRead }
  }

  const progressOf = (progress, lines) => lines.reduce((p, line) => parseProgress(line, p), progress || {})

  // ---- processes (local and ssh) ----

  const launch = async (job, command) => {
    const directory = jobDir(job.id)
    const actual = launchCommand(command, job)
    const fd = fs.openSync(path.join(directory, 'train.log'), 'a', 0o600)
    const child = spawn(process.execPath, [SHIM, path.join(directory, 'exit.json'), '--', actual.file, ...actual.args], {
      cwd: directory, detached: process.platform !== 'win32', stdio: ['ignore', fd, fd], windowsHide: true, shell: false
    })
    fs.closeSync(fd)
    child.on('error', err => log.error(`❌ Fine-tune job ${job.id} could not start: ${err.message}`))
    child.unref()
    onSpawn(child.pid)
    log.info(`🏋️ Fine-tune job ${job.id} started (${job.target}, pid ${child.pid})`)
    return moveTo(job.id, 'running', { pid: child.pid })
  }

  const adapterFor = (job) => {
    if (job.target === 'ssh') return `${job.remote.host}:${job.remote.dir}/out`
    const out = path.join(jobDir(job.id), 'out')
    return fs.existsSync(out) ? out : null
  }

  const pollProcess = async (job) => {
    const exitFile = path.join(jobDir(job.id), 'exit.json')
    let exit = await readJson(exitFile, null)
    const gone = !exit && !alive(job.pid)
    if (gone) exit = await readJson(exitFile, null) // it may have been written just now
    const { lines, offset } = await readLog(job)
    const updated = await mutate(job.id, j => ({ ...j, logOffset: offset, progress: progressOf(j.progress, lines), tail: appendTail(j.tail, lines) }))

    if (exit) {
      decoders.delete(job.id)
      if (updated.cancelRequestedAt) return finish(job.id, 'cancelled', { exitCode: exit.code })
      if (exit.code === 0) return finish(job.id, 'succeeded', { exitCode: 0, adapterPath: adapterFor(updated), endedAt: exit.endedAt })
      return finish(job.id, 'failed', { exitCode: exit.code, endedAt: exit.endedAt, error: exit.signal ? `stopped by ${exit.signal}` : `exited with code ${exit.code}` })
    }
    if (gone) {
      decoders.delete(job.id)
      return updated.cancelRequestedAt
        ? finish(job.id, 'cancelled')
        : finish(job.id, 'failed', { error: 'the training process ended without an exit record' })
    }
    if (updated.cancelRequestedAt && Date.now() - Date.parse(updated.cancelRequestedAt) > killAfterMs) killGroup(job.pid, 'SIGKILL')
    return updated
  }

  // ---- http runner ----

  const runnerRequest = async (method, url, body) => {
    const token = await secrets.get(TOKEN_SECRET)
    if (!token) throw new Error('no runner token is set')
    const res = await fetch(url, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60000)
    })
    const text = await res.text()
    if (text.length > MAX_RESPONSE) throw new Error('the runner answered with too much data')
    if (!res.ok) throw new Error(`the runner answered ${res.status}`)
    try {
      return JSON.parse(text)
    } catch {
      throw new Error('the runner answered with something other than JSON')
    }
  }

  const remoteUrl = (job, suffix = '') => `${job.http.url}/jobs${job.http.remoteId ? `/${encodeURIComponent(job.http.remoteId)}` : ''}${suffix}`

  const numberFields = (value, fields) => Object.fromEntries(fields
    .filter(f => typeof value?.[f] === 'number' && Number.isFinite(value[f])).map(f => [f, value[f]]))

  const pollHttp = async (job) => {
    const result = await Promise.all([
      runnerRequest('GET', remoteUrl(job, `/logs?since=${job.http.cursor}`)),
      runnerRequest('GET', remoteUrl(job))
    ]).then(r => r, error => ({ error }))
    if (result.error) {
      const failures = (job.http.failures || 0) + 1
      if (failures >= MAX_HTTP_FAILURES) return finish(job.id, 'failed', { error: `the runner stopped answering: ${result.error.message}` })
      return mutate(job.id, j => ({ ...j, http: { ...j.http, failures } }))
    }
    const [logs, status] = result
    const lines = Array.isArray(logs?.lines) ? logs.lines.filter(l => typeof l === 'string').slice(0, 1000) : []
    const cursor = Number.isInteger(logs?.next) && logs.next >= job.http.cursor ? logs.next : job.http.cursor
    const updated = await mutate(job.id, j => ({
      ...j,
      http: { ...j.http, cursor, failures: 0 },
      tail: appendTail(j.tail, lines),
      progress: { ...j.progress, ...numberFields(status?.progress, ['step', 'total', 'loss', 'evalLoss', 'epoch']) }
    }))
    const adapterPath = typeof status?.adapterPath === 'string' && status.adapterPath.length <= 500 ? cleanLine(status.adapterPath) : null
    if (status?.state === 'succeeded') return finish(job.id, 'succeeded', { adapterPath })
    if (status?.state === 'failed') return finish(job.id, 'failed', { error: typeof status.error === 'string' ? clip(cleanLine(status.error), 300) : 'the runner reported a failure' })
    if (status?.state === 'cancelled') return finish(job.id, 'cancelled')
    return updated
  }

  // ---- starting a job ----

  const step = async (job, name, command, timeout) => {
    const controller = new AbortController()
    preparing.set(job.id, controller)
    const result = await run(command.file, command.args, { timeout, signal: controller.signal })
    preparing.delete(job.id)
    if (!result.ok) throw new Error(`${name} failed: ${clip(scrub((result.stderr || '').trim() || String(result.code)), 300)}`)
  }

  const cancelledWhilePreparing = async (id) => Boolean((await load(id))?.cancelRequestedAt)

  const remoteCommandsFor = (job) => remoteCommands({ host: job.remote.host, remoteDir: job.remote.dir.slice(0, -(job.id.length + 1)), jobId: job.id })

  const begin = async (queued) => {
    const job = await moveTo(queued.id, 'preparing', { startedAt: new Date().toISOString() })
    const configPath = path.join(jobDir(job.id), 'config.yml')
    if (job.target === 'local') {
      const env = await environment()
      if (!env.local.ready) throw new Error(`local training is unavailable: ${env.local.reason}`)
      return launch(job, fakeTrainer ? { file: process.execPath, args: [fakeTrainer, configPath] } : localTrainCommand(env.local, configPath))
    }
    const manifest = await datasets.get(job.datasetId)
    if (!manifest) throw new Error('the dataset was deleted')
    const files = { train: datasets.filePath(job.datasetId, 'train.jsonl'), val: manifest.counts.val > 0 ? datasets.filePath(job.datasetId, 'val.jsonl') : null }
    if (job.target === 'ssh') {
      const commands = remoteCommandsFor(job)
      await step(job, 'creating the remote directory', commands.mkdir, 30000)
      if (await cancelledWhilePreparing(job.id)) return finish(job.id, 'cancelled')
      await step(job, 'copy to the remote host', commands.copy([files.train, files.val, configPath].filter(Boolean)), 30 * 60 * 1000)
      if (await cancelledWhilePreparing(job.id)) return finish(job.id, 'cancelled')
      return launch(job, commands.train)
    }
    const read = (file) => fs.promises.readFile(file, 'utf8')
    const answer = await runnerRequest('POST', remoteUrl(job), {
      name: job.id,
      config: await read(configPath),
      files: { 'train.jsonl': await read(files.train), ...(files.val && { 'val.jsonl': await read(files.val) }) }
    })
    if (typeof answer?.id !== 'string' || !REMOTE_ID.test(answer.id)) throw new Error('the runner answered without a valid job id')
    if (await cancelledWhilePreparing(job.id)) {
      await runnerRequest('POST', `${job.http.url}/jobs/${answer.id}/cancel`).catch(() => null)
      return finish(job.id, 'cancelled')
    }
    log.info(`🏋️ Fine-tune job ${job.id} submitted to the runner as ${answer.id}`)
    return moveTo(job.id, 'running', { http: { ...job.http, remoteId: answer.id } })
  }

  const startJob = (job) => begin(job).catch(async (error) => {
    preparing.delete(job.id)
    const current = await load(job.id)
    if (!current || TERMINAL.has(current.state)) return current
    if (current.cancelRequestedAt) return finish(job.id, 'cancelled')
    return finish(job.id, 'failed', { error: clip(scrub(error.message), 500) })
  })

  // ---- public API ----

  // Dataset, output and cache paths as the trainer sees them: absolute on this machine, under the remote job
  // directory over ssh, relative to the runner's job directory over http
  const renderConfig = ({ manifest, target, form, jobId, config }) => {
    const train = datasets.filePath(manifest.id, 'train.jsonl')
    const val = manifest.counts.val > 0 ? datasets.filePath(manifest.id, 'val.jsonl') : null
    const local = path.join(dir, jobId)
    const remote = target === 'ssh' ? `${config.ssh.remoteDir}/${jobId}` : null
    const at = (name) => (remote ? `${remote}/${name}` : name)
    const paths = target === 'local'
      ? { train, val, output: path.join(local, 'out'), prepared: path.join(local, 'prepared') }
      : { train: at('train.jsonl'), val: val && at('val.jsonl'), output: at('out'), prepared: at('prepared') }
    return generateConfig({ form, format: manifest.format, paths })
  }

  const findDataset = async (datasetId) => {
    const manifest = datasets.isDatasetId(datasetId) ? await datasets.get(datasetId) : null
    if (!manifest) throw notFound('dataset not found')
    return manifest
  }

  const checkTarget = (target) => {
    if (!TARGETS.includes(target)) throw bad(`target must be one of ${TARGETS.join(', ')}`)
    return target
  }

  // The YAML a job would get, with "<job id>" in place of the id; nothing is written
  async function previewConfig ({ datasetId, target, form }) {
    checkTarget(target)
    const manifest = await findDataset(datasetId)
    return renderConfig({ manifest, target, form: parseTrainingForm(form), jobId: '<job id>', config: await settings() })
  }

  async function create ({ datasetId, target, form }) {
    checkTarget(target)
    const manifest = await findDataset(datasetId)
    const parsed = parseTrainingForm(form)
    const [env, config] = await Promise.all([environment(), settings()])
    if (target === 'local' && !env.local.ready) throw bad(env.local.reason || 'local training is unavailable')
    if (target === 'ssh' && (!env.ssh.available || !config.ssh.host)) throw bad('choose an ssh host first (ssh and scp must be installed)')
    if (target === 'http' && (!config.http.url || !(await secrets.get(TOKEN_SECRET)))) throw bad('set the runner URL and token first')

    const id = newId('job')
    const directory = jobDir(id)
    await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 })
    const yaml = renderConfig({ manifest, target, form: parsed, jobId: id, config })
    await fs.promises.writeFile(path.join(directory, 'config.yml'), yaml, { mode: 0o600 })

    const now = creationTime()
    const job = {
      id,
      state: 'queued',
      target,
      datasetId,
      datasetName: manifest.name,
      format: manifest.format,
      form: parsed,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      endedAt: null,
      pid: null,
      logOffset: 0,
      progress: {},
      tail: [],
      exitCode: null,
      error: null,
      adapterPath: null,
      cancelRequestedAt: null,
      remote: target === 'ssh' ? { host: config.ssh.host, dir: `${config.ssh.remoteDir}/${id}` } : null,
      http: target === 'http' ? { url: config.http.url, remoteId: null, cursor: 0, failures: 0 } : null,
      ollama: null
    }
    await writeJsonAtomic(jobFile(id), job, { mode: 0o600 })
    kick()
    return publicJob(job)
  }

  async function cancel (id) {
    const job = await load(id)
    if (!job) throw notFound('job not found')
    if (TERMINAL.has(job.state)) throw conflict(`a ${job.state} job cannot be cancelled`)
    if (job.state === 'queued') return publicJob(await finish(id, 'cancelled'))
    const marked = await mutate(id, j => ({ ...j, cancelRequestedAt: j.cancelRequestedAt || new Date().toISOString() }))
    if (job.state === 'preparing') {
      preparing.get(id)?.abort()
      return publicJob(marked)
    }
    if (job.target === 'http') {
      await runnerRequest('POST', remoteUrl(job, '/cancel'))
      return publicJob(await finish(id, 'cancelled'))
    }
    killGroup(job.pid, 'SIGTERM')
    if (job.target === 'ssh') {
      const { file, args } = remoteCommandsFor(job).cancel
      const result = await run(file, args, { timeout: 20000 })
      if (!result.ok) log.warn(`⚠️ Fine-tune job ${id}: stopping the remote process failed (${result.code})`)
    }
    log.info(`🛑 Fine-tune job ${id} cancel requested`)
    return publicJob(marked)
  }

  // One pass: follow running jobs, then start the oldest queued job when nothing is active
  const tickOnce = async () => {
    const jobs = await loadAll()
    for (const job of jobs.filter(j => j.state === 'running')) {
      await (job.target === 'http' ? pollHttp(job) : pollProcess(job))
    }
    const after = await loadAll()
    if (after.some(j => j.state === 'running' || j.state === 'preparing')) return
    const next = after.find(j => j.state === 'queued')
    if (next) await startJob(next)
  }

  const tick = () => {
    if (!ticking) ticking = tickOnce().finally(() => { ticking = null })
    return ticking
  }

  const tickQuietly = () => tick().catch(err => log.warn(`⚠️ Fine-tune job poll failed: ${err.message}`))
  const kick = () => { if (timer) setImmediate(tickQuietly) }

  // After a restart: reattach live processes that are ours, finish ones that ended, interrupt the rest
  async function recover () {
    for (const job of await loadAll()) {
      if (job.state === 'preparing') {
        await finish(job.id, 'interrupted', { error: 'the server restarted while the job was being prepared' })
      } else if (job.state === 'running' && job.target !== 'http') {
        const ended = fs.existsSync(path.join(jobDir(job.id), 'exit.json'))
        const ours = !ended && alive(job.pid) && await isOurs(job.pid, job)
        if (ended) await pollProcess(job)
        else if (ours) log.info(`🔁 Fine-tune job ${job.id} reattached (pid ${job.pid})`)
        else await finish(job.id, 'interrupted', { error: 'the training process was gone after a restart' })
      }
    }
  }

  async function start () {
    await recover()
    clearInterval(timer)
    timer = setInterval(tickQuietly, pollMs)
    timer.unref?.()
    kick()
  }

  function stop () {
    clearInterval(timer)
    timer = null
  }

  const list = async () => (await loadAll()).reverse().map(j => publicJob(j, { withTail: false }))
  const get = async (id) => {
    const job = await load(id)
    return job ? publicJob(job) : null
  }

  async function remove (id) {
    const job = await load(id)
    if (!job) throw notFound('job not found')
    if (!TERMINAL.has(job.state)) throw conflict('cancel the job before deleting it')
    await fs.promises.rm(jobDir(id), { recursive: true, force: true })
  }

  const annotate = async (id, fields) => publicJob(await mutate(id, j => ({ ...j, ...fields })))

  return { create, previewConfig, cancel, list, get, remove, annotate, tick, recover, start, stop, jobDir }
}

module.exports = { createJobManager, canTransition, STATES, TOKEN_SECRET }
