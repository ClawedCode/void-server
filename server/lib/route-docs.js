// Route summaries from the header comments of server/routes/*.js: the comment block a file opens with,
// where lines of the form `METHOD /path  summary` document its routes ("GET /a, DELETE /a  summary"
// covers two). A header that says "mounted at /api/x" gives paths relative to that prefix; otherwise
// paths are full. Query strings are dropped; the summary is the rest of the line as written (a leading
// "-" or ":" separator dropped, runs of spaces made one), or null.
// tests/unit/route-docs-honesty.test.js checks every documented route exists.
const fs = require('fs')
const path = require('path')
const { joinPath } = require('./route-walker')

const ROUTES_DIR = path.join(__dirname, '../routes')
const ENTRY = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/[^\s,]*)\s*(,\s*)?/
const MOUNTED_AT = /\bmounted at (\/[^\s,;)]+)/i

// The text of the comment lines a file opens with (blank lines allowed), markers stripped
const headerLines = (text) => {
  const lines = []
  let inBlock = false
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (inBlock) {
      inBlock = !line.includes('*/')
      lines.push(line.replace(/\*\/.*$/, '').replace(/^\*\s?/, ''))
    } else if (line.startsWith('//')) {
      lines.push(line.replace(/^\/\/\s?/, ''))
    } else if (line.startsWith('/*')) {
      inBlock = !line.includes('*/')
      lines.push(line.replace(/\*\/.*$/, '').replace(/^\/\*+\s?/, ''))
    } else if (line !== '') {
      break
    }
  }
  return lines.map(line => line.trim())
}

// [{ method, path, summary }] documented by one route file's header
const parseRouteDocs = (text) => {
  const lines = headerLines(text)
  const mount = lines.map(line => MOUNTED_AT.exec(line)?.[1]).find(Boolean)?.replace(/\.$/, '') || ''
  return lines.flatMap(line => {
    const pairs = []
    let rest = line
    for (let m = ENTRY.exec(rest); m; m = m[3] ? ENTRY.exec(rest) : null) {
      pairs.push([m[1], m[2].split('?')[0]])
      rest = rest.slice(m[0].length)
    }
    const summary = rest.replace(/^[-:](?=\s)/, '').replace(/\s+/g, ' ').trim() || null
    return pairs.map(([method, p]) => ({ method, path: joinPath(mount, p), summary }))
  })
}

// Every documented route of server/routes/*.js, each with the file that documents it
const loadRouteDocs = (dir = ROUTES_DIR) => fs.readdirSync(dir)
  .filter(name => name.endsWith('.js') && !name.endsWith('.test.js'))
  .sort()
  .flatMap(name => parseRouteDocs(fs.readFileSync(path.join(dir, name), 'utf8'))
    .map(doc => ({ ...doc, file: `server/routes/${name}` })))

// Matching key for a documented and a live route: case, param names and trailing slashes ignored
const routeKey = (method, routePath) =>
  `${method.toUpperCase()} ${routePath.toLowerCase().replace(/:[^/]+/g, ':').replace(/(.)\/+$/, '$1')}`

module.exports = { parseRouteDocs, loadRouteDocs, routeKey }
