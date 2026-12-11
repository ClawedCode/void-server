// Stored play-through runs: balance/<runId>.json, newest MAX_RUNS kept. A run is the play-through result
// plus its id, creation time and the world it ran on.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { HttpError, assertSafeId, readJson, writeJsonAtomic } = require('../lib/json-store')

const fsp = fs.promises
const MAX_RUNS = 200
const RUN_FILE = /^run_\d+_[0-9a-f]{6}\.json$/

// A run without its move log, for lists and comparisons
const summaryOf = ({ moveLog, ...summary }) => summary

const createBalanceStore = ({ dir, lib, now = Date.now }) => {
  const fileOf = (id) => lib.resolveInside(dir, `${assertSafeId(id, 'run id')}.json`)

  // Run files, oldest first (ids start with their creation time)
  const files = async () => (await fsp.readdir(dir).catch(err => (err.code === 'ENOENT' ? [] : Promise.reject(err))))
    .filter(name => RUN_FILE.test(name))
    .sort((a, b) => Number(a.split('_')[1]) - Number(b.split('_')[1]) || a.localeCompare(b))

  const get = async (id) => {
    const run = await readJson(fileOf(id), null)
    if (!run) throw new HttpError(404, `Run not found: ${id}`)
    return run
  }

  const save = async (result, world) => {
    const at = now()
    const run = { id: `run_${at}_${crypto.randomBytes(3).toString('hex')}`, createdAt: new Date(at).toISOString(), world, ...result }
    await writeJsonAtomic(fileOf(run.id), run)
    const all = await files()
    await Promise.all(all.slice(0, Math.max(0, all.length - MAX_RUNS)).map(name => fsp.rm(path.join(dir, name), { force: true })))
    return run
  }

  // Newest first, without move logs
  const list = async () => {
    const runs = await Promise.all((await files()).reverse().map(name => readJson(path.join(dir, name), null)))
    return runs.filter(Boolean).map(summaryOf)
  }

  const remove = async (id) => {
    await get(id)
    await fsp.rm(fileOf(id), { force: true })
  }

  return { save, get, list, remove }
}

module.exports = { createBalanceStore, summaryOf }
