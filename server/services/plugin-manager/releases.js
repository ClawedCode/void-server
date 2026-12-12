/**
 * Plugin manager: GitHub releases (latest-release lookup, release zip URLs, version comparison) and
 * file downloads.
 */

const fs = require('fs');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

// Rate limit backoff tracking
let rateLimitedUntil = 0;
const RATE_LIMIT_BACKOFF = 60 * 1000; // 1 minute backoff after rate limit

// Every request has a deadline and a size cap, so a slow or endless response cannot hang an install
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;
const LOOKUP_TIMEOUT_MS = 15 * 1000;
const MAX_LOOKUP_BYTES = 1024 * 1024;

const isHttpUrl = (url) => /^https?:\/\//i.test(url);

// A fetch body (web stream) as a Node stream that is torn down with the pipeline
const nodeStream = (body) => (body instanceof Readable ? body : Readable.fromWeb(body));

// Passes bytes through until more than maxBytes have gone by, then fails the stream
const capBytes = (maxBytes) => {
  let seen = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      seen += chunk.length;
      callback(seen > maxBytes ? new Error(`larger than ${maxBytes} bytes`) : null, chunk);
    }
  });
};

// A response body as text, refusing more than maxBytes
const readCapped = async (body, maxBytes) => {
  const chunks = [];
  let size = 0;
  for await (const chunk of nodeStream(body)) {
    size += chunk.length;
    if (size > maxBytes) throw new Error(`larger than ${maxBytes} bytes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
};

// JSON.parse that answers null instead of throwing
const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

// fetch that resolves with { error } instead of rejecting (network failure, timeout)
const safeFetch = (url, options) => fetch(url, options).catch(error => ({ error }));

/**
 * Build GitHub release zip URL from repository URL and version
 * @param {string} repoUrl - GitHub repository URL
 * @param {string} version - Version tag (e.g., "1.0.0")
 * @returns {string} Release zip URL
 */
const buildReleaseUrl = (repoUrl, version) => {
  // Extract user/repo from various URL formats
  const match = repoUrl.match(/github\.com[/:]([^/]+\/[^/.]+)/);
  const repoPath = match ? match[1] : null;

  if (!repoPath) {
    // Fallback: try to clean up URL directly
    let baseUrl = repoUrl
      .replace('git@github.com:', 'https://github.com/')
      .replace(/\.git$/, '')
      .replace(/\/archive\/.*$/, '');
    const vPrefix = version.startsWith('v') ? '' : 'v';
    return `${baseUrl}/archive/refs/tags/${vPrefix}${version}.zip`;
  }

  const vPrefix = version.startsWith('v') ? '' : 'v';
  return `https://github.com/${repoPath}/archive/refs/tags/${vPrefix}${version}.zip`;
};

/**
 * Download a file over http(s) with a deadline and a size cap. A partial file is removed on failure.
 * @param {string} url - URL to download (redirects are followed)
 * @param {string} destPath - Destination file path
 * @param {Object} [options]
 * @param {number} [options.timeoutMs] - Deadline for the whole download
 * @param {number} [options.maxBytes] - Largest accepted file
 * @returns {Promise<{success: boolean, error?: string}>}
 */
const downloadFile = async (url, destPath, { timeoutMs = DOWNLOAD_TIMEOUT_MS, maxBytes = MAX_DOWNLOAD_BYTES } = {}) => {
  if (!isHttpUrl(url)) {
    return { success: false, error: 'Only http(s) URLs can be downloaded' };
  }
  const signal = AbortSignal.timeout(timeoutMs);
  const response = await safeFetch(url, { signal, redirect: 'follow', headers: { 'User-Agent': 'void-server' } });
  if (response.error) {
    return { success: false, error: `Download error: ${response.error.message}` };
  }
  if (response.status !== 200) {
    return { success: false, error: `HTTP ${response.status}: ${response.statusText}` };
  }
  if (Number(response.headers.get('content-length')) > maxBytes) {
    return { success: false, error: `Download error: larger than ${maxBytes} bytes` };
  }

  const failed = await pipeline(nodeStream(response.body), capBytes(maxBytes), fs.createWriteStream(destPath), { signal })
    .then(() => null, err => err);
  if (failed) {
    fs.rmSync(destPath, { force: true });
    return { success: false, error: `Download error: ${failed.message}` };
  }
  // Verify file exists and has content
  if (!fs.existsSync(destPath) || fs.statSync(destPath).size === 0) {
    return { success: false, error: 'Downloaded file is empty or missing' };
  }
  return { success: true };
};

/**
 * Fetch latest release version from GitHub API
 * @param {string} repoUrl - GitHub repository URL (git@ or https://)
 * @returns {Promise<{success: boolean, version?: string, releaseUrl?: string, error?: string}>}
 */
const fetchLatestVersion = async (repoUrl) => {
  // Convert git URL to API URL
  // git@github.com:user/repo.git -> api.github.com/repos/user/repo/releases/latest
  // https://github.com/user/repo -> api.github.com/repos/user/repo/releases/latest
  let apiPath;
  if (repoUrl.startsWith('git@github.com:')) {
    apiPath = repoUrl.replace('git@github.com:', '').replace(/\.git$/, '');
  } else if (repoUrl.includes('github.com/')) {
    const match = repoUrl.match(/github\.com\/([^/]+\/[^/.]+)/);
    apiPath = match ? match[1] : null;
  }

  if (!apiPath) {
    return { success: false, error: 'Could not parse GitHub URL' };
  }

  const apiUrl = `https://api.github.com/repos/${apiPath}/releases/latest`;

  // Check if we're in rate limit backoff
  if (Date.now() < rateLimitedUntil) {
    console.log(`⏳ Skipping API call (rate limit backoff): ${apiUrl}`);
    return { success: false, error: 'GitHub API rate limit exceeded', rateLimited: true };
  }

  console.log(`🔍 Checking plugin version: ${apiUrl}`);

  const response = await safeFetch(apiUrl, {
    signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    headers: {
      'User-Agent': 'void-server',
      'Accept': 'application/vnd.github.v3+json'
    }
  });
  if (response.error) {
    return { success: false, error: response.error.message };
  }

  // Handle rate limiting
  if (response.status === 403 || response.status === 429) {
    console.log(`⚠️ Rate limited (${response.status}) for: ${apiUrl}`);
    rateLimitedUntil = Date.now() + RATE_LIMIT_BACKOFF;
    return { success: false, error: 'GitHub API rate limit exceeded', rateLimited: true };
  }

  // Handle no releases
  if (response.status === 404) {
    return { success: false, error: 'No releases found' };
  }

  if (response.status !== 200) {
    return { success: false, error: `GitHub API returned ${response.status}` };
  }

  const body = await readCapped(response.body, MAX_LOOKUP_BYTES).catch(error => ({ error }));
  if (body.error) {
    return { success: false, error: `GitHub API response unreadable: ${body.error.message}` };
  }
  const release = parseJson(body);
  if (!release || typeof release !== 'object') {
    return { success: false, error: 'GitHub API returned invalid JSON' };
  }
  const version = typeof release.tag_name === 'string' ? release.tag_name.replace(/^v/, '') || null : null;
  return {
    success: true,
    version,
    releaseUrl: release.html_url,
    zipUrl: release.zipball_url
  };
};

/**
 * Compare semantic versions
 * @param {string} v1 - First version
 * @param {string} v2 - Second version
 * @returns {number} -1 if v1 < v2, 0 if equal, 1 if v1 > v2
 */
const compareVersions = (v1, v2) => {
  if (!v1 || !v2) return 0;

  const parts1 = v1.replace(/^v/, '').split('.').map(Number);
  const parts2 = v2.replace(/^v/, '').split('.').map(Number);

  for (let i = 0; i < Math.max(parts1.length, parts2.length); i++) {
    const p1 = parts1[i] || 0;
    const p2 = parts2[i] || 0;
    if (p1 > p2) return 1;
    if (p1 < p2) return -1;
  }
  return 0;
};

module.exports = { buildReleaseUrl, downloadFile, fetchLatestVersion, compareVersions };
