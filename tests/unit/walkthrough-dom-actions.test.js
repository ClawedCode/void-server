const test = require('node:test')
const assert = require('node:assert/strict')

const load = () => import('../../client/src/walkthrough/dom-actions.js')

const ORIGIN = 'http://app.test'

class FakeEvent {
  constructor (type, init = {}) {
    this.type = type
    this.bubbles = Boolean(init.bubbles)
  }
}

// A tiny stand-in for a same-origin frame document: only what the DOM runner touches.
const harness = ({ origin = ORIGIN } = {}) => {
  const log = []
  let clock = 0
  const elements = {}
  const win = {
    Event: FakeEvent,
    MouseEvent: FakeEvent,
    scrollTo: (opts) => log.push(['scrollTo', opts])
  }
  const doc = {
    location: { origin },
    baseURI: `${origin}/page`,
    defaultView: win,
    documentElement: { scrollHeight: 5000 },
    querySelector: (sel) => {
      if (sel.startsWith('[[')) throw new SyntaxError(`'${sel}' is not a valid selector`)
      return elements[sel] || null
    }
  }

  class FakeElement {
    constructor ({ tag = 'BUTTON', attrs = {}, link = null, form = null, disabled = false } = {}) {
      this.tagName = tag
      this.attrs = attrs
      this.link = link
      this.form = form
      this.disabled = disabled
      this.type = (attrs.type || (tag === 'INPUT' ? 'text' : tag === 'BUTTON' ? 'submit' : '')).toLowerCase()
    }

    getAttribute (name) { return name in this.attrs ? this.attrs[name] : null }
    closest (sel) {
      if (/a\[href\]/.test(sel)) return this.link
      return /button/.test(sel) && ['BUTTON', 'INPUT'].includes(this.tagName) ? this : null
    }
    click () { log.push(['click']) }
    focus () { log.push(['focus']) }
    scrollIntoView (opts) { log.push(['scrollIntoView', opts]) }
    dispatchEvent (event) { log.push(['event', event.type, event.bubbles]) }
  }

  // Text fields keep their value on the prototype, like real inputs; an own `value` property stands
  // in for a framework's value tracker, which the runner must bypass.
  class FakeField extends FakeElement {
    constructor (opts) {
      super(opts)
      Object.defineProperty(this, 'value', {
        configurable: true,
        get: () => this._value,
        set: () => { log.push(['own-setter']) }
      })
    }
  }
  Object.defineProperty(FakeField.prototype, 'value', {
    get () { return this._value },
    set (v) { this._value = v; log.push(['value', v]) }
  })

  const h = {
    log,
    doc,
    elements,
    get clock () { return clock },
    el: (opts) => new FakeElement(opts),
    field: (opts) => new FakeField(opts),
    sleep: async (ms) => { clock += ms },
    run: async (step, extra = {}) => {
      const { runDomAction } = await load()
      return runDomAction({ step, getDocument: () => doc, origin: ORIGIN, sleep: h.sleep, ...extra })
    }
  }
  return h
}

test('isDomAction knows the four built-ins only', async () => {
  const { isDomAction } = await load()
  assert.deepEqual(['click', 'type', 'scroll', 'hover', 'mud.go', 'navigate', undefined].map(isDomAction),
    [true, true, true, true, false, false, false])
})

test('click waits for the element, scrolls it into view and clicks it', async () => {
  const h = harness()
  const btn = h.el()
  const appear = h.sleep
  h.sleep = async (ms) => { await appear(ms); if (h.clock >= 300) h.elements['#go'] = btn }
  assert.equal(await h.run({ action: 'click', selector: '#go' }), null)
  assert.equal(h.clock, 300)
  assert.deepEqual(h.log.map(e => e[0]), ['scrollIntoView', 'click'])
})

test('a missing element fails the step after its bounded timeout', async () => {
  const h = harness()
  assert.equal(await h.run({ action: 'click', selector: '#nope', timeout: 2000 }), 'Element not found: #nope (waited 2000 ms)')
  assert.equal(h.clock, 2000)

  const capped = harness()
  assert.match(await capped.run({ action: 'hover', selector: '#nope', timeout: 3600000 }), /waited 60000 ms/)
  assert.equal(capped.clock, 60000)

  const fallback = harness()
  assert.match(await fallback.run({ action: 'hover', selector: '#nope' }), /waited 10000 ms/)
})

test('an invalid selector fails at once', async () => {
  const h = harness()
  assert.match(await h.run({ action: 'click', selector: '[[x' }), /^Invalid selector: \[\[x/)
  assert.equal(h.clock, 0)
})

test('documents that are missing or on another origin are never touched', async () => {
  const h = harness()
  h.elements['#go'] = h.el()
  assert.match(await h.run({ action: 'click', selector: '#go', timeout: 500 }, { getDocument: () => null }), /Element not found/)
  const blank = harness({ origin: 'null' })
  blank.elements['#go'] = blank.el()
  assert.match(await blank.run({ action: 'click', selector: '#go', timeout: 500 }, { getDocument: () => blank.doc }), /Element not found/)
  assert.deepEqual(blank.log, [])
})

test('click refuses links and form submits that leave the origin', async () => {
  const h = harness()
  const link = (href) => ({ getAttribute: (n) => (n === 'href' ? href : null) })
  h.elements['#in'] = h.el({ tag: 'SPAN', link: link('/mud?x=1') })
  h.elements['#out'] = h.el({ tag: 'A', link: link('https://elsewhere.test/') })
  h.elements['#proto'] = h.el({ tag: 'A', link: link('//elsewhere.test/x') })
  h.elements['#js'] = h.el({ tag: 'A', link: link('javascript:alert(1)') })
  const form = (action) => ({ getAttribute: (n) => (n === 'action' ? action : null) })
  h.elements['#submit-out'] = h.el({ form: form('https://elsewhere.test/post') })
  h.elements['#submit-override'] = h.el({ form: form('/ok'), attrs: { formaction: 'https://elsewhere.test/' } })
  h.elements['#submit-in'] = h.el({ form: form('/save') })
  h.elements['#plain-button'] = h.el({ attrs: { type: 'button' }, form: form('https://elsewhere.test/post') })

  assert.equal(await h.run({ action: 'click', selector: '#in' }), null)
  for (const sel of ['#out', '#proto', '#js', '#submit-out', '#submit-override']) {
    assert.match(await h.run({ action: 'click', selector: sel }), /^Refusing to click .* leaves the app/, sel)
  }
  assert.equal(await h.run({ action: 'click', selector: '#submit-in' }), null)
  assert.equal(await h.run({ action: 'click', selector: '#plain-button' }), null)
  assert.equal(h.log.filter(e => e[0] === 'click').length, 3)
})

test('click fails clearly on a disabled element', async () => {
  const h = harness()
  h.elements['#go'] = h.el({ disabled: true })
  assert.equal(await h.run({ action: 'click', selector: '#go' }), 'Element is disabled: #go')
  assert.equal(h.log.some(e => e[0] === 'click'), false)
})

test('hover fires pointer and mouse events', async () => {
  const h = harness()
  h.elements['.card'] = h.el({ tag: 'DIV' })
  assert.equal(await h.run({ action: 'hover', selector: '.card' }), null)
  assert.deepEqual(h.log.filter(e => e[0] === 'event').map(e => `${e[1]}:${e[2]}`), [
    'pointerover:true', 'pointerenter:false', 'mouseover:true', 'mouseenter:false', 'pointermove:true', 'mousemove:true'
  ])
})

test('type replaces the value one character at a time through the native setter', async () => {
  const h = harness()
  const input = h.field({ tag: 'INPUT' })
  input._value = 'old'
  h.elements['#q'] = input
  assert.equal(await h.run({ action: 'type', selector: '#q', text: 'hey' }), null)
  assert.equal(input._value, 'hey')
  assert.equal(h.log.some(e => e[0] === 'own-setter'), false)
  assert.deepEqual(h.log.filter(e => e[0] === 'value').map(e => e[1]), ['', 'h', 'he', 'hey'])
  assert.deepEqual(h.log.filter(e => e[0] === 'event').map(e => e[1]), ['input', 'input', 'input', 'input', 'change'])
  assert.equal(h.log.findIndex(e => e[0] === 'focus') < h.log.findIndex(e => e[0] === 'value'), true)
  assert.ok(h.clock > 0, 'typing is paced')

  const area = harness()
  area.elements.textarea = area.field({ tag: 'TEXTAREA' })
  assert.equal(await area.run({ action: 'type', selector: 'textarea', text: '' }), null)
  assert.equal(area.elements.textarea._value, '')
})

test('type refuses password, file and non-text targets', async () => {
  const h = harness()
  h.elements['#pw'] = h.field({ tag: 'INPUT', attrs: { type: 'password' } })
  h.elements['#file'] = h.field({ tag: 'INPUT', attrs: { type: 'FILE' } })
  h.elements['#box'] = h.field({ tag: 'INPUT', attrs: { type: 'checkbox' } })
  h.elements['#div'] = h.el({ tag: 'DIV' })
  h.elements['#ro'] = h.field({ tag: 'INPUT', attrs: { readonly: '' } })
  assert.equal(await h.run({ action: 'type', selector: '#pw', text: 'x' }), 'Refusing to type into a password field: #pw')
  assert.equal(await h.run({ action: 'type', selector: '#file', text: 'x' }), 'Refusing to type into a file input: #file')
  assert.equal(await h.run({ action: 'type', selector: '#box', text: 'x' }), 'Not a text field: #box')
  assert.equal(await h.run({ action: 'type', selector: '#div', text: 'x' }), 'Not a text field: #div')
  assert.equal(await h.run({ action: 'type', selector: '#ro', text: 'x' }), 'Field is read-only or disabled: #ro')
  assert.equal(h.log.some(e => e[0] === 'value'), false)
})

test('an aborted signal stops typing part way', async () => {
  const h = harness()
  const input = h.field({ tag: 'INPUT' })
  h.elements['#q'] = input
  const controller = new AbortController()
  const base = h.sleep
  h.sleep = async (ms) => { await base(ms); if (input._value === 'ab') controller.abort() }
  assert.equal(await h.run({ action: 'type', selector: '#q', text: 'abcdef' }, { signal: controller.signal }), null)
  assert.equal(input._value, 'ab')
  assert.equal(h.log.some(e => e[1] === 'change'), false)
})

test('scroll moves to an element, the top, the bottom or a point', async () => {
  const h = harness()
  h.elements['#footer'] = h.el({ tag: 'FOOTER' })
  assert.equal(await h.run({ action: 'scroll', selector: '#footer' }), null)
  assert.equal(await h.run({ action: 'scroll', to: 'top' }), null)
  assert.equal(await h.run({ action: 'scroll', to: 'bottom' }), null)
  assert.equal(await h.run({ action: 'scroll', to: { x: 10, y: 400 } }), null)
  assert.deepEqual(h.log, [
    ['scrollIntoView', { block: 'center', behavior: 'smooth' }],
    ['scrollTo', { top: 0, behavior: 'smooth' }],
    ['scrollTo', { top: 5000, behavior: 'smooth' }],
    ['scrollTo', { left: 10, top: 400, behavior: 'smooth' }]
  ])
})
