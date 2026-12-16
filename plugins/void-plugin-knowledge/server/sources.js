// What the owner typed, as a source to fetch, and fetching it through the web capability.
//
// - A Wikipedia article: its title (with a language, English by default) or its URL (https://<lang>.wikipedia.org/
//   wiki/<Title>, the mobile site or /w/index.php?title=<Title>). Fetched with the MediaWiki REST API
//   (/w/rest.php/v1/page/<title>/with_html), which names the current revision, its time and the content license.
// - Any other public http(s) page: documentation, an article. Fetched as HTML, plain text or Markdown.
//
// Either way the answer is reduced to text blocks (html-text.js) here; cleaning and chunking happen in chunk.js.
const { htmlToBlocks } = require('./html-text')

const MAX_INPUT = 2048
const MAX_TITLE = 255
const LANG = /^[a-z][a-z-]{1,15}$/
const WIKI_HOST = /^([a-z][a-z-]{1,15})(?:\.m)?\.wikipedia\.org$/
// Characters MediaWiki never allows in a title
const BAD_TITLE = /[#<>[\]{}|\u0000-\u001f\u007f]/ // eslint-disable-line no-control-regex
const FETCH = { maxBytes: 5 * 1024 * 1024, timeoutMs: 20_000 }
const PAGE_TYPES = /^(?:text\/html|application\/xhtml\+xml|text\/plain|text\/markdown|text\/x-markdown)$/

const fail = (HttpError, status, message) => { throw new HttpError(status, message) }

// A site that answered with an error status. 429 is the site asking us to slow down: a rate-limited error (as the web
// capability's own), so a scheduled run stops instead of blaming the source; anything else is a 502.
const answered = (HttpError, res, who) => {
  if (res.status === 429) throw Object.assign(new HttpError(429, `${who} is rate-limiting requests (HTTP 429): try again later`), { code: 'rate-limited' })
  fail(HttpError, 502, `${who} answered HTTP ${res.status}`)
}

// A percent-encoded path segment as text; as written when it is not valid percent-encoding
const safeDecode = (text) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

// JSON from another server, or null
const parseJson = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const wikiKey = (title) => title.trim().replace(/\s+/g, '_')
const wikiUrl = (lang, title) => `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(wikiKey(title)).replace(/%2F/g, '/').replace(/%3A/g, ':')}`

/**
 * The owner's input as a source description: { kind: 'wikipedia', lang, title, key, url } or { kind: 'page', url }.
 * Throws a 400 HttpError for anything else.
 */
function parseSourceInput (input, { lang = 'en' } = {}, { HttpError }) {
  if (typeof input !== 'string' || !input.trim() || input.length > MAX_INPUT) fail(HttpError, 400, `Enter a Wikipedia title or a URL (at most ${MAX_INPUT} characters)`)
  const text = input.trim()
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    if (!URL.canParse(text)) fail(HttpError, 400, 'That is not a valid URL')
    const url = new URL(text)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') fail(HttpError, 400, 'Only http and https pages can be added')
    const wiki = WIKI_HOST.exec(url.hostname.toLowerCase())
    if (wiki) {
      const fromPath = url.pathname.startsWith('/wiki/') ? url.pathname.slice('/wiki/'.length) : null
      const raw = fromPath ?? (url.pathname === '/w/index.php' ? url.searchParams.get('title') : null)
      if (!raw) fail(HttpError, 400, 'That Wikipedia URL does not name an article')
      const title = safeDecode(raw).replace(/_/g, ' ')
      return wikipediaSource(wiki[1], title, HttpError)
    }
    url.hash = ''
    return { kind: 'page', url: url.href }
  }
  if (typeof lang !== 'string' || !LANG.test(lang)) fail(HttpError, 400, 'The Wikipedia language must be a code such as en, de or simple')
  return wikipediaSource(lang, text, HttpError)
}

// Wikipedia capitalises an article title's first letter, so "graph database" is "Graph database"
const wikipediaSource = (lang, rawTitle, HttpError) => {
  const spaced = rawTitle.trim().replace(/\s+/g, ' ')
  const title = spaced.charAt(0).toUpperCase() + spaced.slice(1)
  if (!title || title.length > MAX_TITLE || BAD_TITLE.test(title)) fail(HttpError, 400, 'That is not a valid Wikipedia article title')
  return { kind: 'wikipedia', lang, title, key: wikiKey(title), url: wikiUrl(lang, title) }
}

/** Markdown or plain text as blocks: "#" headings, paragraphs between blank lines */
const textToBlocks = (text) => {
  const blocks = []
  for (const part of String(text).replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const heading = /^(#{1,6})\s+(.+)$/.exec(part.trim())
    if (heading && !part.trim().includes('\n')) blocks.push({ type: 'heading', level: heading[1].length, text: heading[2].trim() })
    else if (part.trim()) blocks.push({ type: 'text', text: part.trim() })
  }
  return blocks
}

/**
 * Fetch a Wikipedia article's current revision.
 * @returns {Promise<{ title, key, url, permalink, revisionId, revisionTimestamp, license, etag, lastModified, doc }>}
 */
async function fetchWikipedia (source, { web, HttpError }) {
  const api = `https://${source.lang}.wikipedia.org/w/rest.php/v1/page/${encodeURIComponent(source.key)}/with_html`
  // Redirects stay on Wikipedia
  const res = await web.fetch(api, { ...FETCH, accept: 'application/json', redirectHosts: ['*.wikipedia.org'] })
  if (res.status === 404) fail(HttpError, 404, `Wikipedia (${source.lang}) has no article named "${source.title}"`)
  if (!res.ok) answered(HttpError, res, 'Wikipedia')
  const page = parseJson(res.text)
  const revisionId = Number(page?.latest?.id)
  if (!page || typeof page.html !== 'string' || typeof page.title !== 'string' || !Number.isSafeInteger(revisionId) || revisionId <= 0) {
    fail(HttpError, 502, 'Wikipedia answered with something that is not an article')
  }
  const title = page.title.slice(0, MAX_TITLE)
  const key = typeof page.key === 'string' && page.key ? page.key.slice(0, MAX_TITLE) : wikiKey(title)
  const { blocks } = htmlToBlocks(page.html)
  const license = page.license && typeof page.license === 'object'
    ? { title: String(page.license.title || '').slice(0, 100), url: String(page.license.url || '').slice(0, 300) }
    : null
  return {
    title,
    key,
    url: wikiUrl(source.lang, title),
    permalink: `https://${source.lang}.wikipedia.org/w/index.php?oldid=${revisionId}`,
    revisionId,
    revisionTimestamp: typeof page.latest.timestamp === 'string' ? page.latest.timestamp.slice(0, 40) : null,
    license,
    etag: res.etag,
    lastModified: res.lastModified,
    doc: { title, blocks }
  }
}

/**
 * The id of a Wikipedia article's current revision, without its text: the REST API's /bare answer (a few hundred
 * bytes), so a refresh of an article that has not changed never downloads it.
 */
async function fetchWikipediaLatest (source, { web, HttpError }) {
  const api = `https://${source.lang}.wikipedia.org/w/rest.php/v1/page/${encodeURIComponent(source.key)}/bare`
  const res = await web.fetch(api, { ...FETCH, maxBytes: 64 * 1024, accept: 'application/json', redirectHosts: ['*.wikipedia.org'] })
  if (res.status === 404) fail(HttpError, 404, `Wikipedia (${source.lang}) has no article named "${source.title}"`)
  if (!res.ok) answered(HttpError, res, 'Wikipedia')
  const revisionId = Number(parseJson(res.text)?.latest?.id)
  if (!Number.isSafeInteger(revisionId) || revisionId <= 0) fail(HttpError, 502, 'Wikipedia answered with something that is not an article')
  return revisionId
}

/** Fetch a page (HTML, plain text or Markdown). */
async function fetchPage (source, { web, HttpError }) {
  // Redirects stay on the host the owner named (or its www. twin): a page that moves to another site is added by
  // its new address, so the owner sees where the text comes from
  const { hostname } = new URL(source.url)
  const twin = hostname.startsWith('www.') ? hostname.slice(4) : /^[\d.]+$|^\[/.test(hostname) ? hostname : `www.${hostname}`
  const res = await web.fetch(source.url, {
    ...FETCH,
    accept: 'text/html, application/xhtml+xml, text/markdown;q=0.9, text/plain;q=0.8',
    redirectHosts: [hostname, twin]
  }).catch((err) => {
    if (err.code === 'redirect-refused') fail(HttpError, 422, `${err.message}: add that address instead if you trust it`)
    throw err
  })
  if (!res.ok) answered(HttpError, res, 'The page')
  const type = res.contentType.split(';')[0].trim().toLowerCase()
  if (!PAGE_TYPES.test(type)) fail(HttpError, 415, `Not a page this plugin reads (${type.slice(0, 60) || 'no content type'}): use HTML, plain text or Markdown`)
  const finalUrl = new URL(res.url)
  const fallbackTitle = `${finalUrl.hostname}${finalUrl.pathname === '/' ? '' : finalUrl.pathname}`.slice(0, 200)
  let doc
  if (type === 'text/html' || type === 'application/xhtml+xml') {
    const parsed = htmlToBlocks(res.text)
    const h1 = parsed.blocks.find(b => b.type === 'heading' && b.level === 1)?.text
    doc = { title: (parsed.title || h1 || fallbackTitle).slice(0, 200), blocks: parsed.blocks }
  } else {
    const blocks = textToBlocks(res.text)
    const h1 = blocks.find(b => b.type === 'heading' && b.level === 1)?.text
    doc = { title: (h1 || fallbackTitle).slice(0, 200), blocks }
  }
  return {
    title: doc.title,
    url: res.url,
    permalink: res.url,
    revisionId: null,
    revisionTimestamp: res.lastModified && !Number.isNaN(Date.parse(res.lastModified)) ? new Date(res.lastModified).toISOString() : null,
    license: null,
    etag: res.etag,
    lastModified: res.lastModified,
    doc
  }
}

const fetchSource = (source, deps) => (source.kind === 'wikipedia' ? fetchWikipedia(source, deps) : fetchPage(source, deps))

module.exports = { parseSourceInput, fetchSource, fetchWikipedia, fetchWikipediaLatest, fetchPage, textToBlocks, wikiUrl }
