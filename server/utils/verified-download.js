// Pinned, SHA-256-verified download shared by the managed runtimes (Splash) and the ffmpeg installer.
// The file streams to `<dest>.partial` while it is hashed and only appears at `dest` once the digest matches.
const crypto = require('crypto');
const fs = require('fs');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

const isHttps = (url) => typeof url === 'string' && url.startsWith('https://');
const MAX_REDIRECTS = 5;

// Whether a URL's host is one of `hosts` or below one of them (a host list ['hf.co'] allows cdn.hf.co)
const hostAllowed = (url, hosts) => {
  const host = new URL(url).hostname.toLowerCase();
  return hosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
};

// With allowedHosts, every redirect is followed by hand and must stay on https and on those hosts; without,
// fetch follows them and only the final URL is checked for https
const fetchPinned = async (url, { fetch, signal, allowedHosts }) => {
  if (!allowedHosts) {
    const res = await fetch(url, { signal, redirect: 'follow' });
    // fetch follows redirects across protocols; a pinned download must stay on https throughout.
    if (res.url && !isHttps(res.url)) throw new Error('Download was redirected off https');
    return res;
  }
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isHttps(current)) throw new Error('Download was redirected off https');
    if (!hostAllowed(current, allowedHosts)) throw new Error(`Download was redirected to an unexpected host: ${new URL(current).hostname}`);
    const res = await fetch(current, { signal, redirect: 'manual' });
    const location = res.status >= 300 && res.status < 400 ? res.headers?.get?.('location') : null;
    if (!location) return res;
    await res.body?.cancel?.().catch(() => null);
    current = new URL(location, current).href;
  }
  throw new Error('Download was redirected too many times');
};

/**
 * @param {string} url https URL of the pinned artifact
 * @param {string} dest final path; written only after verification
 * @param {object} opts
 * @param {string} opts.sha256 expected lowercase hex digest
 * @param {Function} [opts.fetch] fetch implementation (injected by tests)
 * @param {AbortSignal} [opts.signal]
 * @param {(seen: number, total: number) => void} [opts.onProgress] called per chunk; total is 0 when unknown
 * @param {number} [opts.maxBytes] stop as soon as more than this many bytes arrive
 * @param {string[]} [opts.allowedHosts] the hosts (and their subdomains) the URL and every redirect may use
 */
async function downloadVerified(url, dest, { sha256, fetch = globalThis.fetch, signal, onProgress = () => {}, maxBytes, allowedHosts } = {}) {
  if (!isHttps(url)) throw new Error(`Refusing to download from a non-https URL: ${url}`);
  if (!/^[0-9a-f]{64}$/.test(sha256 || '')) throw new Error('A pinned SHA-256 is required for downloads');

  const res = await fetchPinned(url, { fetch, signal, allowedHosts });
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
  const total = Number(res.headers?.get?.('content-length')) || 0;
  const tooLarge = () => new Error(`Download is larger than the expected ${maxBytes} bytes`);
  if (maxBytes && total > maxBytes) {
    await res.body?.cancel?.().catch(() => null);
    throw tooLarge();
  }

  const partial = `${dest}.partial`;
  const hash = crypto.createHash('sha256');
  let seen = 0;
  const hasher = new Transform({
    transform(chunk, _enc, cb) {
      seen += chunk.length;
      if (maxBytes && seen > maxBytes) return cb(tooLarge());
      hash.update(chunk);
      onProgress(seen, total);
      cb(null, chunk);
    },
  });

  await pipeline(Readable.from(res.body), hasher, fs.createWriteStream(partial), { signal })
    .catch((err) => { fs.rmSync(partial, { force: true }); throw err; });

  const digest = hash.digest('hex');
  if (digest !== sha256) {
    fs.rmSync(partial, { force: true });
    throw new Error(`Downloaded file failed SHA-256 verification (expected ${sha256}, got ${digest})`);
  }
  fs.renameSync(partial, dest);
  return dest;
}

module.exports = { downloadVerified };
