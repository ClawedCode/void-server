// data/void-plugin-calendar/events.json: { version, settings: { timeZone }, events: [...] }, read once and kept in
// memory; every change goes through updateJson (one write at a time, atomic, 0600).
const time = require('./time')

const MAX_EVENTS = 5000
const FILE_VERSION = 1

const empty = () => ({ version: FILE_VERSION, settings: { timeZone: time.defaultZone() }, events: [] })
const valid = (data) => data && Array.isArray(data.events) && data.settings && time.isTimeZone(data.settings.timeZone)

function createEventStore ({ file, lib }) {
  let cache = null

  const load = async () => {
    if (!cache) {
      const data = await lib.readJson(file, null)
      cache = valid(data) ? data : empty()
    }
    return cache
  }

  // fn(data) changes data in place and returns what the caller gets back
  const update = async (fn) => {
    let out
    cache = await lib.updateJson(file, empty(), async (current) => {
      const data = valid(current) ? current : empty()
      out = await fn(data)
      return data
    }, { mode: 0o600 })
    return out
  }

  const zone = async () => (await load()).settings.timeZone
  const list = async () => (await load()).events
  const get = async (id) => (await load()).events.find(e => e.id === id) || null

  return { load, update, zone, list, get }
}

module.exports = { createEventStore, MAX_EVENTS }
