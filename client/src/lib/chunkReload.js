// Loading a lazily imported page when the build it came from may have been replaced.
// Plain logic (no React) so it can be tested under node; lazyWithReload.js wraps it in React.lazy.
//
// A failed import is retried once. If it still fails, the error looks like a module fetch failure
// and the server now serves a different build, the chunk is stale: the page reloads once to pick up
// the new build. A sessionStorage guard allows one automatic reload until a page loads successfully,
// so a chunk that is genuinely broken surfaces as an error instead of a reload loop.

export const RELOAD_GUARD_KEY = 'void:stale-chunk-reload';

// Module fetch failures as Chromium, Firefox and WebKit word them, plus Vite's CSS preload failure.
const CHUNK_ERROR =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Expected a JavaScript(-or-Wasm)? module script|is not a valid JavaScript MIME type/i;

export const isChunkLoadError = err =>
  Boolean(err) && (err.name === 'ChunkLoadError' || CHUNK_ERROR.test(String(err.message ?? '')));

// <script src> values in an HTML document, sorted.
export const entryScripts = html =>
  [...String(html).matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/gi)].map(m => m[1]).sort();

// True when the server's index.html loads a script the running page doesn't have, i.e. a new build
// was deployed. Anything that can't be determined (offline, server restarting) counts as unchanged.
export const buildChanged = async ({
  fetchImpl = globalThis.fetch,
  doc = globalThis.document,
} = {}) => {
  const res = await Promise.resolve()
    .then(() => fetchImpl('/', { cache: 'no-store', headers: { Accept: 'text/html' } }))
    .catch(() => null);
  if (!res?.ok) return false;
  const served = entryScripts(await res.text().catch(() => ''));
  if (!served.length) return false;
  const running = new Set([...doc.querySelectorAll('script[src]')].map(s => s.getAttribute('src')));
  return served.some(src => !running.has(src));
};

// Storage can throw (disabled storage, privacy modes); without it the reload can't be guarded.
const guard = storage => ({
  isSet: () => {
    try {
      return storage.getItem(RELOAD_GUARD_KEY) !== null;
    } catch {
      return null;
    }
  },
  set: () => {
    try {
      storage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
      return true;
    } catch {
      return false;
    }
  },
  clear: () => {
    try {
      storage.removeItem(RELOAD_GUARD_KEY);
    } catch {
      // nothing to clear
    }
  },
});

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export const loadWithReload = (
  importFn,
  {
    storage = globalThis.sessionStorage,
    reload = () => globalThis.location.reload(),
    isBuildChanged = buildChanged,
    sleep = wait,
    retryDelayMs = 500,
  } = {}
) => {
  const g = guard(storage);
  const attempt = () =>
    importFn().then(mod => {
      g.clear();
      return mod;
    });

  return attempt()
    .catch(() => sleep(retryDelayMs).then(attempt))
    .catch(async err => {
      if (!isChunkLoadError(err)) throw err;
      if (g.isSet() !== false) throw err; // already reloaded this session, or storage unusable
      if (!(await isBuildChanged())) throw err;
      if (!g.set()) throw err;
      reload();
      // Keep the Suspense fallback up while the browser reloads
      return new Promise(() => {});
    });
};
