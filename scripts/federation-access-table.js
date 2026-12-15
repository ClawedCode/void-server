#!/usr/bin/env node
// The route access table of docs/FEDERATION.md (Access Control), built from the federation router itself:
// each route of server/routes/federation and the gates it passes, read from the markers the gate
// factories leave on their middleware (federationAllowPaths, federationRole, federationTrustLevels,
// tokenFeature, dhtModeOnly, adminUnlessBodyField). A unit test fails when the doc and the router differ.
//
// Usage:
//   node scripts/federation-access-table.js           print the table
//   node scripts/federation-access-table.js --write   replace the table in docs/FEDERATION.md
//   node scripts/federation-access-table.js --check   exit 1 when docs/FEDERATION.md is out of date
const fs = require('fs')
const os = require('os')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const DOC_PATH = path.join(ROOT, 'docs', 'FEDERATION.md')
const MOUNT = '/api/federation'
const START = '<!-- federation-access-table: made by scripts/federation-access-table.js --write; do not edit by hand -->'
const END = '<!-- /federation-access-table -->'

const tierOf = (feature) => {
  const { tiers, features } = require('../server/services/federation/token-gate-service').getConfig()
  const tier = features[feature]
  return `${tier} (${tiers[tier].toLocaleString('en-US')} $CLAWED)`
}

// Who may call a route with FEDERATION_AUTH_MODE off, from the gates it passes
const accessOf = (route) => {
  const handles = route.middleware.map(m => m.handle)
  const auth = handles.find(h => h.federationAllowPaths)
  if (auth.federationAllowPaths.has(route.path.slice(MOUNT.length))) return 'Anyone, in every auth mode'

  const admin = handles.some(h => h.federationRole === 'admin')
  const levels = handles.find(h => h.federationTrustLevels)?.federationTrustLevels
  const feature = handles.find(h => h.tokenFeature)?.tokenFeature
  const unlessField = handles.find(h => h.adminUnlessBodyField)?.adminUnlessBodyField

  const { requireOwner } = require('../server/middleware/require-owner')
  let who = 'Anyone'
  if (handles.includes(requireOwner)) who = 'Owner (owner key or owner sign-in)'
  else if (admin && feature) who = `Admin, then a wallet proof at ${tierOf(feature)}`
  else if (admin) who = 'Admin'
  else if (feature) who = `A wallet proof at ${tierOf(feature)}`
  else if (levels) who = `Admin, or a peer at ${levels.map(l => `\`${l}\``).join(' or ')} with a request proof`
  else if (unlessField) who = `Admin, or a peer's signed announcement (a body with \`${unlessField}\`)`

  return handles.some(h => h.dhtModeOnly) ? `${who}; DHT mode only` : who
}

// [{ method, path, access }] for every route of the federation router, in the order it is registered
const accessRows = () => {
  const express = require('express')
  const { walkRoutes } = require('../server/lib/route-walker')
  const app = express()
  app.use(MOUNT, require('../server/routes/federation'))
  return walkRoutes(app).map(route => ({ method: route.method, path: route.path.slice(MOUNT.length), access: accessOf(route) }))
}

const accessTable = () => [
  '| Method | Route | Who may call (`FEDERATION_AUTH_MODE` off) |',
  '|--------|-------|--------------------------------------------|',
  ...accessRows().map(({ method, path: route, access }) => `| ${method} | \`${route}\` | ${access} |`)
].join('\n')

// The doc with its table replaced by `table`; throws when the markers are missing
const withTable = (doc, table) => {
  const start = doc.indexOf(START)
  const end = doc.indexOf(END)
  if (start < 0 || end < start) throw new Error(`${path.relative(ROOT, DOC_PATH)} has no ${START} ... ${END} block`)
  return `${doc.slice(0, start + START.length)}\n${table}\n${doc.slice(end)}`
}

const main = () => {
  // Loading the router loads the federation services: keep them away from real data and services
  const { OFFLINE } = require('./test-unit')
  Object.assign(process.env, OFFLINE)
  process.env.VOID_DATA_DIR ||= path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'federation-access-')), 'data')
  console.log = () => {} // services log as they load; only the table goes to stdout
  const table = accessTable()

  const mode = process.argv[2]
  if (!mode) return process.stdout.write(`${table}\n`)
  const doc = fs.readFileSync(DOC_PATH, 'utf8')
  const updated = withTable(doc, table)
  if (mode === '--write') return fs.writeFileSync(DOC_PATH, updated)
  if (mode === '--check' && updated !== doc) {
    process.stderr.write('docs/FEDERATION.md: the route access table is out of date; run node scripts/federation-access-table.js --write\n')
    process.exitCode = 1
  }
}

if (require.main === module) main()

module.exports = { accessTable, DOC_PATH, START, END }
