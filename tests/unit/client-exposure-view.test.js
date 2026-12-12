// client/src/components/exposure/exposureView.js: the pure helpers behind the Network exposure widget
// and the Tailscale HTTPS card.
const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/components/exposure/exposureView.js')

const THEME_ONLY = /#|rgb|-(red|green|yellow|amber|blue)-\d/

test('toneView maps tones to theme classes; unknown tones read as warn', async () => {
  const { toneView } = await load()
  assert.equal(toneView('ok').text, 'text-success')
  assert.equal(toneView('warn').text, 'text-warning')
  assert.equal(toneView('info').text, 'text-info')
  assert.equal(toneView('bogus'), toneView('warn'))
  for (const tone of ['ok', 'warn', 'info']) {
    for (const cls of Object.values(toneView(tone))) assert.doesNotMatch(cls, THEME_ONLY)
  }
})

test('bindLabel and kindLabel', async () => {
  const { bindLabel, kindLabel } = await load()
  assert.equal(bindLabel({ address: '0.0.0.0', port: 4401, allInterfaces: true }), '0.0.0.0:4401 (all interfaces)')
  assert.equal(bindLabel({ address: '127.0.0.1', port: 4401, allInterfaces: false }), '127.0.0.1:4401')
  assert.equal(bindLabel({ address: '::', port: 4401, allInterfaces: true }), '[::]:4401 (all interfaces)')
  assert.equal(bindLabel(undefined), 'Unknown')
  assert.equal(kindLabel('lan'), 'LAN')
  assert.equal(kindLabel('tailscale'), 'Tailnet')
  assert.equal(kindLabel('public'), 'Public')
})

test('reachLabel, tlsLabel and authLabel describe the report in words', async () => {
  const { reachLabel, tlsLabel, authLabel } = await load()
  assert.deepEqual(reachLabel({ beyondLoopback: false }), { tone: 'ok', text: 'This machine only' })
  assert.deepEqual(reachLabel({ beyondLoopback: true, lan: true, tailnet: true, public: false }), { tone: 'warn', text: 'LAN and tailnet' })
  assert.deepEqual(reachLabel({ beyondLoopback: true, lan: false, tailnet: true, public: false }), { tone: 'ok', text: 'Tailnet only' })
  assert.deepEqual(reachLabel({ beyondLoopback: true, lan: false, tailnet: false, public: true }), { tone: 'warn', text: 'Public address' })

  assert.deepEqual(tlsLabel({ detected: false }), { tone: 'warn', text: 'No HTTPS' })
  assert.deepEqual(tlsLabel({ detected: true, tailscaleServe: true }), { tone: 'ok', text: 'Tailscale HTTPS' })
  assert.deepEqual(tlsLabel({ detected: true, tailscaleServe: false, trustProxy: true }), { tone: 'info', text: 'Reverse proxy (TRUST_PROXY)' })

  assert.equal(authLabel({ ownerPasswordSet: false, activeSessions: 0, adminTokenSet: false }), 'Owner key only')
  assert.equal(authLabel({ ownerPasswordSet: true, activeSessions: 1, adminTokenSet: false }), 'Password set · 1 device signed in')
  assert.equal(authLabel({ ownerPasswordSet: true, activeSessions: 3, adminTokenSet: true }), 'Password set · 3 devices signed in · ADMIN_TOKEN set')
})

test('tailscaleView: which actions each state allows', async () => {
  const { tailscaleView } = await load()
  assert.deepEqual(tailscaleView({ state: 'off' }), { tone: 'info', label: 'Off', canEnable: true, canDisable: false })
  assert.deepEqual(tailscaleView({ state: 'on' }), { tone: 'ok', label: 'On', canEnable: false, canDisable: true })
  assert.deepEqual(tailscaleView({ state: 'on', funnel: true }), { tone: 'warn', label: 'On (Funnel public)', canEnable: false, canDisable: true })
  for (const state of ['missing', 'stopped', 'turned-off', 'logged-out', 'needs-approval', 'needs-https', 'conflict', 'timeout', 'error']) {
    const view = tailscaleView({ state })
    assert.equal(view.canEnable, false, state)
    assert.equal(view.canDisable, false, state)
    assert.equal(view.tone, 'warn', state)
    assert.ok(view.label, state)
  }
  assert.equal(tailscaleView({ state: 'missing' }).label, 'Not installed')
  assert.equal(tailscaleView({ state: 'needs-https' }).label, 'HTTPS not enabled')
  assert.equal(tailscaleView(null).canEnable, false)
})
