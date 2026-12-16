// What the owner types, as a source; fetching a Wikipedia article (MediaWiki REST API) and a page through a stub of
// the web capability. No network.
const test = require('node:test')
const assert = require('node:assert/strict')
const { HttpError } = require('../../../server/lib/http-error')
const { parseSourceInput, fetchWikipedia, fetchWikipediaLatest, fetchPage, textToBlocks } = require('../server/sources')

const deps = { HttpError }
const parse = (input, options) => parseSourceInput(input, options, deps)

test('a title is an English Wikipedia article unless a language is given', () => {
  assert.deepEqual(parse('  Graph   database '), { kind: 'wikipedia', lang: 'en', title: 'Graph database', key: 'Graph_database', url: 'https://en.wikipedia.org/wiki/Graph_database' })
  assert.equal(parse('Neo4j', { lang: 'de' }).url, 'https://de.wikipedia.org/wiki/Neo4j')
  assert.equal(parse('AC/DC').url, 'https://en.wikipedia.org/wiki/AC/DC')
  assert.equal(parse('C++').url, 'https://en.wikipedia.org/wiki/C%2B%2B')
})

test('Wikipedia URLs in their usual forms name the article and its language', () => {
  for (const url of ['https://en.wikipedia.org/wiki/Graph_database', 'https://en.m.wikipedia.org/wiki/Graph_database#History', 'https://en.wikipedia.org/w/index.php?title=Graph_database&action=history']) {
    const source = parse(url)
    assert.equal(source.kind, 'wikipedia', url)
    assert.equal(source.title, 'Graph database', url)
    assert.equal(source.lang, 'en', url)
  }
  assert.equal(parse('https://fr.wikipedia.org/wiki/Base_de_donn%C3%A9es_orient%C3%A9e_graphe').title, 'Base de données orientée graphe')
  assert.equal(parse('https://simple.wikipedia.org/wiki/Moon').lang, 'simple')
})

test('any other http(s) URL is a page, without its fragment', () => {
  assert.deepEqual(parse('https://neo4j.com/docs/cypher-manual/current/#intro'), { kind: 'page', url: 'https://neo4j.com/docs/cypher-manual/current/' })
})

test('refuses what is neither', () => {
  for (const [input, options] of [[''], ['   '], ['x'.repeat(3000)], [42], ['ftp://example.org/file'], ['https://en.wikipedia.org/'], ['Bad [title]'], ['Title', { lang: 'EN' }], ['Title', { lang: 'e' }], ['https://exa mple.org/']]) {
    assert.throws(() => parse(input, options), (err) => err.status === 400, String(input).slice(0, 40))
  }
})

const article = (overrides = {}) => JSON.stringify({
  id: 123,
  key: 'Graph_database',
  title: 'Graph database',
  latest: { id: 1250000001, timestamp: '2026-11-02T10:00:00Z' },
  license: { url: 'https://creativecommons.org/licenses/by-sa/4.0/', title: 'Creative Commons Attribution-Share Alike 4.0' },
  html: '<section><p>A graph database stores nodes and edges.</p></section>',
  ...overrides
})
const stubWeb = (answer) => {
  const calls = []
  return { calls, fetch: async (url, options) => { calls.push({ url, options }); return { ok: true, status: 200, url, contentType: 'application/json', etag: '"e1"', lastModified: null, ...answer } } }
}

test('fetchWikipedia asks the REST API for the article with HTML and keeps its revision and license', async () => {
  const web = stubWeb({ text: article() })
  const out = await fetchWikipedia(parse('graph database'), { web, HttpError })
  assert.equal(web.calls[0].url, 'https://en.wikipedia.org/w/rest.php/v1/page/Graph_database/with_html')
  assert.equal(web.calls[0].options.accept, 'application/json')
  assert.equal(out.title, 'Graph database')
  assert.equal(out.key, 'Graph_database')
  assert.equal(out.revisionId, 1250000001)
  assert.equal(out.revisionTimestamp, '2026-11-02T10:00:00Z')
  assert.equal(out.permalink, 'https://en.wikipedia.org/w/index.php?oldid=1250000001')
  assert.equal(out.license.title, 'Creative Commons Attribution-Share Alike 4.0')
  assert.deepEqual(out.doc.blocks, [{ type: 'text', text: 'A graph database stores nodes and edges.' }])
})

test('fetchWikipedia answers 404 for a missing article and 502 for anything that is not one', async () => {
  await assert.rejects(fetchWikipedia(parse('Nope'), { web: stubWeb({ ok: false, status: 404, text: '{}' }), HttpError }), (err) => err.status === 404)
  await assert.rejects(fetchWikipedia(parse('Nope'), { web: stubWeb({ ok: false, status: 503, text: '' }), HttpError }), (err) => err.status === 502)
  await assert.rejects(fetchWikipedia(parse('Nope'), { web: stubWeb({ ok: false, status: 429, text: '' }), HttpError }), (err) => err.status === 429 && err.code === 'rate-limited')
  await assert.rejects(fetchWikipediaLatest(parse('Nope'), { web: stubWeb({ ok: false, status: 429, text: '' }), HttpError }), (err) => err.status === 429 && err.code === 'rate-limited')
  await assert.rejects(fetchPage(parse('https://docs.example.org/x'), { web: stubWeb({ ok: false, status: 429, contentType: 'text/html', text: '' }), HttpError }), (err) => err.status === 429 && /The page is rate-limiting/.test(err.message))
  for (const text of ['not json', article({ html: 7 }), article({ latest: { id: 'x' } }), article({ latest: { id: -1 } })]) {
    await assert.rejects(fetchWikipedia(parse('Nope'), { web: stubWeb({ text }), HttpError }), (err) => err.status === 502)
  }
})

test('fetchWikipediaLatest asks only for the current revision id (no article text), within Wikipedia', async () => {
  const web = stubWeb({ text: JSON.stringify({ id: 1, key: 'Graph_database', title: 'Graph database', latest: { id: 1250000002, timestamp: '2026-12-01T00:00:00Z' } }) })
  assert.equal(await fetchWikipediaLatest(parse('graph database'), { web, HttpError }), 1250000002)
  assert.equal(web.calls[0].url, 'https://en.wikipedia.org/w/rest.php/v1/page/Graph_database/bare')
  assert.deepEqual(web.calls[0].options.redirectHosts, ['*.wikipedia.org'])
  assert.ok(web.calls[0].options.maxBytes <= 64 * 1024)
  await assert.rejects(fetchWikipediaLatest(parse('Nope'), { web: stubWeb({ ok: false, status: 404, text: '{}' }), HttpError }), (err) => err.status === 404)
  await assert.rejects(fetchWikipediaLatest(parse('Nope'), { web: stubWeb({ text: '{"latest":{"id":"x"}}' }), HttpError }), (err) => err.status === 502)
})

test('fetchPage reads HTML, Markdown and plain text, titles it, and refuses other types', async () => {
  const html = await fetchPage(parse('https://docs.example.org/guide'), { web: stubWeb({ contentType: 'text/html; charset=utf-8', lastModified: 'Mon, 02 Nov 2026 10:00:00 GMT', text: '<title>Guide</title><main><h1>Guide</h1><p>Read me.</p></main>' }), HttpError })
  assert.equal(html.title, 'Guide')
  assert.equal(html.revisionId, null)
  assert.equal(html.revisionTimestamp, '2026-11-02T10:00:00.000Z')
  assert.deepEqual(html.doc.blocks.map(b => b.text), ['Guide', 'Read me.'])

  const md = await fetchPage(parse('https://docs.example.org/readme.md'), { web: stubWeb({ contentType: 'text/markdown', text: '# Readme\n\nIntro text.\n\n## Usage\n\nRun it.' }), HttpError })
  assert.equal(md.title, 'Readme')
  assert.deepEqual(md.doc.blocks, [{ type: 'heading', level: 1, text: 'Readme' }, { type: 'text', text: 'Intro text.' }, { type: 'heading', level: 2, text: 'Usage' }, { type: 'text', text: 'Run it.' }])

  const plain = await fetchPage(parse('https://docs.example.org/notes'), { web: stubWeb({ contentType: 'text/plain', text: 'Just text.' }), HttpError })
  assert.equal(plain.title, 'docs.example.org/notes')

  await assert.rejects(fetchPage(parse('https://docs.example.org/data'), { web: stubWeb({ contentType: 'application/json', text: '{}' }), HttpError }), (err) => err.status === 415)
  await assert.rejects(fetchPage(parse('https://docs.example.org/gone'), { web: stubWeb({ ok: false, status: 404, contentType: 'text/html', text: '' }), HttpError }), (err) => err.status === 502)
})

test('textToBlocks keeps a multi-line paragraph that starts with # as text', () => {
  assert.deepEqual(textToBlocks('#not a heading\nsecond line'), [{ type: 'text', text: '#not a heading\nsecond line' }])
})
