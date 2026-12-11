// copyText: one clipboard path for every screen; reports whether the copy happened.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/utils/clipboard.js')

const withClipboard = async (clipboard, fn) => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard }, configurable: true })
  try {
    await fn()
  } finally {
    if (had) Object.defineProperty(globalThis, 'navigator', had)
    else delete globalThis.navigator
  }
}

test('copyText: writes the text and resolves true', async () => {
  const { copyText } = await load()
  const written = []
  await withClipboard({ writeText: async (t) => written.push(t) }, async () => {
    assert.equal(await copyText('hello'), true)
  })
  assert.deepEqual(written, ['hello'])
})

test('copyText: resolves false when the browser refuses or has no clipboard', async () => {
  const { copyText } = await load()
  await withClipboard({ writeText: async () => { throw new Error('denied') } }, async () => {
    assert.equal(await copyText('x'), false)
  })
  await withClipboard(undefined, async () => {
    assert.equal(await copyText('x'), false)
  })
})
