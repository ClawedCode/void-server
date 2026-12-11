// Repeating timer for views. Ticks are skipped while the tab is hidden, so background tabs don't
// poll; one missed tick runs when the tab becomes visible again. Returns a stop function.
// Views call this rather than setInterval (lint enforces it); return its stop function from an effect.
export const startInterval = (
  fn,
  ms,
  { immediate = false, document: doc = globalThis.document } = {}
) => {
  let missed = false;
  const tick = () => {
    if (doc?.hidden) {
      missed = true;
      return;
    }
    fn();
  };
  const onVisibility = () => {
    if (doc.hidden || !missed) return;
    missed = false;
    fn();
  };
  // eslint-disable-next-line no-restricted-globals -- the one sanctioned setInterval
  const id = setInterval(tick, ms);
  doc?.addEventListener('visibilitychange', onVisibility);
  if (immediate) tick();
  return () => {
    clearInterval(id);
    doc?.removeEventListener('visibilitychange', onVisibility);
  };
};
