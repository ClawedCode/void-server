// ctx.services.checkout: only with the "checkout" capability. The checkout root (or the tests-only override), the
// CLI harness presets the agent console may run (never a built-in preset, never one that would need a
// permission-bypass flag) and runAgent, which runs the shared harness runner in the checkout.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const express = require('express')
const { buildPluginContext, CAPABILITIES } = require('../../server/plugin-loader')
const { createPluginCheckout, checkoutRoot, BYPASS_REASON } = require('../../server/services/plugin-api/plugin-checkout')
const { HARNESSES } = require('../../server/services/ai/harnesses')
const { tmpDir } = require('./helpers/tmp-dir')

// A key shape built at runtime so the secret scanner does not see a literal token
const TOKEN = `${'ghp'}_${'a1'.repeat(18)}`

const PRESETS = {
  'claude-sub': { name: 'Claude', harness: 'claude', backend: 'claude-subscription', models: {}, enabled: true },
  'codex-sub': { name: 'Codex', harness: 'codex', backend: 'codex-subscription', models: {}, enabled: true },
  'direct-api': { name: 'Direct', harness: 'direct', backend: 'openai-api', models: {}, apiKey: 'sk-x', enabled: true },
  'off': { name: 'Off', harness: 'codex', backend: 'codex-subscription', models: {}, enabled: false }
}

const make = (over = {}) => {
  const calls = []
  const root = over.root || tmpDir('checkout-root-')
  const checkout = createPluginCheckout({
    root,
    getConfig: () => ({ presets: over.presets || PRESETS, runtimes: {} }),
    getReadiness: async (id) => over.readiness?.(id) || { ready: true },
    runHarness: async (preset, prompt, opts) => {
      calls.push({ preset, prompt, opts })
      opts.onOutput?.('partial', 'stdout')
      return { success: true, content: 'done', exitCode: 0, duration: 5, model: null }
    },
    harnessLookup: over.harnessLookup
  })
  return { checkout, calls, root }
}

test('checkout is a known capability, kept in step with the doctor', () => {
  assert.ok(CAPABILITIES.includes('checkout'))
  assert.ok(require('../../scripts/doctor').CAPABILITIES.includes('checkout'))
})

test('ctx.services.checkout exists only when the manifest declares the capability', () => {
  const ctxFor = (manifest) => buildPluginContext({ manifest, pluginName: 'void-plugin-demo', mountPath: '/demo', app: express(), core: { dataRoot: tmpDir('checkout-data-'), express } })
  assert.equal(ctxFor({}).services.checkout, undefined)
  const checkout = ctxFor({ capabilities: ['checkout'] }).services.checkout
  assert.equal(typeof checkout.runAgent, 'function')
  assert.equal(typeof checkout.agents, 'function')
  assert.ok(path.isAbsolute(checkout.root))
})

test('the root is the install directory unless the tests-only override is set', () => {
  assert.equal(checkoutRoot({}), path.resolve(__dirname, '../..'))
  assert.equal(checkoutRoot({ VOID_TEST_CHECKOUT_DIR: '/tmp/x/../y' }), path.resolve('/tmp/y'))
})

test('agents lists CLI presets as offered and says why the others are not', () => {
  const { checkout } = make()
  const byId = Object.fromEntries(checkout.agents().map(a => [a.id, a]))
  assert.equal(byId['claude-sub'].offered, true)
  assert.equal(byId['claude-sub'].harnessLabel, 'Claude Code')
  assert.equal(byId['codex-sub'].offered, true)
  assert.equal(byId['direct-api'].offered, false)
  assert.match(byId['direct-api'].reason, /no CLI/)
  assert.equal(byId.off.offered, false)
  assert.match(byId.off.reason, /disabled/)
  assert.equal(JSON.stringify(checkout.agents()).includes('sk-x'), false)
})

test('a harness that could only run with a permission-bypass flag is not offered and never runs', async () => {
  const risky = { ...HARNESSES.find(h => h.id === 'codex'), headlessArgs: ['exec', '--dangerously-bypass-approvals-and-sandbox'] }
  const { checkout, calls } = make({ harnessLookup: id => (id === 'codex' ? risky : HARNESSES.find(h => h.id === id)) })
  const codex = checkout.agents().find(a => a.id === 'codex-sub')
  assert.equal(codex.offered, false)
  assert.equal(codex.reason, BYPASS_REASON)
  await assert.rejects(checkout.runAgent({ preset: 'codex-sub', prompt: 'hi' }), err => err.status === 409 && err.message === BYPASS_REASON)
  assert.equal(calls.length, 0)
})

test('runAgent runs the stored preset in the checkout with a scrubbed prompt, streaming and the signal', async () => {
  const { checkout, calls, root } = make()
  const seen = []
  const controller = new AbortController()
  const result = await checkout.runAgent({ preset: 'codex-sub', prompt: `explain ${TOKEN}`, signal: controller.signal, onOutput: (t) => seen.push(t), timeoutMs: 60_000 })
  assert.equal(result.success, true)
  assert.equal(result.exitCode, 0)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].preset.harness, 'codex')
  assert.equal(calls[0].opts.cwd, root)
  assert.equal(calls[0].opts.signal, controller.signal)
  assert.equal(calls[0].opts.timeoutMs, 60_000)
  assert.ok(!calls[0].prompt.includes(TOKEN))
  assert.deepEqual(seen, ['partial'])
})

test('runAgent refuses bad input, unknown, built-in and not-ready presets without running', async () => {
  const { checkout, calls } = make({ readiness: id => (id === 'claude-sub' ? { ready: false, reason: 'Claude Code is not installed' } : null) })
  const status = (p) => checkout.runAgent(p).then(() => 200, err => err.status)
  assert.equal(await status({ preset: '../x', prompt: 'hi' }), 400)
  assert.equal(await status({ preset: 'codex-sub', prompt: '   ' }), 400)
  assert.equal(await status({ preset: 'codex-sub', prompt: 'a\u0000b' }), 400)
  assert.equal(await status({ preset: 'codex-sub', prompt: 'x'.repeat(20001) }), 400)
  assert.equal(await status({ preset: 'codex-sub', prompt: 'hi', timeoutMs: 5 }), 400)
  assert.equal(await status({ preset: 'nope', prompt: 'hi' }), 404)
  assert.equal(await status({ preset: 'constructor', prompt: 'hi' }), 404)
  assert.equal(await status({ preset: 'direct-api', prompt: 'hi' }), 409)
  assert.equal(await status({ preset: 'off', prompt: 'hi' }), 409)
  assert.equal(await status({ preset: 'claude-sub', prompt: 'hi' }), 409)
  assert.equal(calls.length, 0)
})
