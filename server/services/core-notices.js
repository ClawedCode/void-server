// Notices the core sends to the notification center. Producers call coreNotice(kind, details) in one
// line; the wording, priority, link and dedupe key of each kind live here. coreNotice never rejects
// (a failure is logged), so a producer can fire it without awaiting.
const { getNotifications } = require('./notifications')

const firstLine = (text) => String(text || 'Unknown error').split('\n')[0]

// kind -> details -> notify() input. onceKey: announced at most once per server process.
const NOTICES = {
  'backup-failed': ({ error }) => ({
    title: 'Neo4j backup failed',
    body: firstLine(error),
    priority: 'high',
    source: 'core:backup',
    dedupKey: 'backup-failed',
    link: '/memories/maintenance'
  }),
  'snapshot-failed': ({ error, scheduled }) => ({
    title: scheduled ? 'Scheduled backup failed' : 'Snapshot failed',
    body: firstLine(error),
    priority: 'high',
    source: 'core:backup',
    dedupKey: 'snapshot-failed',
    link: scheduled ? '/settings/jobs' : '/memories/maintenance'
  }),
  'peer-trust': ({ serverId, endpoint, trustLevel }) => ({
    title: 'Federation peer awaiting trust',
    body: `${serverId} (${endpoint}) joined as ${trustLevel}. Verify, trust or block it on the Federation page.`,
    priority: 'normal',
    source: 'core:federation',
    dedupKey: 'peer-trust',
    link: '/federation?tab=network'
  }),
  'peer-key-change': ({ serverId, endpoint, accepted }) => ({
    title: 'Federation peer reported with a different key',
    body: accepted
      ? `${serverId} (${endpoint}) now has a new public key and its trust was reset. Verify or trust it again on the Federation page.`
      : `${serverId} was reported with a different public key (${endpoint}) and the report was ignored. If the peer really changed its key, remove it and add it again.`,
    priority: 'high',
    source: 'core:federation',
    dedupKey: `peer-key-change:${serverId}`,
    link: '/federation?tab=network'
  }),
  'peer-id-mismatch': ({ serverId, stored, kept }) => ({
    title: 'Federation peer with a server ID its key does not give',
    body: kept
      ? `${serverId} is a protected bootstrap node, but its server ID does not fit its public key. It was kept; check its key on the Federation page.`
      : stored
        ? `${serverId} was held with a server ID its public key does not give, so it is no longer a peer here. A void-server's ID is derived from its key; a real peer is found again under its own ID.`
        : `${serverId} was reported with a server ID its public key does not give, and the report was ignored. A void-server's ID is derived from its key, so this server is not who it says it is.`,
    priority: 'high',
    source: 'core:federation',
    dedupKey: `peer-id-mismatch:${serverId}`,
    link: '/federation?tab=network'
  }),
  'plugin-update': ({ name, currentVersion, latestVersion }) => ({
    title: 'Plugin update available',
    body: `${name} ${currentVersion} → ${latestVersion}`,
    priority: 'low',
    source: 'core:plugins',
    dedupKey: `plugin-update:${name}`,
    link: '/plugins',
    onceKey: `plugin-update:${name}@${latestVersion}`
  }),
  'rebuild-done': () => ({
    title: 'Client rebuild finished',
    body: 'Reload the page to load the new bundle.',
    priority: 'low',
    source: 'core:client',
    dedupKey: 'rebuild-done'
  }),
  'rebuild-failed': ({ error }) => ({
    title: 'Client rebuild failed',
    body: firstLine(error),
    priority: 'high',
    source: 'core:client',
    dedupKey: 'rebuild-failed',
    link: '/logs'
  }),
  'incident-opened': ({ id, source, errorClass, message }) => ({
    title: `Incident opened: ${source}`,
    body: `${errorClass}: ${message}`,
    priority: 'high',
    source: 'core:incidents',
    dedupKey: `incident:${id}`,
    link: '/logs?tab=incidents'
  })
}

let store = null
const announced = new Set()

// Swaps the store notices go to (tests); returns the previous one.
const setNoticeStore = (next) => {
  const previous = store
  store = next
  return previous
}

const coreNotice = (kind, details = {}) => Promise.resolve().then(() => {
  const build = NOTICES[kind]
  if (!build) throw new Error(`unknown notice kind "${kind}"`)
  const { onceKey, ...input } = build(details)
  if (onceKey && announced.has(onceKey)) return null
  if (onceKey) announced.add(onceKey)
  return (store || getNotifications()).notify(input)
}).catch((err) => {
  console.log(`⚠️ Notification (${kind}) not saved: ${err.message}`)
  return null
})

module.exports = { coreNotice, setNoticeStore, NOTICES }
