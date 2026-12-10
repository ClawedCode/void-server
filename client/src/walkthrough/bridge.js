// Frame side of the walkthrough protocol. `win` is injectable for tests.
// `actions` and `getState` are ref-like ({ current }) so they can change between renders.
export const isWalkthroughFrame = (win) =>
  win.parent !== win && new URLSearchParams(win.location.search).get('walkthrough') === '1'

export const createBridge = ({ win, actions, getState }) => {
  const origin = win.location.origin
  const post = (msg) => win.parent.postMessage(msg, origin)

  const onMessage = async (event) => {
    if (event.origin !== origin) return
    const msg = event.data
    if (!msg || typeof msg !== 'object') return
    if (msg.type === 'walkthrough:command') {
      const fn = Object.hasOwn(actions.current, msg.action) ? actions.current[msg.action] : null
      if (typeof fn !== 'function') return post({ type: 'walkthrough:response', id: msg.id, ok: false, error: `Unknown action: ${msg.action}` })
      const out = await Promise.resolve()
        .then(() => fn(msg.args || {}))
        .then(result => ({ ok: true, result }), err => ({ ok: false, error: err?.message || String(err) }))
      post({ type: 'walkthrough:response', id: msg.id, ...out })
    } else if (msg.type === 'walkthrough:query') {
      post({ type: 'walkthrough:state', id: msg.id, state: getState.current() })
    }
  }

  return {
    start: () => {
      win.addEventListener('message', onMessage)
      post({ type: 'walkthrough:ready', actions: Object.keys(actions.current) })
    },
    stop: () => win.removeEventListener('message', onMessage),
    emit: (name, data) => post({ type: 'walkthrough:event', name, data })
  }
}
