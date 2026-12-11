// The self-update state machine behind scripts/update.js. Every outside effect goes through an injected
// runner (git, npm, node, pm2, docker, http), so tests drive it with fakes and a temp git repo.
//
// Steps, in order; a step either finishes and the next one starts, or the run ends:
//   preflight     clean tree, expected branch, remote reachable, fetch, target is not a major or breaking update
//   fast-forward  git merge --ff-only to the fetched target (never a rebase or a merge commit)
//   install       npm ci for root and/or client, only when their lockfiles changed
//   migrate       node scripts/migrate.js (core and plugin data migrations)
//   build         npm run build --prefix client
//   restart       docker compose up -d when docker-compose.yml changed, then pm2 startOrRestart
//   health        /health (and /api/system/health with the owner key) until healthy; one recovery restart
//
// Outcomes: updated, up-to-date (status state "succeeded"), refused (nothing changed; manual update
// required for majors and breaking releases) or failed (the code may have moved: the result carries the
// previous commit and the exact rollback command). Git is never rolled back automatically.
const path = require('path')
const { initialStatus } = require('../../server/lib/update-state')

const APP_NAME = 'void-server'
const COMPOSE_FILE = 'docker-compose.yml'
const MIGRATION_LOCK_HELD = /Another migration run holds/
const BREAKING_HEADING = /^###\s+Breaking(?:\s+Changes?)?\s*$/i
const TAG_MARKER = /^(?:BREAKING(?:[ -]CHANGES?)?\s*:|#+\s*Breaking\b|MANUAL UPDATE\s*:)/im

const DEFAULTS = {
  branch: 'main',
  remote: 'origin',
  port: 4420,
  healthTimeoutMs: 120000,
  healthIntervalMs: 2000,
  migrateRetries: 6,
  migrateRetryMs: 5000,
  compose: true,
  archive: false,
  composeChanged: false,
  trigger: 'cli'
}

// --- pure helpers (exported for tests) ---------------------------------------------------------

const parseVersion = (version) => {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? '').trim())
  return match ? match.slice(1, 4).map(Number) : null
}

// JSON text -> value, or null when it is not valid JSON.
const parseJson = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const normalizeEntry = (line) => line.replace(/^\s*-\s+/, '').replace(/\s+/g, ' ').trim()

/** Bullet lines under every "### Breaking" / "### Breaking Changes" heading of a changelog. */
const breakingFromChangelog = (text) => {
  const entries = []
  let inBreaking = false
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (/^#{1,3}\s/.test(line)) {
      inBreaking = BREAKING_HEADING.test(line)
      continue
    }
    if (inBreaking && /^- /.test(line)) entries.push(normalizeEntry(line))
  }
  return entries
}

/** Bullet lines of a .changelog/ fragment whose section is Breaking Changes. */
const breakingFromFragment = (text) => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(String(text ?? ''))
  if (!match || !/^section:\s*Breaking Changes\s*$/m.test(match[1])) return []
  return match[2].split(/\r?\n/).filter(line => /^- /.test(line)).map(normalizeEntry)
}

/** Breaking entries the target has that the current checkout does not. */
const newBreakingEntries = (currentEntries, targetEntries) => {
  const known = new Set(currentEntries)
  return [...new Set(targetEntries)].filter(entry => !known.has(entry))
}

/**
 * Why the target needs a manual update, or null when it may be installed automatically.
 * tagNotes: [{ tag, message }] of annotated release tags between the current commit and the target.
 */
const assessTarget = ({ fromVersion, toVersion, breaking = [], tagNotes = [] }) => {
  const from = parseVersion(fromVersion)
  const to = parseVersion(toVersion)
  if (!to) return { code: 'unreadable-target', message: `The target's package.json has no readable version (${JSON.stringify(toVersion ?? null)})` }
  if (from && to[0] > from[0]) {
    return { code: 'major-version', message: `v${toVersion} is a major version update from v${fromVersion}; major updates are never installed automatically. Read the release notes and update by hand.` }
  }
  if (breaking.length) {
    const shown = breaking.slice(0, 5).map(entry => `  - ${entry.length > 200 ? `${entry.slice(0, 200)}…` : entry}`).join('\n')
    return { code: 'breaking-change', message: `The update to v${toVersion} lists breaking changes; update by hand after reading them:\n${shown}${breaking.length > 5 ? `\n  (and ${breaking.length - 5} more)` : ''}` }
  }
  const marked = tagNotes.filter(note => TAG_MARKER.test(note.message))
  if (marked.length) {
    return { code: 'breaking-change', message: `Release tag ${marked.map(n => n.tag).join(', ')} is marked as breaking or as needing a manual update; read its notes (git tag -n99 ${marked[0].tag}) and update by hand.` }
  }
  return null
}

/**
 * Which installs to run. A side (root, client) installs when its lockfile changed, when it has no
 * lockfile and its package.json changed, or when its node_modules is missing. Archive installs always do.
 */
const installPlan = ({
  changed = [], rootHasModules = true, clientHasModules = true, rootHasLock = true, clientHasLock = true, archive = false
}) => {
  const needs = (prefix, hasModules, hasLock) => archive || !hasModules ||
    changed.includes(`${prefix}package-lock.json`) || (!hasLock && changed.includes(`${prefix}package.json`))
  return { root: needs('', rootHasModules, rootHasLock), client: needs('client/', clientHasModules, clientHasLock) }
}

/** The commands that put the previous commit back. */
const rollbackFor = ({ fromCommit, plan = {}, rootCommand = 'ci', clientCommand = 'ci' }) => {
  const commands = [`git reset --hard ${fromCommit}`]
  if (plan.root) commands.push(`npm ${rootCommand}`)
  if (plan.client) commands.push(`npm ${clientCommand} --prefix client`)
  commands.push('npm run build --prefix client', `pm2 restart ${APP_NAME}`)
  return {
    commit: fromCommit,
    commands,
    command: commands.join(' && '),
    note: 'Data migrations this update applied are not undone. If the previous version cannot read the migrated data, restore a snapshot from before the update (Memories > Maintenance > Snapshots).'
  }
}

// The most useful line of a failed command's output: the first "❌" line, else the last non-empty one.
const errorLine = (result) => {
  const lines = `${result.stdout || ''}\n${result.stderr || ''}`.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  const marked = lines.find(line => line.includes('❌'))
  if (marked) return marked.replace(/^❌\s*/, '')
  return lines[lines.length - 1] || `exit code ${result.code}`
}

const short = (commit) => (commit ? commit.slice(0, 7) : 'unknown')

// --- the state machine -------------------------------------------------------------------------

function createUpdater(deps) {
  const {
    root, git, npm, node, pm2, docker, http, exists, readFile,
    sleep, now = Date.now, log = () => {}, state, pid = process.pid
  } = deps
  const options = { ...DEFAULTS, ...deps.options }
  const base = `http://127.0.0.1:${options.port}`
  const iso = () => new Date(now()).toISOString()

  const status = initialStatus({ id: options.id, trigger: options.trigger, pid, now })
  status.branch = options.archive ? null : options.branch
  status.remote = options.archive ? null : options.remote
  const ctx = { plan: { root: false, client: false }, changed: [], baseline: null, rootCommand: 'ci', clientCommand: 'ci' }

  const step = (id) => status.steps.find(s => s.id === id)
  const save = () => state.writeStatus(status)

  const begin = (id) => {
    const s = step(id)
    s.state = 'running'
    s.startedAt = iso()
    status.currentStep = id
    log(`▶ ${s.label}`)
    return save()
  }

  const complete = (id, detail = null, stepState = 'done') => {
    const s = step(id)
    s.state = stepState
    s.finishedAt = iso()
    s.detail = detail
    if (detail) log(`${stepState === 'skipped' ? '⏭️' : '✅'} ${s.label}: ${detail}`)
    return save()
  }

  const warn = (message) => {
    status.warnings.push(message)
    log(`⚠️ ${message}`)
  }

  // Ends the run. outcome: updated | up-to-date | refused | failed.
  const finish = async (outcome, { code = outcome, message, failedStep = null, manualUpdateRequired = false, rollback = null } = {}) => {
    if (failedStep) {
      const s = step(failedStep)
      s.state = 'failed'
      s.finishedAt = iso()
      s.detail = message
    }
    for (const s of status.steps) {
      if (s.state === 'pending' || s.state === 'running') s.state = 'skipped'
    }
    status.state = outcome === 'updated' || outcome === 'up-to-date' ? 'succeeded' : outcome
    status.finishedAt = iso()
    status.result = { outcome, code, message, manualUpdateRequired, rollback }
    log(`${status.state === 'succeeded' ? '✅' : '❌'} ${message}`)
    if (manualUpdateRequired) log('⚠️ Manual update required')
    if (rollback) {
      log(`↩️ Previous commit: ${rollback.commit}`)
      log(`↩️ To roll back: ${rollback.command}`)
      log(`   ${rollback.note}`)
    }
    await save()
    return status
  }

  const refuse = (code, message, extra = {}) => finish('refused', { code, message, failedStep: 'preflight', ...extra })

  const rollback = () => (status.from?.commit
    ? rollbackFor({ fromCommit: status.from.commit, plan: ctx.plan, rootCommand: ctx.rootCommand, clientCommand: ctx.clientCommand })
    : null)

  const fail = (stepId, code, message) => finish('failed', { code, message, failedStep: stepId, rollback: rollback() })

  // --- git helpers ---

  const gitOut = async (args) => {
    const result = await git(args, { quiet: true })
    return result.code === 0 ? result.stdout.trim() : null
  }

  const showFile = (ref, file) => git(['show', `${ref}:${file}`], { quiet: true })
    .then(result => (result.code === 0 ? result.stdout : null))

  const breakingAt = async (ref) => {
    const entries = breakingFromChangelog(await showFile(ref, 'CHANGELOG.md'))
    const listing = await gitOut(['ls-tree', '--name-only', ref, '.changelog/'])
    const fragments = (listing || '').split('\n').filter(name => name.endsWith('.md') && !name.endsWith('/README.md'))
    for (const name of fragments) entries.push(...breakingFromFragment(await showFile(ref, name)))
    return entries
  }

  // Annotated tags reachable from the target but not from HEAD, with their messages.
  const tagNotesBetween = async (target) => {
    const out = await gitOut(['for-each-ref', '--merged', target, '--no-merged', 'HEAD',
      '--format=%(objecttype)%00%(refname:short)%00%(contents)%00%00', 'refs/tags'])
    return (out || '').split('\0\0').map(record => record.replace(/^\n/, '').split('\0'))
      .filter(([type, tag]) => type === 'tag' && tag)
      .map(([, tag, message = '']) => ({ tag, message }))
  }

  const versionAt = async (ref) => parseJson(await showFile(ref, 'package.json'))?.version ?? null

  // --- health ---

  const ownerKey = () => {
    if (options.ownerKey !== undefined) return options.ownerKey
    const text = readFile(path.join(deps.dataDir, '.owner-key'))
    return text ? text.trim() : null
  }

  const systemHealth = async () => {
    const key = ownerKey()
    if (!key) return null
    const res = await http(`${base}/api/system/health`, { headers: { authorization: `Bearer ${key}` }, timeoutMs: 10000 })
    return res && res.status === 200 && Array.isArray(res.body?.subsystems) ? res.body : null
  }

  const captureBaseline = async () => {
    const report = await systemHealth()
    ctx.baseline = report ? Object.fromEntries(report.subsystems.map(s => [s.id, s.status])) : null
  }

  const probe = async () => {
    const res = await http(`${base}/health`, { timeoutMs: 3000 })
    if (!res) return { ok: false, reason: `${base}/health did not answer` }
    if (res.status !== 200 || !res.body) return { ok: false, reason: `/health answered HTTP ${res.status}` }
    if (res.body.status !== 'ok') {
      return { ok: false, reason: `/health reports "${res.body.status}"${res.body.status === 'degraded' ? ' (startup migrations failed; see the server log)' : ''}` }
    }
    const expected = status.to?.version
    if (expected && res.body.version !== expected) return { ok: false, reason: `/health reports v${res.body.version}, expected v${expected}` }

    const report = await systemHealth()
    if (!report) return { ok: true }
    const commit = report.version?.commit
    if (status.to?.commit && commit && commit !== status.to.commit) {
      return { ok: false, reason: `the running server is on ${short(commit)}, expected ${short(status.to.commit)}` }
    }
    // Without a baseline (the server was down before the update) only /health decides.
    const regressions = ctx.baseline ? report.subsystems.filter(s => s.status === 'fail' && ctx.baseline[s.id] !== 'fail') : []
    if (regressions.length) {
      return { ok: false, reason: `failing since the update: ${regressions.map(s => `${s.label || s.id} (${s.message})`).join('; ')}` }
    }
    return { ok: true }
  }

  const waitHealthy = async () => {
    const deadline = now() + options.healthTimeoutMs
    let last = await probe()
    while (!last.ok && now() < deadline) {
      await sleep(options.healthIntervalMs)
      last = await probe()
    }
    return last
  }

  // --- steps ---

  const preflight = async () => {
    await begin('preflight')
    if (options.archive) {
      status.from = { version: options.fromVersion ?? null, commit: null }
      status.to = { version: parseJson(readFile(path.join(root, 'package.json')))?.version ?? null, commit: null }
      await complete('preflight', 'Release archive already unpacked by the update script', 'skipped')
      return null
    }

    if ((await gitOut(['rev-parse', '--is-inside-work-tree'])) !== 'true') {
      return refuse('not-a-git-checkout', `${root} is not a git checkout; use the update script (update.sh / update.ps1) for archive installs`)
    }

    const dirty = await git(['status', '--porcelain=v1', '--untracked-files=normal'], { quiet: true })
    if (dirty.code !== 0) return refuse('git-status-failed', `git status failed: ${errorLine(dirty)}`)
    const changes = dirty.stdout.split('\n').filter(Boolean)
    if (changes.length) {
      const shown = changes.slice(0, 10).map(line => `  ${line}`).join('\n')
      return refuse('dirty-tree', `The working tree has local changes; commit, move or discard them first (nothing is stashed automatically):\n${shown}${changes.length > 10 ? `\n  (and ${changes.length - 10} more)` : ''}`)
    }

    const branch = await gitOut(['symbolic-ref', '--quiet', '--short', 'HEAD'])
    if (!branch) return refuse('detached-head', `HEAD is detached; check out ${options.branch} first (git checkout ${options.branch})`)
    if (branch !== options.branch) {
      return refuse('wrong-branch', `On branch ${branch}, but updates follow ${options.branch}; check out ${options.branch} or set VOID_UPDATE_BRANCH=${branch}`)
    }

    const fromCommit = await gitOut(['rev-parse', 'HEAD'])
    status.from = { version: await versionAt('HEAD'), commit: fromCommit }
    await save()

    const reach = await git(['ls-remote', '--exit-code', options.remote, `refs/heads/${options.branch}`], { quiet: true })
    if (reach.code === 2) return refuse('branch-not-on-remote', `Remote ${options.remote} has no branch ${options.branch}`)
    if (reach.code !== 0) return refuse('remote-unreachable', `Cannot reach remote ${options.remote}: ${errorLine(reach)}`)

    const fetched = await git(['fetch', '--tags', options.remote])
    if (fetched.code !== 0) return refuse('fetch-failed', `git fetch failed: ${errorLine(fetched)}`)

    const target = `${options.remote}/${options.branch}`
    const toCommit = await gitOut(['rev-parse', '--verify', `${target}^{commit}`])
    if (!toCommit) return refuse('no-target', `${target} does not exist after fetching`)
    status.to = { version: await versionAt(toCommit), commit: toCommit }
    await save()

    const containsTarget = toCommit === fromCommit ||
      (await git(['merge-base', '--is-ancestor', toCommit, 'HEAD'], { quiet: true })).code === 0
    if (containsTarget) {
      await complete('preflight', `Already up to date with ${target}`)
      return finish('up-to-date', { message: `Already up to date with ${target} (v${status.from.version}, ${short(fromCommit)})` })
    }

    const manual = assessTarget({
      fromVersion: status.from.version,
      toVersion: status.to.version,
      breaking: newBreakingEntries(await breakingAt('HEAD'), await breakingAt(toCommit)),
      tagNotes: await tagNotesBetween(toCommit)
    })
    if (manual) return refuse(manual.code, manual.message, { manualUpdateRequired: true })

    await captureBaseline()
    await complete('preflight', `v${status.from.version} (${short(fromCommit)}) -> v${status.to.version} (${short(toCommit)})`)
    return null
  }

  const fastForward = async () => {
    if (options.archive) {
      await complete('fast-forward', 'Not a git checkout', 'skipped')
      return null
    }
    await begin('fast-forward')
    const { commit: fromCommit } = status.from
    const { commit: toCommit } = status.to
    const ancestor = await git(['merge-base', '--is-ancestor', 'HEAD', toCommit], { quiet: true })
    const notFastForward = `${options.branch} has commits that ${options.remote}/${options.branch} does not; it cannot be fast-forwarded. Nothing was changed.`
    if (ancestor.code === 1) return finish('refused', { code: 'not-fast-forward', message: notFastForward, failedStep: 'fast-forward' })
    if (ancestor.code !== 0) return finish('refused', { code: 'not-fast-forward', message: `git merge-base failed: ${errorLine(ancestor)}`, failedStep: 'fast-forward' })

    const merged = await git(['merge', '--ff-only', toCommit])
    const head = await gitOut(['rev-parse', 'HEAD'])
    if (merged.code !== 0 || head !== toCommit) {
      if (head === fromCommit) {
        return finish('refused', { code: 'not-fast-forward', message: `git merge --ff-only failed: ${errorLine(merged)}. Nothing was changed.`, failedStep: 'fast-forward' })
      }
      return fail('fast-forward', 'merge-failed', `git merge --ff-only failed part way: ${errorLine(merged)}`)
    }

    const diff = await gitOut(['diff', '--name-only', fromCommit, toCommit])
    ctx.changed = (diff || '').split('\n').filter(Boolean)
    await complete('fast-forward', `${short(fromCommit)} -> ${short(toCommit)}, ${ctx.changed.length} file(s) changed`)
    return null
  }

  const install = async () => {
    await begin('install')
    const rootHasLock = exists(path.join(root, 'package-lock.json'))
    const clientHasLock = exists(path.join(root, 'client', 'package-lock.json'))
    ctx.plan = installPlan({
      changed: ctx.changed,
      rootHasModules: exists(path.join(root, 'node_modules')),
      clientHasModules: exists(path.join(root, 'client', 'node_modules')),
      rootHasLock,
      clientHasLock,
      archive: options.archive
    })
    ctx.rootCommand = rootHasLock ? 'ci' : 'install'
    ctx.clientCommand = clientHasLock ? 'ci' : 'install'
    if (!ctx.plan.root && !ctx.plan.client) {
      await complete('install', 'Lockfiles unchanged', 'skipped')
      return null
    }
    const ran = []
    if (ctx.plan.root) {
      const result = await npm([ctx.rootCommand])
      if (result.code !== 0) return fail('install', 'install-failed', `npm ${ctx.rootCommand} failed: ${errorLine(result)}`)
      ran.push(`npm ${ctx.rootCommand}`)
    }
    if (ctx.plan.client) {
      const result = await npm([ctx.clientCommand, '--prefix', 'client'])
      if (result.code !== 0) return fail('install', 'install-failed', `npm ${ctx.clientCommand} --prefix client failed: ${errorLine(result)}`)
      ran.push(`npm ${ctx.clientCommand} --prefix client`)
    }
    await complete('install', ran.join(', '))
    return null
  }

  const migrate = async () => {
    await begin('migrate')
    for (let attempt = 0; ; attempt++) {
      const result = await node(['scripts/migrate.js'])
      if (result.code === 0) {
        await complete('migrate', 'Migrations applied (or none pending)')
        return null
      }
      if (MIGRATION_LOCK_HELD.test(`${result.stdout}\n${result.stderr}`) && attempt < options.migrateRetries) {
        log(`⏳ Another process is migrating (the server may be restarting); retrying in ${Math.round(options.migrateRetryMs / 1000)} s`)
        await sleep(options.migrateRetryMs)
        continue
      }
      return fail('migrate', 'migration-failed', `Data migrations failed, so the update stopped before building and restarting: ${errorLine(result)}. Fix the cause and run "npm run migrations", or roll back.`)
    }
  }

  const build = async () => {
    await begin('build')
    const result = await npm(['run', 'build', '--prefix', 'client'])
    if (result.code !== 0) return fail('build', 'build-failed', `Client build failed: ${errorLine(result)}`)
    await complete('build', 'Client built')
    return null
  }

  const restart = async () => {
    await begin('restart')
    const composeChanged = options.archive ? options.composeChanged : ctx.changed.includes(COMPOSE_FILE)
    const notes = []
    if (composeChanged && options.compose) {
      log(`🐳 ${COMPOSE_FILE} changed: applying it with docker compose up -d`)
      const result = await docker(['compose', 'up', '-d'])
      if (result.code === 0) notes.push(`${COMPOSE_FILE} changed: containers updated`)
      else warn(`${COMPOSE_FILE} changed but "docker compose up -d" failed (${errorLine(result)}); run it by hand`)
    } else if (composeChanged) {
      warn(`${COMPOSE_FILE} changed; run "docker compose up -d" to apply it`)
    }
    const result = await pm2(['startOrRestart', 'ecosystem.config.js'])
    if (result.code !== 0) warn(`pm2 startOrRestart exited with ${result.code}: ${errorLine(result)}`)
    notes.push(`pm2 startOrRestart ${result.code === 0 ? 'ok' : `exit ${result.code}`}`)
    await complete('restart', notes.join('; '))
    return null
  }

  const health = async () => {
    await begin('health')
    const first = await waitHealthy()
    if (first.ok) {
      await complete('health', 'Healthy')
      return null
    }
    warn(`Not healthy after the restart (${first.reason}); restarting once more`)
    const again = await pm2(['restart', APP_NAME])
    if (again.code !== 0) warn(`pm2 restart ${APP_NAME} exited with ${again.code}: ${errorLine(again)}`)
    const second = await waitHealthy()
    if (second.ok) {
      await complete('health', 'Healthy after one recovery restart')
      return null
    }
    return fail('health', 'unhealthy', `void-server is not healthy after the update and one recovery restart: ${second.reason}. Check "pm2 logs ${APP_NAME}". Git was not rolled back.`)
  }

  const run = async () => {
    status.state = 'running'
    log(`🔄 Update ${status.id} started (${options.archive ? 'release archive' : `${options.remote}/${options.branch}`})`)
    await save()
    for (const stepFn of [preflight, fastForward, install, migrate, build, restart, health]) {
      const ended = await stepFn()
      if (ended) return ended
    }
    const from = status.from?.version ? `v${status.from.version}` : 'the previous version'
    const commits = status.from?.commit ? ` (${short(status.from.commit)} -> ${short(status.to.commit)})` : ''
    return finish('updated', { message: `Updated ${from} -> v${status.to?.version}${commits}` })
  }

  // For a crash outside the steps: records it so the status never stays "running".
  const crash = (err) => finish('failed', { code: 'crashed', message: `The updater crashed: ${err?.stack || err}`, failedStep: status.currentStep || 'preflight', rollback: rollback() })

  return { run, crash, status }
}

module.exports = {
  createUpdater,
  parseVersion,
  breakingFromChangelog,
  breakingFromFragment,
  newBreakingEntries,
  assessTarget,
  installPlan,
  rollbackFor,
  errorLine
}
