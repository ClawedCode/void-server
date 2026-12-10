const test = require('node:test')
const assert = require('node:assert/strict')
const { escapeHtml, formatNarration, inlineSafe } = require('../server/lib/escape-html')

test('escapeHtml escapes & < > " and \'', () => {
  assert.equal(escapeHtml(`<a href="x" title='y'>&</a>`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;')
})

test('escapeHtml turns null/undefined into empty text and stringifies other values', () => {
  assert.equal(escapeHtml(null), '')
  assert.equal(escapeHtml(undefined), '')
  assert.equal(escapeHtml(42), '42')
})

test('formatNarration escapes XSS payloads', () => {
  for (const payload of ['<img src=x onerror=alert(1)>', '"><script>alert(1)</script>']) {
    const html = formatNarration(payload)
    assert.ok(!html.includes('<img'), html)
    assert.ok(!html.includes('<script'), html)
    assert.ok(!html.includes('">'), html)
  }
})

test('markup applies after escaping', () => {
  assert.equal(formatNarration('[[<b>key</b>]]'), '<span class="glow-base">&lt;b&gt;key&lt;/b&gt;</span>')
  assert.equal(formatNarration('{{{"hi"}}}'), '<span class="phosphor-glow">&quot;hi&quot;</span>')
  assert.equal(formatNarration('**<i>bold</i>**'), '<strong>&lt;i&gt;bold&lt;/i&gt;</strong>')
  assert.equal(formatNarration('[[[glow]]]'), '<span class="glow-accent">glow</span>')
  assert.equal(formatNarration('*soft*'), '<em class="glow-code">soft</em>')
  assert.match(formatNarration('**YOU ARE UNCONSCIOUS**'), /mud-status-notification unconscious/)
})

test('formatNarration keeps line breaks and trims each line', () => {
  assert.equal(formatNarration('  one  \n\n two'), 'one\n\ntwo')
})

test('inlineSafe stops inlined source from closing its element', () => {
  assert.equal(inlineSafe('a</STYLE><script>', 'style'), 'a<\\/STYLE><script>')
  assert.equal(inlineSafe('x = "</script>"', 'script'), 'x = "<\\/script>"')
})
