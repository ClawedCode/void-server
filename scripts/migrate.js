#!/usr/bin/env node
/**
 * Runs the numbered data migrations outside the server: core migrations (scripts/migrations/)
 * first, then those of each enabled plugin that ships a migrations/ directory. Uses VOID_DATA_DIR
 * like the server. The server runs `--core` itself at startup; plugin migrations also run when
 * their plugin loads. Migrations see the install directory as ctx.appDir (where pre-v0.8 data
 * lived); VOID_MIGRATIONS_APP_DIR overrides it, so a test boot never moves files out of a checkout.
 *
 * Usage: npm run migrations [-- --status | --dry-run] [-- --core]
 */
const fs = require('fs')
const path = require('path')
const { runMigrations, getMigrationStatus } = require('../server/lib/migrations')

const ROOT = path.join(__dirname, '..')
const FLAGS = ['--status', '--dry-run', '--core', '--help']
const USAGE = [
  'Usage: npm run migrations [-- <flags>]',
  '  (no flags)  apply pending core and plugin migrations',
  '  --status    list applied and pending migrations',
  '  --dry-run   list what would run, change nothing',
  '  --core      core migrations only (skip plugins)',
  '  --help      show this help'
].join('\n')

const readPluginConfig = (appDir) => {
  const file = path.join(appDir, 'config', 'plugins.json')
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
}

const defaultOptions = () => {
  const { DATA_DIR } = require('../server/utils/data-dir')
  return {
    dataDir: DATA_DIR,
    appDir: process.env.VOID_MIGRATIONS_APP_DIR ? path.resolve(process.env.VOID_MIGRATIONS_APP_DIR) : ROOT,
    coreDir: path.join(__dirname, 'migrations'),
    pluginDirs: [path.join(ROOT, 'plugins'), path.join(DATA_DIR, 'plugins')],
    pluginConfig: readPluginConfig(ROOT),
    appVersion: JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version,
    log: { info: console.log, warn: console.warn, error: console.error }
  }
}

// One runMigrations/getMigrationStatus option set per namespace: core first, then plugins.
const migrationSets = ({ dataDir, appDir, coreDir, pluginDirs, pluginConfig }, coreOnly) => {
  const core = { dir: coreDir, dataDir, namespace: 'core', context: { appDir } }
  if (coreOnly) return [core]
  const { findMigratablePlugins, pluginMigrationOptions } = require('../server/plugin-loader')
  const plugins = findMigratablePlugins({ pluginDirs, pluginConfig })
    .map(plugin => pluginMigrationOptions({ ...plugin, dataRoot: dataDir }))
  return [core, ...plugins]
}

const printStatus = async (sets, log) => {
  for (const set of sets) {
    const { namespace, applied, pending } = await getMigrationStatus(set)
    log.info(`📋 ${namespace}: ${applied.length} applied, ${pending.length} pending`)
    applied.forEach(e => log.info(`  ✅ ${e.id} (applied ${e.appliedAt}, app ${e.appVersion ?? 'unknown'})`))
    pending.forEach(m => log.info(`  ⏳ ${m.id} - ${m.description}`))
  }
}

// Runs each set in turn and stops at the first one that fails.
const runAll = async (sets, { appVersion, log, dryRun }) => {
  let applied = 0
  let pending = 0
  for (const set of sets) {
    const result = await runMigrations({ ...set, appVersion, log, dryRun })
    applied += result.applied.length
    pending += result.pending.length
  }
  if (dryRun) log.info(`📋 Dry run: ${pending} migration(s) would run`)
  else if (applied) log.info(`✅ Applied ${applied} migration(s)`)
  else log.info('✅ Migrations up to date')
}

/** Resolves the exit code: 0 ok, 1 a migration or the migration set failed, 2 bad arguments. */
const main = async (argv, options = defaultOptions()) => {
  const { log } = options
  const unknown = argv.filter(arg => !FLAGS.includes(arg))
  if (argv.includes('--help')) {
    log.info(USAGE)
    return 0
  }
  if (unknown.length || (argv.includes('--status') && argv.includes('--dry-run'))) {
    log.error(unknown.length ? `Unknown option: ${unknown.join(' ')}` : '--status and --dry-run cannot be combined')
    log.error(USAGE)
    return 2
  }

  const work = async () => {
    const sets = migrationSets(options, argv.includes('--core'))
    if (argv.includes('--status')) return printStatus(sets, log)
    return runAll(sets, { appVersion: options.appVersion, log, dryRun: argv.includes('--dry-run') })
  }
  return work().then(() => 0, (err) => {
    log.error(`❌ ${err.message}`)
    return 1
  })
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code })
}

module.exports = { main, defaultOptions }
