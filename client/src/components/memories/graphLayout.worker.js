// Runs the memory graph force layout (lib/graphLayout.js) off the main thread. Messages in:
// { type: 'start', count, edges, groups, groupCount } and { type: 'stop' }. Messages out: { type: 'tick', positions,
// alpha, done } about every frame's worth of steps, positions as a transferred Float32Array of x, y, z.
import { createLayoutState, layoutStep, ALPHA_MIN } from '../../lib/graphLayout.js';

const SLICE_MS = 14;
let run = 0;

const post = (state, done) => {
  const positions = state.pos.slice();
  self.postMessage({ type: 'tick', positions, alpha: state.alpha, done }, [positions.buffer]);
};

const work = (state, id) => {
  if (id !== run) return;
  const started = performance.now();
  while (state.alpha > ALPHA_MIN && performance.now() - started < SLICE_MS) layoutStep(state);
  const done = state.alpha <= ALPHA_MIN;
  post(state, done);
  if (!done) setTimeout(() => work(state, id), 0);
};

self.onmessage = event => {
  const message = event.data;
  run++;
  if (message.type !== 'start') return;
  const state = createLayoutState(message);
  post(state, false);
  work(state, run);
};
