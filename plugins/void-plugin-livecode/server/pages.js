// The audience page (<mount>/join) and the OBS overlay (<mount>/obs): static HTML shells outside the API, so
// public like every page. They hold no data; their scripts (assets/, served by the loader) call the public
// routes. The HTML gets the plugin's paths filled in and a CSP that allows only this server's own scripts,
// styles and API.
const fs = require('fs')
const path = require('path')

const CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "connect-src 'self'", "img-src 'self'",
  "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"
].join('; ')

const PAGES = ['join', 'obs']

function registerPages (app, { mountPath, apiPath }) {
  for (const page of PAGES) {
    // Mount and API paths are one segment of [A-Za-z0-9_-] (the loader refuses others), safe in an attribute
    const html = fs.readFileSync(path.join(__dirname, '..', 'pages', `${page}.html`), 'utf8')
      .replaceAll('{{mountPath}}', mountPath)
      .replaceAll('{{apiPath}}', apiPath)
    app.get(`${mountPath}/${page}`, (req, res) => {
      res.set({ 'Content-Security-Policy': CSP, 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-cache' })
      res.type('html').send(html)
    })
  }
}

module.exports = { registerPages }
