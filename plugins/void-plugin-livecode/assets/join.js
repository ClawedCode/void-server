// Audience page: shows whether the live session takes suggestions and sends one. Text from the server is only
// ever set as textContent. The submitter cookie is set by the server (HttpOnly); this script never sees it.
(function () {
  'use strict'
  var api = document.body.dataset.api
  var REFRESH_MS = 15000
  var el = function (id) { return document.getElementById(id) }
  var status = el('status')
  var form = el('form')
  var send = el('send')

  var show = function (session) {
    if (!session) {
      el('title').textContent = 'Suggest an idea'
      status.textContent = 'There is no live session right now.'
      form.hidden = true
      return
    }
    el('title').textContent = session.title
    status.textContent = session.submissions ? 'Send a suggestion for the stream.' : 'Suggestions are closed right now.'
    form.hidden = !session.submissions
  }

  var refresh = function () {
    return fetch(api + '/audience/status', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (res) { return res.ok ? res.json() : null })
      .then(function (body) { show(body && body.session) })
      .catch(function () { status.textContent = 'Could not reach the server.' })
  }

  var loop = function () {
    var wait = function () { setTimeout(loop, REFRESH_MS) }
    if (document.visibilityState === 'visible' && !send.disabled) refresh().then(wait)
    else wait()
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault()
    var body = { text: el('text').value }
    if (el('name').value.trim()) body.name = el('name').value
    send.disabled = true
    fetch(api + '/audience/suggestions', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
      .then(function (res) {
        return res.json().catch(function () { return {} }).then(function (data) {
          if (res.ok) {
            el('text').value = ''
            status.textContent = 'Thanks! The streamer will see your suggestion.'
          } else {
            status.textContent = data.error || 'Your suggestion was not accepted.'
          }
        })
      })
      .catch(function () { status.textContent = 'Could not reach the server.' })
      .then(function () { send.disabled = false })
  })

  refresh().then(function () { setTimeout(loop, REFRESH_MS) })
})()
