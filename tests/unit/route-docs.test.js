// server/lib/route-docs.js: the `METHOD /path  summary` lines of a route file's header comment.
const test = require('node:test')
const assert = require('node:assert/strict')
const { parseRouteDocs, routeKey } = require('../../server/lib/route-docs')

test('reads // header lines with absolute paths and keeps the summary as written', () => {
  const docs = parseRouteDocs(`// Thing API (owner only).
//   GET    /api/things             { items } newest first
//          ?limit=1-200 (50)
//   POST   /api/things/:id/read    mark one read
//   DELETE /api/things/:id
const express = require('express')
// GET /api/things/late  not part of the header
`)
  assert.deepEqual(docs, [
    { method: 'GET', path: '/api/things', summary: '{ items } newest first' },
    { method: 'POST', path: '/api/things/:id/read', summary: 'mark one read' },
    { method: 'DELETE', path: '/api/things/:id', summary: null }
  ])
})

test('reads /** */ headers and resolves relative paths against "mounted at"', () => {
  const docs = parseRouteDocs(`/**
 * Inbox routes, mounted at /api/memories/inbox (owner-only like all of /api)
 *
 * GET  /                 pending items
 * POST /:id/approve      approve one
 */
const express = require('express')
`)
  assert.deepEqual(docs, [
    { method: 'GET', path: '/api/memories/inbox', summary: 'pending items' },
    { method: 'POST', path: '/api/memories/inbox/:id/approve', summary: 'approve one' }
  ])
})

test('drops query strings, separators and splits "A /x, B /x" lines', () => {
  const docs = parseRouteDocs(`// GET /api/audit?month=YYYY-MM&limit= : operator audit log, newest first.
//   GET    /api/mcp, DELETE /api/mcp  405: no event stream.
//   GET /api/x - the x
//   POST /api/y/rotate      -> { key }      (owner)
'use strict'
`)
  assert.deepEqual(docs, [
    { method: 'GET', path: '/api/audit', summary: 'operator audit log, newest first.' },
    { method: 'GET', path: '/api/mcp', summary: '405: no event stream.' },
    { method: 'DELETE', path: '/api/mcp', summary: '405: no event stream.' },
    { method: 'GET', path: '/api/x', summary: 'the x' },
    { method: 'POST', path: '/api/y/rotate', summary: '-> { key } (owner)' }
  ])
})

test('a file without a header comment, or with code first, documents nothing', () => {
  assert.deepEqual(parseRouteDocs("const x = 1\n// GET /api/x  no\n"), [])
  assert.deepEqual(parseRouteDocs(''), [])
  assert.deepEqual(parseRouteDocs('/**\n * Plain description.\n */\nmodule.exports = {}\n'), [])
})

test('without a "mounted at" line, paths are taken as written', () => {
  assert.deepEqual(parseRouteDocs('// GET /x/  the x\nconst a = 1\n'), [{ method: 'GET', path: '/x', summary: 'the x' }])
})

test('routeKey matches param names, case and trailing slashes loosely', () => {
  assert.equal(routeKey('get', '/API/Things/:thingId/'), routeKey('GET', '/api/things/:id'))
  assert.notEqual(routeKey('GET', '/api/things/:id'), routeKey('POST', '/api/things/:id'))
  assert.notEqual(routeKey('GET', '/api/things/:id'), routeKey('GET', '/api/things/list'))
  assert.equal(routeKey('GET', '/api/n/:n(\\d+)'), routeKey('GET', '/api/n/:id'))
})
