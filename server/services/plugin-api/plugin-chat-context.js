/**
 * The `chatContext` plugin capability (ctx.services.chatContext): a plugin offers short text that chat adds to
 * the prompt, as plugin-provided untrusted data (server/services/plugin-context.js builds and bounds it).
 *
 *   register({ id, description, maxTokens, provide })   -> the provider id
 *   unregister(id), list()
 *
 * provide({ message, chat: { id, space }, maxTokens, signal }) runs on every chat turn the owner allows it on and
 * resolves to a string, { text } or null (nothing to add). It has the turn's time limit (Settings: 1.5 s by
 * default); `signal` aborts when that passes. A plugin may register 3 providers; maxTokens is 1-1000 (default
 * 200). Providers go away when the plugin is disabled, uninstalled or reloaded.
 *
 * A provider of an in-tree plugin runs unless the owner turns its plugin off on the Plugins page (Connections);
 * one of a user-installed plugin runs only once the owner turns it on, since it sees every chat message.
 */
const { HttpError } = require('../../lib/http-error')

const PROVIDER_ID = /^[a-z][a-z0-9-]{0,39}$/
const MAX_PROVIDERS = 3
const MAX_DESCRIPTION = 200
const DEFAULT_MAX_TOKENS = 200
const MAX_TOKENS = 1000

function createChatContextRegistry () {
  // plugin name -> { inTree, providers: Map(id -> provider) }
  const plugins = new Map()
  // "<plugin>/<id>" -> the provider's last run { status, tokens, durationMs, error, at }
  const lastRuns = new Map()

  const forPlugin = (pluginName, { inTree = false } = {}) => {
    const entry = { inTree, providers: new Map() }
    plugins.set(pluginName, entry)
    return {
      register: ({ id, description, maxTokens = DEFAULT_MAX_TOKENS, provide } = {}) => {
        if (typeof id !== 'string' || !PROVIDER_ID.test(id)) throw new HttpError(400, 'chatContext.register: id must be 1-40 lower-case letters, digits or -, starting with a letter')
        if (typeof description !== 'string' || !description.trim() || description.length > MAX_DESCRIPTION) {
          throw new HttpError(400, `chatContext.register: description must be 1-${MAX_DESCRIPTION} characters (the owner reads it)`)
        }
        if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > MAX_TOKENS) throw new HttpError(400, `chatContext.register: maxTokens must be a whole number from 1 to ${MAX_TOKENS}`)
        if (typeof provide !== 'function') throw new HttpError(400, 'chatContext.register needs a provide function')
        if (!entry.providers.has(id) && entry.providers.size >= MAX_PROVIDERS) throw new HttpError(400, `chatContext.register: at most ${MAX_PROVIDERS} providers per plugin`)
        entry.providers.set(id, { id, description: description.trim(), maxTokens, provide })
        return id
      },
      unregister: (id) => entry.providers.delete(id),
      list: () => [...entry.providers.values()].map(({ provide, ...p }) => p)
    }
  }

  // Only the entry made by the plugin's latest load counts: a reload replaces it
  const unregisterPlugin = (pluginName) => plugins.delete(pluginName)

  const clear = () => plugins.clear()

  /** Every registered provider: { plugin, inTree, id, description, maxTokens, provide } */
  const providers = () => [...plugins.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([plugin, { inTree, providers: list }]) => [...list.values()].map(p => ({ plugin, inTree, ...p })))

  const recordRun = (plugin, id, run) => lastRuns.set(`${plugin}/${id}`, run)
  const lastRun = (plugin, id) => lastRuns.get(`${plugin}/${id}`) || null

  return { forPlugin, unregisterPlugin, clear, providers, recordRun, lastRun }
}

let shared = null
/** The server's one chat context registry */
const getChatContextRegistry = () => (shared ??= createChatContextRegistry())

module.exports = { createChatContextRegistry, getChatContextRegistry }
