// readTarFiles: named regular files out of a (gzipped) tar, never anything else
const test = require('node:test')
const assert = require('node:assert/strict')
const { readTarFiles } = require('../../server/lib/tar-read')
const { makeTar } = require('./helpers/tar')

test('returns only the regular files asked for, gzipped or not', () => {
  const entries = [
    { name: 'package/dist/index.js', body: 'var strudel = {}' },
    { name: 'package/LICENSE', body: 'license text' },
    { name: 'package/other.js', body: 'not asked for' },
    { name: 'package/link', type: '2' }
  ]
  for (const gzip of [true, false]) {
    const found = readTarFiles(makeTar(entries, { gzip }), ['package/dist/index.js', 'package/LICENSE', 'package/link', 'package/missing'])
    assert.deepEqual([...found.keys()].sort(), ['package/LICENSE', 'package/dist/index.js'])
    assert.equal(found.get('package/dist/index.js').toString(), 'var strudel = {}')
  }
})

test('long names (GNU long-name entries) are matched by their full name', () => {
  const name = `package/${'d/'.repeat(60)}file.js`
  const found = readTarFiles(makeTar([{ name, body: 'deep' }]), [name])
  assert.equal(found.get(name).toString(), 'deep')
})

test('a truncated archive or a bad size field throws', () => {
  const tar = makeTar([{ name: 'package/a', body: 'x'.repeat(2000) }], { gzip: false })
  assert.throws(() => readTarFiles(tar.subarray(0, 1024), ['package/a']), /Truncated/)
  const bad = Buffer.from(tar)
  bad.write('zzzzzzzzzzz', 124)
  assert.throws(() => readTarFiles(bad, ['package/a']), /Malformed/)
})
