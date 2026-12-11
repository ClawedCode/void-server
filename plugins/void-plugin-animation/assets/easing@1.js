// @asset easing@1
// Easing curves on t in [0, 1] and a seamless loop phase helper.

const easing = Object.freeze({
  linear: (t) => t,
  inQuad: (t) => t * t,
  outQuad: (t) => 1 - (1 - t) * (1 - t),
  inOutQuad: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  inOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
  // 0 -> 1 -> 0 over one period, eased at both ends
  pingPong: (t) => (1 - Math.cos(2 * Math.PI * t)) / 2
})

// Phase in [0, 1) of time t for a loop of `period` seconds
function loopPhase (t, period) {
  return ((t % period) + period) % period / period
}
