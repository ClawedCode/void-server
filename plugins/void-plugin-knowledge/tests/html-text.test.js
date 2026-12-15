// HTML to text blocks: what is read and what is left out, on Wikipedia (Parsoid) and documentation markup, and
// linear time on hostile input.
const test = require('node:test')
const assert = require('node:assert/strict')
const { htmlToBlocks, decodeEntities } = require('../server/html-text')

const texts = (blocks) => blocks.map(b => (b.type === 'heading' ? `h${b.level}:${b.text}` : b.text))

test('reads a Wikipedia article without its references, infobox, navbox, hatnote or styles', () => {
  const html = `<!DOCTYPE html><html><head><title>Neo4j</title><style>.x{}</style></head><body>
    <section data-mw-section-id="0">
      <div role="note" class="hatnote navigation-not-searchable">Not to be confused with Neo.</div>
      <table class="infobox vevent"><tr><th>Developer</th><td>Neo4j, Inc.</td></tr></table>
      <p><b>Neo4j</b> is a graph database<sup class="mw-ref reference" id="cite_ref-1"><a href="#cite_note-1"><span class="mw-reflink-text">[1]</span></a></sup> written in Java.</p>
      <figure typeof="mw:File/Thumb"><img src="x.png"><figcaption>A graph</figcaption></figure>
    </section>
    <section><div class="mw-heading mw-heading2"><h2 id="History">History</h2></div>
      <p>Version 1.0 was released in 2010&nbsp;&mdash; under the GPL &amp; AGPL.</p>
      <ul><li>first</li><li>second <i>item</i></li></ul>
    </section>
    <section><h2 id="References">References</h2><div class="mw-references-wrap"><ol class="mw-references references"><li>A citation</li></ol></div></section>
    <div role="navigation" class="navbox"><a>Databases</a></div>
    <script>alert(1)</script>
  </body></html>`
  const { title, blocks } = htmlToBlocks(html)
  assert.equal(title, 'Neo4j')
  assert.deepEqual(texts(blocks), [
    'Neo4j is a graph database written in Java.',
    'h2:History',
    'Version 1.0 was released in 2010 — under the GPL & AGPL.',
    '- first',
    '- second item',
    'h2:References'
  ])
})

test('reads only <main> when there is one, without navigation, header, footer, hidden parts or forms', () => {
  const html = `<html><head><title>Docs · Queries</title></head><body>
    <header><a>Home</a></header><nav><ul><li>Menu</li></ul></nav>
    <p>Outside main</p>
    <main>
      <h1>Queries</h1>
      <p class="sr-only">Skip to content</p>
      <div hidden>Secret banner</div>
      <span aria-hidden="true">decoration</span>
      <p>Write a query with <code>MATCH</code>.</p>
      <pre><code>MATCH (n)
  RETURN n
</code></pre>
      <table><tr><th>Name</th><th>Type</th></tr><tr><td>limit</td><td>int</td></tr></table>
      <form><input name="q"><button>Search</button></form>
    </main>
    <footer>© Someone</footer>
  </body></html>`
  const { title, blocks } = htmlToBlocks(html)
  assert.equal(title, 'Docs · Queries')
  assert.deepEqual(texts(blocks), [
    'h1:Queries',
    'Write a query with MATCH.',
    'MATCH (n)\n  RETURN n',
    'Name | Type',
    'limit | int'
  ])
})

test('falls back to <article>, and to the whole body when there is neither', () => {
  assert.deepEqual(texts(htmlToBlocks('<div>menu</div><article><p>Body text</p></article>').blocks), ['Body text'])
  assert.deepEqual(texts(htmlToBlocks('<p>One</p><p>Two</p>').blocks), ['One', 'Two'])
})

test('drops a heading\'s permalink link but keeps text that ends in #', () => {
  const html = '<h2>Install<a class="mark" href="#install">#</a></h2><h3>Usage <a class="headerlink" href="#usage">¶</a></h3><h2>C#</h2><p>See <a class="external" href="/x">the guide</a>.</p>'
  assert.deepEqual(texts(htmlToBlocks(html).blocks), ['h2:Install', 'h3:Usage', 'h2:C#', 'See the guide.'])
})

test('decodes named and numeric entities, dropping invalid code points', () => {
  assert.equal(decodeEntities('&lt;a&gt; &#65;&#x42; &unknown; &#xD800; &#0;'), '<a> AB &unknown;  ')
})

test('keeps a lone < as text and stops at a tag that never closes', () => {
  assert.deepEqual(texts(htmlToBlocks('<p>1 < 2 and 3 <4</p><p>after').blocks), ['1 < 2 and 3 <4', 'after'])
  assert.deepEqual(texts(htmlToBlocks('<p>kept</p><a href="never closes and more text').blocks), ['kept'])
  assert.deepEqual(texts(htmlToBlocks('<p>a <= b</p><p>c</p>').blocks), ['a <= b', 'c'])
})

test('stays linear on hostile input', () => {
  const cases = {
    'unclosed scripts': '<script>'.repeat(100_000),
    'tags without >': '<a '.repeat(200_000),
    'nested furniture': '<nav>'.repeat(100_000) + 'x' + '</nav>'.repeat(100_000),
    'comment openers': '<!--'.repeat(100_000),
    'many entities': '&amp;'.repeat(200_000),
    'deep divs': '<div><p>x</p>'.repeat(100_000)
  }
  for (const [name, html] of Object.entries(cases)) {
    const started = process.hrtime.bigint()
    htmlToBlocks(html)
    const ms = Number(process.hrtime.bigint() - started) / 1e6
    assert.ok(ms < 5000, `${name} took ${Math.round(ms)} ms`)
  }
})
