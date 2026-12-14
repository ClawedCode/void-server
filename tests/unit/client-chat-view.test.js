// Pure chat view helpers: reply siblings and branch comparison, inline citation highlights, and voice (local first).
const test = require('node:test')
const assert = require('node:assert/strict')

const load = (file) => import(`../../client/src/${file}`)

// question q1 with reply r1 (main) and r2 (a try-again branch forked at q1); main goes on to q2 -> r3
const chat = () => ({
  activeBranchId: 'branch-main',
  messages: {
    q1: { id: 'q1', parentId: null, role: 'user', content: 'why?', timestamp: '2026-01-01T00:00:00Z' },
    r1: { id: 'r1', parentId: 'q1', role: 'assistant', content: 'because a', provider: 'a', model: 'ma', duration: 1000, timestamp: '2026-01-01T00:00:01Z' },
    q2: { id: 'q2', parentId: 'r1', role: 'user', content: 'and?', timestamp: '2026-01-01T00:00:02Z' },
    r3: { id: 'r3', parentId: 'q2', role: 'assistant', content: 'and so on', provider: 'a', duration: 3000, timestamp: '2026-01-01T00:00:03Z' },
    r2: { id: 'r2', parentId: 'q1', role: 'assistant', content: 'because of b and c', servedBy: 'b', provider: 'b', model: 'mb', retryOf: 'r1', timestamp: '2026-01-01T00:00:04Z' }
  },
  branches: [
    { id: 'branch-main', name: 'Main', forkPointMessageId: null, tipMessageId: 'r3' },
    { id: 'b2', name: 'Try again 2', forkPointMessageId: 'q1', tipMessageId: 'r2' }
  ]
})

test('replySiblings lists the replies to one question with a branch that shows each', async () => {
  const { replySiblings, branchShowing } = await load('components/chat/branches.js')
  const c = chat()
  const s = replySiblings(c, c.messages.r1)
  assert.equal(s.index, 0)
  assert.equal(s.total, 2)
  assert.deepEqual(s.replies.map(r => [r.id, r.branchId, r.preset]), [['r1', 'branch-main', 'a'], ['r2', 'b2', 'b']])
  assert.equal(replySiblings(c, c.messages.r3), null, 'a reply without siblings')
  assert.equal(replySiblings(c, c.messages.q1), null, 'a question')
  assert.equal(branchShowing(c, 'r2'), 'b2')
  assert.equal(branchShowing(c, 'q1'), 'branch-main', 'the active branch first')
  assert.equal(branchShowing(c, 'nope'), null)
})

test('compareBranches splits two branches into what they share and where each goes', async () => {
  const { compareBranches, sideStats, defaultPair } = await load('components/chat/branches.js')
  const c = chat()
  const cmp = compareBranches(c, 'branch-main', 'b2')
  assert.deepEqual(cmp.shared.map(m => m.id), ['q1'])
  assert.deepEqual(cmp.a.map(m => m.id), ['r1', 'q2', 'r3'])
  assert.deepEqual(cmp.b.map(m => m.id), ['r2'])
  assert.equal(compareBranches(c, 'branch-main', 'ghost'), null)
  assert.deepEqual(sideStats(cmp.a), { replies: 2, words: 5, meanSeconds: 2 })
  assert.deepEqual(sideStats(cmp.b), { replies: 1, words: 5, meanSeconds: null })
  assert.deepEqual(defaultPair(c), { a: 'branch-main', b: 'b2' })
  assert.equal(defaultPair({ branches: [{ id: 'x' }] }), null)
})

test('citationSegments finds each cited bracket again in the shown text', async () => {
  const { citationSegments } = await load('components/chat/citations.js')
  const content = 'The void hums [M1-ab3d]. Peers agree [M1-ab3d, M2-ab3d] [M9-zzzz].'
  const s1 = [14, 23]
  const s2 = [37, 55]
  const citations = [
    { ref: 'M2', cited: true, spans: [s2], preview: 'two' },
    { ref: 'M1', cited: true, spans: [s1, s2], preview: 'one' },
    { ref: 'M3', cited: false, spans: [], preview: 'three' }
  ]
  assert.equal(content.slice(...s1), '[M1-ab3d]')
  const segs = citationSegments(content, content, citations)
  assert.deepEqual(segs.map(s => [s.text, s.refs?.map(r => r.ref)]), [
    ['The void hums ', undefined],
    ['[M1-ab3d]', ['M1']],
    ['. Peers agree ', undefined],
    ['[M1-ab3d, M2-ab3d]', ['M1', 'M2']],
    [' [M9-zzzz].', undefined]
  ])
  // The shown text lost a prefix (a wrapper or tag): the brackets are still found
  const shown = content.replace('The void hums ', 'It hums ')
  assert.equal(citationSegments(shown, content, citations)[1].text, '[M1-ab3d]')
  // Nothing cited, or bad spans: one plain segment
  assert.deepEqual(citationSegments('plain', 'plain', []), [{ text: 'plain' }])
  assert.deepEqual(citationSegments('plain', 'plain', [{ ref: 'M1', cited: true, spans: [[3, 99]] }]), [{ text: 'plain' }])
})

test('plugin blocks join the inline chips: memories first, each block marked as untrusted with its exact text', async () => {
  const { citationSegments, citedRefs } = await load('components/chat/citations.js')
  const content = 'Live now [P1-ab3d, M1-ab3d]. Rain [P2-ab3d].'
  const span = (s) => [content.indexOf(s), content.indexOf(s) + s.length]
  const pluginContext = [
    { plugin: 'void-plugin-livecode', provider: 'live-session', status: 'sent', text: 'Session "Shaders" is live.', ref: 'P1', label: 'P1-ab3d', cited: true, spans: [span('[P1-ab3d, M1-ab3d]')] },
    { plugin: 'void-plugin-weather', provider: 'now', status: 'sent', text: 'Rain.', ref: 'P2', label: 'P2-ab3d', cited: true, spans: [span('[P2-ab3d]')] },
    { plugin: 'void-plugin-slow', provider: 'x', status: 'timeout', text: null, ref: null, label: null },
    // A reply from before plugin citations: no label, so no chip
    { plugin: 'void-plugin-old', provider: 'y', status: 'sent', tokens: 3 }
  ]
  const refs = citedRefs([{ ref: 'M1', cited: true, spans: [span('[P1-ab3d, M1-ab3d]')], preview: 'a memory' }], pluginContext)
  assert.deepEqual(refs.map(r => [r.ref, r.kind ?? 'memory']), [['M1', 'memory'], ['P1', 'plugin'], ['P2', 'plugin']])
  const p1 = refs.find(r => r.ref === 'P1')
  assert.deepEqual([p1.plugin, p1.provider, p1.preview, p1.untrusted], ['livecode', 'live-session', 'Session "Shaders" is live.', true])

  const segs = citationSegments(content, content, refs)
  assert.deepEqual(segs.filter(s => s.refs).map(s => [s.text, s.refs.map(r => r.ref)]), [
    ['[P1-ab3d, M1-ab3d]', ['M1', 'P1']],
    ['[P2-ab3d]', ['P2']]
  ])
  assert.deepEqual(citedRefs(undefined, undefined), [])
})

test('pluginContextView: the line under a reply and its entries, sent blocks first with why others were left out', async () => {
  const { pluginContextView } = await load('components/chat/citations.js')
  assert.equal(pluginContextView(undefined), null)
  assert.equal(pluginContextView([]), null)
  const view = pluginContextView([
    { plugin: 'void-plugin-slow', provider: 'x', status: 'timeout' },
    { plugin: 'void-plugin-weather', provider: 'now', status: 'sent', ref: 'P2', cited: false, text: 'Rain.', truncated: true, signals: [] },
    { plugin: 'void-plugin-livecode', provider: 'live', status: 'sent', ref: 'P1', cited: true, spans: [[0, 9], [20, 29]], text: 'Live.', signals: ['role-override'] }
  ])
  assert.equal(view.label, '2 plugin blocks in context · 1 cited · 1 left out')
  assert.deepEqual(view.items.map(i => [i.name, i.statusText, i.flagged]), [
    ['livecode', 'cited 2×', true],
    ['weather', 'in context · cut to fit', false],
    ['slow', 'too slow, left out', false]
  ])
  assert.equal(pluginContextView([{ plugin: 'void-plugin-a', provider: 'p', status: 'error' }]).label, 'Plugin context · 1 left out')
})

test('voice settings, voices and dictation stay local unless the owner allows otherwise', async () => {
  const v = await load('lib/voice.js')
  assert.deepEqual(v.normalizeVoiceSettings({ rate: 9, allowNetworkVoices: 'yes', voiceURI: '' }), v.VOICE_DEFAULTS)
  assert.deepEqual(v.normalizeVoiceSettings({ rate: 1.5, allowCloudRecognition: true }), { ...v.VOICE_DEFAULTS, rate: 1.5, allowCloudRecognition: true })

  const voices = [
    { name: 'Google US English', voiceURI: 'g', lang: 'en-US', localService: false },
    { name: 'Samantha', voiceURI: 's', lang: 'en-US', localService: true, default: true },
    { name: 'Anna', voiceURI: 'a', lang: 'de-DE', localService: true }
  ]
  assert.deepEqual(v.usableVoices(voices, {}).map(x => x.voiceURI), ['a', 's'], 'on-device voices only')
  assert.deepEqual(v.usableVoices(voices, { allowNetworkVoices: true }).map(x => x.voiceURI), ['a', 's', 'g'])
  assert.equal(v.pickVoice(voices, { voiceURI: 'g' }, 'en-US').voiceURI, 's', 'a network voice is not used until allowed')
  assert.equal(v.pickVoice(voices, { voiceURI: 'g', allowNetworkVoices: true }, 'en-US').voiceURI, 'g')
  assert.equal(v.pickVoice(voices, {}, 'de').voiceURI, 'a')
  assert.equal(v.pickVoice([voices[0]], {}, 'en'), null, 'no on-device voice: nothing reads aloud')

  assert.equal(v.speakableText('**Yes** [M1-ab3d, M2-ab3d]. See [docs](http://x).\n```js\nx()\n```'), 'Yes. See docs.\n (code)')
  const pieces = v.splitForSpeech('One. Two two. Three three three.', 10)
  assert.deepEqual(pieces, ['One.', 'Two two.', 'Three', 'three', 'three.'])
  assert.ok(v.splitForSpeech('a '.repeat(300)).every(p => p.length <= v.MAX_UTTERANCE_CHARS))

  const Ctor = function () {}
  assert.deepEqual(v.recognitionMode(undefined, null), { mode: 'none' })
  assert.deepEqual(v.recognitionMode(Ctor, 'available'), { mode: 'local' })
  assert.deepEqual(v.recognitionMode(Ctor, 'downloadable'), { mode: 'local-install' })
  assert.deepEqual(v.recognitionMode(Ctor, 'unavailable'), { mode: 'cloud' })
  assert.deepEqual(v.recognitionMode(Ctor, null), { mode: 'cloud' }, 'no on-device check: the vendor recognises')
  assert.equal(v.canDictate('local', {}), true)
  assert.equal(v.canDictate('cloud', {}), false, 'cloud recognition is opt-in')
  assert.equal(v.canDictate('cloud', { allowCloudRecognition: true }), true)
  assert.equal(v.canDictate('local-install', {}), false, 'not before the on-device model is installed')
  assert.equal(v.canDictate('local-install', { allowCloudRecognition: true }), true, 'or the cloud is allowed')
  assert.equal(v.canDictate('none', { allowCloudRecognition: true }), false)
  assert.equal(v.appendDictation('Hello', ' there '), 'Hello there')
  assert.equal(v.appendDictation('', 'hi'), 'hi')
  assert.equal(v.appendDictation('x\n', 'y'), 'x\ny')
  assert.equal(v.appendDictation('x', '  '), 'x')
})
