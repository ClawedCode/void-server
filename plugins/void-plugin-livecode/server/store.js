// Session, pending suggestions and blocked submitters in data/void-plugin-livecode/state.json (0600). Every
// change is one serialized read-modify-write (updateJson), so a suggestion is checked against the live session,
// the submissions switch, the block list and the pending cap in the same step that stores it.
//
// state: { version: 1, session, pending: [...], blocked: [...] }
//   session  null, or { id, title, openedAt, submissions, obsToken, latest }; latest is the last approved
//            suggestion of this session ({ id, text, name, approvedAt }) or null
//   pending  { id, text, name, signals, submitter, ipHash, at }, oldest first
//   blocked  { submitter, ipHash, at }
const crypto = require('crypto')

const MAX_PENDING = 200
const MAX_BLOCKED = 1000
const FILE_MODE = 0o600
const EMPTY = { version: 1, session: null, pending: [], blocked: [] }

const newId = () => `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`
const newToken = () => crypto.randomBytes(24).toString('base64url')

function createStore ({ file, lib }) {
  const { readJson, updateJson, HttpError } = lib

  const read = async () => ({ ...EMPTY, ...(await readJson(file, EMPTY)) })

  // Applies fn(state) -> { state, result } and resolves to result
  const change = async (fn) => {
    let result
    await updateJson(file, EMPTY, (current) => {
      const next = fn({ ...EMPTY, ...current })
      result = next.result
      return next.state
    }, { mode: FILE_MODE })
    return result
  }

  const liveSession = (state) => {
    if (!state.session) throw new HttpError(409, 'No live session')
    return state.session
  }

  // Changes the live session (409 without one) and resolves to the updated session
  const changeSession = (fn) => change((state) => {
    const session = { ...liveSession(state), ...fn(state.session) }
    return { state: { ...state, session }, result: session }
  })

  const findPending = (state, id) => {
    const item = state.pending.find(p => p.id === id)
    if (!item) throw new HttpError(404, 'No such pending suggestion')
    return item
  }

  const isBlocked = (state, { submitter, issuedAt, ipHash }) => state.blocked.some(b =>
    b.submitter === submitter || (b.ipHash === ipHash && issuedAt >= Date.parse(b.at)))

  return {
    read,

    openSession: (title) => change((state) => {
      if (state.session) throw new HttpError(409, 'A session is already live')
      const session = { id: newId(), title, openedAt: new Date().toISOString(), submissions: false, obsToken: newToken(), latest: null }
      return { state: { ...state, session }, result: session }
    }),

    // Resolves to the closed session and how many suggestions are still pending
    closeSession: () => change((state) => {
      const session = liveSession(state)
      return { state: { ...state, session: null }, result: { session, pending: state.pending.length } }
    }),

    setSubmissions: (open) => changeSession(() => ({ submissions: open })),

    rotateToken: () => changeSession(() => ({ obsToken: newToken() })),

    // An audience suggestion: 404 without a live session, 403 while submissions are off or the submitter is
    // blocked, 503 when the pending list is full
    submit: (suggestion) => change((state) => {
      if (!state.session) throw new HttpError(404, 'No live session')
      if (!state.session.submissions) throw new HttpError(403, 'Suggestions are closed right now')
      if (isBlocked(state, suggestion)) throw new HttpError(403, 'Your suggestions are not accepted')
      if (state.pending.length >= MAX_PENDING) throw new HttpError(503, 'Too many suggestions are waiting; try again later')
      const { text, name, signals, submitter, ipHash } = suggestion
      const item = { id: newId(), text, name, signals, submitter, ipHash, at: new Date().toISOString() }
      return { state: { ...state, pending: [...state.pending, item] }, result: item }
    }),

    // A pending suggestion (404 if there is none) and the session it would be approved into
    pendingItem: async (id) => {
      const state = await read()
      return { item: findPending(state, id), session: state.session }
    },

    // Removes an approved suggestion from pending and shows it as the session's latest (when one is live)
    markApproved: (id, latest) => change((state) => {
      findPending(state, id)
      const session = state.session && { ...state.session, latest }
      return { state: { ...state, session, pending: state.pending.filter(p => p.id !== id) }, result: null }
    }),

    reject: (id) => change((state) => {
      const item = findPending(state, id)
      return { state: { ...state, pending: state.pending.filter(p => p.id !== id) }, result: item }
    }),

    clear: () => change((state) => ({ state: { ...state, pending: [] }, result: state.pending.length })),

    // Blocks the submitter of a pending suggestion and drops all of their pending suggestions
    block: (id) => change((state) => {
      const { submitter, ipHash } = findPending(state, id)
      const pending = state.pending.filter(p => p.submitter !== submitter)
      const entry = { submitter, ipHash, at: new Date().toISOString() }
      const blocked = [...state.blocked.filter(b => b.submitter !== submitter), entry].slice(-MAX_BLOCKED)
      return { state: { ...state, pending, blocked }, result: { submitter, removed: state.pending.length - pending.length } }
    }),

    unblock: (submitter) => change((state) => {
      if (!state.blocked.some(b => b.submitter === submitter)) throw new HttpError(404, 'Not blocked')
      return { state: { ...state, blocked: state.blocked.filter(b => b.submitter !== submitter) }, result: null }
    })
  }
}

module.exports = { createStore }
