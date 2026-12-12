/**
 * Plugin manager: GitHub releases (latest-release lookup, release zip URLs, version comparison) and
 * file downloads.
 */

const fs = require('fs');
const https = require('https');
const http = require('http');

// Rate limit backoff tracking
let rateLimitedUntil = 0;
const RATE_LIMIT_BACKOFF = 60 * 1000; // 1 minute backoff after rate limit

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
 * Download a file from URL using Node.js native https (cross-platform)
 * @param {string} url - URL to download
 * @param {string} destPath - Destination file path
 * @returns {Promise<{success: boolean, error?: string}>}
 */
const downloadFile = (url, destPath) => {
  return new Promise((resolve) => {
    const protocol = url.startsWith('https') ? https : http;
    const file = fs.createWriteStream(destPath);
    let redirectCount = 0;
    const maxRedirects = 10;

    const makeRequest = (requestUrl) => {
      protocol.get(requestUrl, (response) => {
        // Handle redirects
        if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
          redirectCount++;
          if (redirectCount > maxRedirects) {
            file.close();
            fs.unlinkSync(destPath);
            return resolve({ success: false, error: 'Too many redirects' });
          }
          const redirectUrl = response.headers.location.startsWith('http')
            ? response.headers.location
            : new URL(response.headers.location, requestUrl).href;
          return makeRequest(redirectUrl);
        }

        if (response.statusCode !== 200) {
          file.close();
          fs.unlinkSync(destPath);
          return resolve({ success: false, error: `HTTP ${response.statusCode}: ${response.statusMessage}` });
        }

        response.pipe(file);

        file.on('finish', () => {
          file.close();
          // Verify file exists and has content
          if (!fs.existsSync(destPath) || fs.statSync(destPath).size === 0) {
            return resolve({ success: false, error: 'Downloaded file is empty or missing' });
          }
          resolve({ success: true });
        });
      }).on('error', (err) => {
        file.close();
        if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
        resolve({ success: false, error: `Download error: ${err.message}` });
      });
    };

    makeRequest(url);
  });
};

/**
 * Fetch latest release version from GitHub API
 * @param {string} repoUrl - GitHub repository URL (git@ or https://)
 * @returns {Promise<{success: boolean, version?: string, releaseUrl?: string, error?: string}>}
 */
const fetchLatestVersion = (repoUrl) => {
  return new Promise((resolve) => {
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
      return resolve({ success: false, error: 'Could not parse GitHub URL' });
    }

    const options = {
      hostname: 'api.github.com',
      path: `/repos/${apiPath}/releases/latest`,
      headers: {
        'User-Agent': 'void-server',
        'Accept': 'application/vnd.github.v3+json'
      }
    };

    const apiUrl = `https://api.github.com/repos/${apiPath}/releases/latest`;

    // Check if we're in rate limit backoff
    if (Date.now() < rateLimitedUntil) {
      console.log(`⏳ Skipping API call (rate limit backoff): ${apiUrl}`);
      return resolve({ success: false, error: 'GitHub API rate limit exceeded', rateLimited: true });
    }

    console.log(`🔍 Checking plugin version: ${apiUrl}`);

    https.get(options, (response) => {
      // Handle rate limiting
      if (response.statusCode === 403) {
        console.log(`⚠️ Rate limited (403) for: ${apiUrl}`);
        rateLimitedUntil = Date.now() + RATE_LIMIT_BACKOFF;
        return resolve({ success: false, error: 'GitHub API rate limit exceeded', rateLimited: true });
      }

      // Handle no releases
      if (response.statusCode === 404) {
        return resolve({ success: false, error: 'No releases found' });
      }

      if (response.statusCode !== 200) {
        return resolve({ success: false, error: `GitHub API returned ${response.statusCode}` });
      }

      let data = '';
      response.on('data', chunk => { data += chunk; });
      response.on('end', () => {
        const release = JSON.parse(data);
        const version = release.tag_name?.replace(/^v/, '') || null;
        resolve({
          success: true,
          version,
          releaseUrl: release.html_url,
          zipUrl: release.zipball_url
        });
      });
    }).on('error', (err) => {
      resolve({ success: false, error: err.message });
    });
  });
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
