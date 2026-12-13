// Polls a condition the code under test settles by itself (a broadcast it sends, a file it writes) until it
// holds, failing by name if it never does. Wait on the very thing an assertion reads, not on a step before it.
const assert = require('node:assert/strict')

const until = async (check, label, timeoutMs = 10_000) => {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline;) {
    if (await check()) return
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.fail(`timed out waiting for ${label}`)
}

module.exports = { until }
