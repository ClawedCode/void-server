// OBS overlay: polls the overlay state with the session token from the URL fragment (#<token>, never sent to
// the server in the URL) and shows the session title and the latest approved suggestion. Hidden whenever there
// is nothing to show. Text from the server is only ever set as textContent.
(function () {
  'use strict'
  var api = document.body.dataset.api
  var POLL_MS = 3000
  var IDLE_POLL_MS = 10000
  var token = location.hash.slice(1)
  var el = function (id) { return document.getElementById(id) }

  // Shows the state (or hides the overlay for null) and returns how long to wait before the next poll
  var show = function (state) {
    el('overlay').hidden = !state
    if (!state) return IDLE_POLL_MS
    el('title').textContent = state.title
    el('latest').hidden = !state.latest
    el('text').textContent = state.latest ? state.latest.text : ''
    el('name').textContent = state.latest && state.latest.name ? '— ' + state.latest.name : ''
    return POLL_MS
  }

  var poll = function () {
    fetch(api + '/obs/state', { headers: { 'X-Livecode-Token': token }, cache: 'no-store' })
      .then(function (res) { return res.ok ? res.json() : null })
      .then(show, function () { return show(null) })
      .then(function (wait) { setTimeout(poll, wait) })
  }

  if (token) poll()
})()
