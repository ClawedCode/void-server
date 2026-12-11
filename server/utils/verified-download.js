// Pinned, SHA-256-verified download shared by the managed runtimes (Splash) and the ffmpeg installer.
// The file streams to `<dest>.partial` while it is hashed and only appears at `dest` once the digest matches.
const crypto = require('crypto');
const fs = require('fs');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

const isHttps = (url) => typeof url === 'string' && url.startsWith('https://');

/**
 * @param {string} url https URL of the pinned artifact
 * @param {string} dest final path; written only after verification
 * @param {object} opts
 * @param {string} opts.sha256 expected lowercase hex digest
 * @param {Function} [opts.fetch] fetch implementation (injected by tests)
 * @param {AbortSignal} [opts.signal]
 * @param {(seen: number, total: number) => void} [opts.onProgress] called per chunk; total is 0 when unknown
 */
async function downloadVerified(url, dest, { sha256, fetch = globalThis.fetch, signal, onProgress = () => {} } = {}) {
  if (!isHttps(url)) throw new Error(`Refusing to download from a non-https URL: ${url}`);
  if (!/^[0-9a-f]{64}$/.test(sha256 || '')) throw new Error('A pinned SHA-256 is required for downloads');

  const res = await fetch(url, { signal, redirect: 'follow' });
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
  // fetch follows redirects across protocols; a pinned download must stay on https throughout.
  if (res.url && !isHttps(res.url)) throw new Error('Download was redirected off https');
  const total = Number(res.headers?.get?.('content-length')) || 0;

  const partial = `${dest}.partial`;
  const hash = crypto.createHash('sha256');
  let seen = 0;
  const hasher = new Transform({
    transform(chunk, _enc, cb) {
      hash.update(chunk);
      seen += chunk.length;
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
