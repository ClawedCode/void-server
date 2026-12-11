// Image input for AI calls: one validator shared by the call chain and plugin AI.
// The format is read from the file's magic bytes only; a file name, extension or claimed MIME type is never trusted.
// A `path` must resolve inside the data directory or an explicit allowed root (symlinks are followed and re-checked).
const fs = require('fs');
const { DATA_DIR } = require('../../utils/data-dir');
const { isInside, resolveInside } = require('../../lib/safe-path');

const MAX_IMAGES = 8;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const FORMATS = 'png, jpeg, webp or gif';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const startsWith = (buf, sig, at = 0) => buf.length >= at + sig.length && buf.subarray(at, at + sig.length).equals(sig);
const ascii = (s) => Buffer.from(s, 'latin1');

// Bytes -> 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | null.
const sniffImageType = (buf) => {
  if (!Buffer.isBuffer(buf)) return null;
  if (startsWith(buf, PNG_SIG)) return 'image/png';
  if (startsWith(buf, Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (startsWith(buf, ascii('GIF87a')) || startsWith(buf, ascii('GIF89a'))) return 'image/gif';
  if (startsWith(buf, ascii('RIFF')) && startsWith(buf, ascii('WEBP'), 8)) return 'image/webp';
  return null;
};

const DATA_URL = /^data:[^;,]*;base64,/i;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const mib = (n) => `${Math.round((n / (1024 * 1024)) * 10) / 10} MiB`;

const bad = (i, error) => ({ ok: false, error: `Image ${i + 1}: ${error}` });

// A base64 string (optionally a data URL) -> { ok, data } without decoding anything over the cap.
const decodeBase64 = (text, i, maxBytes) => {
  const body = text.replace(DATA_URL, '').replace(/\s+/g, '');
  if (!body || body.length % 4 !== 0 || !BASE64.test(body)) return bad(i, 'data is not valid base64');
  if ((body.length / 4) * 3 > maxBytes + 2) return bad(i, `larger than ${mib(maxBytes)}`);
  return { ok: true, data: Buffer.from(body, 'base64') };
};

const realRoots = (roots) => roots.filter((r) => fs.existsSync(r)).map((r) => fs.realpathSync(r));

// { path } -> { ok, data }: contained in an allowed root before and after following symlinks, a regular file, under the cap.
const readContained = (p, i, roots, maxBytes) => {
  if (typeof p !== 'string' || !p || p.includes('\0')) return bad(i, 'path must be a non-empty string');
  const root = roots.find((r) => isInside(r, p));
  if (!root) return bad(i, 'path is outside the allowed directories');
  const target = resolveInside(root, p);
  if (!fs.existsSync(target)) return bad(i, 'file not found');
  const real = fs.realpathSync(target);
  if (!realRoots(roots).some((r) => isInside(r, real))) return bad(i, 'path is outside the allowed directories');
  const stat = fs.statSync(real);
  if (!stat.isFile()) return bad(i, 'path is not a file');
  if (stat.size > maxBytes) return bad(i, `larger than ${mib(maxBytes)}`);
  return { ok: true, data: fs.readFileSync(real) };
};

const bytesOf = (entry, i, { roots, maxBytes }) => {
  if (!entry || typeof entry !== 'object') return bad(i, 'each image must be an object with data or a path');
  const hasData = entry.data !== undefined && entry.data !== null;
  const hasPath = entry.path !== undefined && entry.path !== null;
  if (hasData === hasPath) return bad(i, 'give either data or a path');
  if (hasPath) return readContained(entry.path, i, roots, maxBytes);
  if (Buffer.isBuffer(entry.data)) return { ok: true, data: entry.data };
  if (entry.data instanceof Uint8Array) return { ok: true, data: Buffer.from(entry.data) };
  if (typeof entry.data === 'string') return decodeBase64(entry.data, i, maxBytes);
  return bad(i, 'data must be a Buffer or a base64 string');
};

// images: [{ data: Buffer|base64|data URL, mimeType? }] | [{ path }] ->
//   { ok: true, images: [{ mimeType, data: Buffer, base64, bytes }] } | { ok: false, error }.
// roots: directories a `path` may resolve into (default: the data directory).
const normalizeImages = (images, { roots = [DATA_DIR], maxBytes = MAX_IMAGE_BYTES, maxCount = MAX_IMAGES } = {}) => {
  if (images === undefined || images === null) return { ok: true, images: [] };
  if (!Array.isArray(images)) return { ok: false, error: 'images must be an array' };
  if (images.length > maxCount) {
    return { ok: false, error: `At most ${maxCount} image${maxCount === 1 ? '' : 's'} per call (got ${images.length})` };
  }
  const out = [];
  for (const [i, entry] of images.entries()) {
    const read = bytesOf(entry, i, { roots, maxBytes });
    if (!read.ok) return read;
    if (read.data.length > maxBytes) return bad(i, `larger than ${mib(maxBytes)}`);
    const mimeType = sniffImageType(read.data);
    if (!mimeType) return bad(i, `not a ${FORMATS} image`);
    out.push({ mimeType, data: read.data, base64: read.data.toString('base64'), bytes: read.data.length });
  }
  return { ok: true, images: out };
};

module.exports = { sniffImageType, normalizeImages, MAX_IMAGES, MAX_IMAGE_BYTES };
