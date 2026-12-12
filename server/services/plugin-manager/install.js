/**
 * Plugin manager: installing plugins into data/plugins/ (catalog release zip, zip URL or git clone),
 * the hidden-content scan that gates every install, and uninstalling.
 */

const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const AdmZip = require('adm-zip');
const { scanTree, summarize, formatFinding } = require('../../lib/content-scan');
const { readPluginManifest } = require('../../lib/plugin-manifest');
const {
  USER_PLUGINS_DIR,
  loadConfig,
  saveConfig,
  loadManifest,
  getPluginPath,
  isSymlink,
  isCorePlugin,
  validatePluginName,
  validateGitUrl,
  extractPluginName
} = require('./config');
const { buildReleaseUrl, downloadFile, fetchLatestVersion } = require('./releases');

const GIT_TIMEOUT_MS = 5 * 60 * 1000;

// A branch or tag git reads as a ref and never as an option: no leading "-", no "..", no spaces
const BRANCH_PATTERN = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,100}$/;

/**
 * Validate a git source before anything is cloned
 * @param {{url: string, branch: string}} source - Git URL and branch
 * @returns {{valid: boolean, error?: string}}
 */
const validateGitSource = ({ url, branch }) => {
  const urlCheck = validateGitUrl(url);
  if (!urlCheck.valid) return urlCheck;
  if (typeof branch !== 'string' || !BRANCH_PATTERN.test(branch)) {
    return { valid: false, error: 'Invalid branch name. Use letters, digits, ".", "_", "-" and "/"' };
  }
  return { valid: true };
};

/**
 * Run git without a shell and without blocking the event loop. Credential prompts are disabled so a
 * private or missing repository fails instead of waiting for input.
 * @param {string[]} args - git arguments
 * @param {string} cwd - Working directory
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
const runGit = (args, cwd) => new Promise((resolve) => {
  const options = {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: GIT_TIMEOUT_MS,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  };
  childProcess.execFile('git', args, options, (err, stdout, stderr) => {
    resolve(err ? { ok: false, error: (stderr || '').trim() || err.message } : { ok: true });
  });
});

/**
 * Check if a URL is a zip file
 * @param {string} url - URL to check
 * @returns {boolean}
 */
const isZipUrl = (url) => {
  return url.endsWith('.zip') || url.includes('/archive/');
};

/**
 * Check if a URL is a git repository
 * @param {string} url - URL to check
 * @returns {boolean}
 */
const isGitUrl = (url) => {
  return url.startsWith('git@') ||
         url.endsWith('.git') ||
         (url.includes('github.com') && !isZipUrl(url));
};

/**
 * Extract a zip file using AdmZip (cross-platform)
 * @param {string} zipPath - Path to zip file
 * @param {string} destDir - Destination directory
 * @returns {{success: boolean, extractedDir?: string, error?: string}}
 */
const extractZip = (zipPath, destDir) => {
  const zip = new AdmZip(zipPath);
  zip.extractAllTo(destDir, true);

  // Find the extracted directory (usually repo-name-version/)
  const entries = fs.readdirSync(destDir);
  const extractedDir = entries.find(e =>
    fs.statSync(path.join(destDir, e)).isDirectory()
  );

  return { success: true, extractedDir };
};

/**
 * Move directory across filesystems (copy + delete)
 * fs.renameSync fails with EXDEV when moving across different filesystems (e.g., Docker volumes)
 * @param {string} src - Source directory
 * @param {string} dest - Destination directory
 */
const moveDirectory = (src, dest) => {
  // Use cpSync with recursive option (Node 16.7+)
  fs.cpSync(src, dest, { recursive: true });
  fs.rmSync(src, { recursive: true, force: true });
};

/**
 * Hidden-content scan of plugin code before it is installed (server/lib/content-scan.js): bidi controls
 * and symlinks leaving the plugin refuse the install; invisible characters, encoded payloads, binaries
 * and submodules are returned as warnings.
 * @param {string} dir - Plugin directory to scan
 * @returns {{ok: boolean, error?: string, warnings: string[]}}
 */
const checkPluginContent = (dir) => {
  const findings = scanTree(dir);
  const { errors } = summarize(findings);
  const warnings = findings.filter(f => f.severity === 'warn').map(formatFinding);
  for (const w of warnings) console.log(`⚠️ Plugin scan: ${w}`);
  if (!errors) return { ok: true, warnings };
  const listed = findings.filter(f => f.severity === 'error').map(formatFinding).join('; ');
  return { ok: false, error: `Refused by the hidden-content scan: ${listed}`, warnings };
};

/**
 * Swap a freshly installed copy in place of the live plugin, keeping the live copy's data/ directory.
 * Legacy migration only: plugin state belongs in data/<plugin>/ (ctx.dataDir, outside the plugin), and
 * an in-plugin data/ is carried across so plugins written before that rule keep their state on update.
 * @param {string} stagingPath - New plugin copy
 * @param {string} pluginPath - Live plugin directory
 */
const swapPluginDir = (stagingPath, pluginPath) => {
  const liveData = path.join(pluginPath, 'data');
  if (fs.existsSync(liveData)) {
    fs.rmSync(path.join(stagingPath, 'data'), { recursive: true, force: true });
    fs.cpSync(liveData, path.join(stagingPath, 'data'), { recursive: true });
  }
  fs.rmSync(pluginPath, { recursive: true, force: true });
  moveDirectory(stagingPath, pluginPath);
};

/**
 * Install plugin from zip URL
 * @param {string} zipUrl - URL to zip file
 * @param {string} pluginName - Target plugin name
 * @param {string} pluginPath - Target installation path
 * @returns {Promise<{success: boolean, error?: string}>}
 */
const installFromZip = async (zipUrl, pluginName, pluginPath) => {
  // Use temp directory on same volume as destination to avoid cross-device issues
  const tempDir = path.join(USER_PLUGINS_DIR, '.temp-install');
  const zipFile = path.join(tempDir, 'plugin.zip');

  // Ensure user plugins directory exists
  if (!fs.existsSync(USER_PLUGINS_DIR)) {
    fs.mkdirSync(USER_PLUGINS_DIR, { recursive: true });
  }

  // Create temp directory
  if (fs.existsSync(tempDir)) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
  fs.mkdirSync(tempDir, { recursive: true });

  // Download zip
  console.log(`📥 Downloading plugin from ${zipUrl}`);
  const downloadResult = await downloadFile(zipUrl, zipFile);
  if (!downloadResult.success) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    return { success: false, error: `Download failed: ${downloadResult.error}` };
  }

  // Extract zip
  console.log(`📦 Extracting plugin...`);
  const extractResult = extractZip(zipFile, tempDir);
  if (!extractResult.success) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    return { success: false, error: `Extraction failed: ${extractResult.error}` };
  }

  // Scan before the code reaches the plugins directory
  const extractedPath = path.join(tempDir, extractResult.extractedDir);
  const scan = checkPluginContent(extractedPath);
  if (!scan.ok) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    return { success: false, error: scan.error };
  }

  // Move extracted directory to final location
  moveDirectory(extractedPath, pluginPath);

  // Cleanup temp directory
  fs.rmSync(tempDir, { recursive: true, force: true });

  return { success: true, warnings: scan.warnings };
};

/**
 * Install plugin from git repository to a specific path
 * @param {string} gitUrl - Git repository URL (checked by validateGitSource)
 * @param {string} pluginName - Target plugin name
 * @param {string} branch - Git branch (checked by validateGitSource)
 * @param {string} pluginPath - Target installation path
 * @returns {Promise<{success: boolean, error?: string, warnings?: string[]}>}
 */
const installFromGitToPath = async (gitUrl, pluginName, branch, pluginPath) => {
  // Clone repository (not as submodule for simpler management); "--" ends the options
  console.log(`📥 Cloning plugin from ${gitUrl}`);
  const clone = await runGit(['clone', '--depth', '1', '-b', branch, '--', gitUrl, pluginPath], path.dirname(pluginPath));

  if (!clone.ok) {
    return { success: false, error: clone.error || 'Git clone failed' };
  }

  // Remove .git directory to make it a plain directory (not a submodule)
  fs.rmSync(path.join(pluginPath, '.git'), { recursive: true, force: true });

  const scan = checkPluginContent(pluginPath);
  if (!scan.ok) return { success: false, error: scan.error };

  return { success: true, warnings: scan.warnings };
};

/**
 * Version to install for a catalog entry: its latest release, or the catalog pin when that cannot
 * be fetched (offline, rate limited, no releases).
 * @param {Object} catalogEntry - Entry from plugins/manifest.json
 * @param {Function} fetchLatest - Latest-release lookup (injectable for tests)
 * @returns {Promise<string|undefined>}
 */
const resolveCatalogVersion = async (catalogEntry, fetchLatest = fetchLatestVersion) => {
  if (!catalogEntry.repository) return catalogEntry.version;
  const latest = await fetchLatest(catalogEntry.repository);
  return (latest.success && latest.version) || catalogEntry.version;
};

/**
 * Install a plugin from manifest, git URL, or zip URL
 * @param {string} source - Plugin name from manifest, git URL, or zip URL
 * @param {Object} options - Installation options
 * @param {string} options.branch - Git branch (default: main)
 * @param {string} options.name - Override plugin name
 * @returns {Promise<{success: boolean, plugin?: string, requiresRestart?: boolean, message?: string, error?: string}>}
 */
const installPlugin = async (source, options = {}) => {
  const manifest = loadManifest();
  const isUrl = source.includes('://') || source.includes('@');

  let pluginName, installSource, version;

  if (isUrl) {
    // Installing from URL (git or zip)
    if (isZipUrl(source)) {
      // Extract plugin name from zip URL
      // e.g., https://github.com/user/void-plugin-example/archive/refs/tags/v1.0.0.zip
      const match = source.match(/\/(void-plugin-[a-z0-9-]+)\//i);
      pluginName = options.name || (match ? match[1] : null);
      if (!pluginName) {
        return { success: false, error: 'Could not determine plugin name from URL. Use the name option.' };
      }
      installSource = { type: 'zip', url: source };
    } else if (isGitUrl(source)) {
      pluginName = options.name || extractPluginName(source);
      installSource = { type: 'git', url: source, branch: options.branch || 'main' };
    } else {
      return { success: false, error: 'Invalid URL. Must be a git repository or zip file URL.' };
    }
  } else {
    // Install from manifest
    const catalogEntry = manifest.plugins?.[source];
    if (!catalogEntry) {
      return { success: false, error: `Plugin "${source}" not found in manifest` };
    }

    pluginName = source;
    version = await resolveCatalogVersion(catalogEntry);

    // Prefer release zip if version is specified
    if (version && catalogEntry.repository) {
      const releaseUrl = buildReleaseUrl(catalogEntry.repository, version);
      installSource = { type: 'zip', url: releaseUrl };
    } else if (catalogEntry.repository) {
      // Fallback to git clone
      installSource = { type: 'git', url: catalogEntry.repository, branch: catalogEntry.branch || 'main' };
    } else {
      return { success: false, error: `Plugin "${source}" has no repository URL` };
    }
  }

  // Nothing is cloned from a URL or branch git could read as an option
  if (installSource.type === 'git') {
    const sourceValidation = validateGitSource(installSource);
    if (!sourceValidation.valid) {
      return { success: false, error: sourceValidation.error };
    }
  }

  // Validate plugin name
  const nameValidation = validatePluginName(pluginName);
  if (!nameValidation.valid) {
    return { success: false, error: nameValidation.error };
  }

  // Check if already installed in either directory
  const existingPath = getPluginPath(pluginName);
  if (existingPath) {
    return { success: false, error: `Plugin "${pluginName}" is already installed` };
  }

  // Install to user plugins directory (data/plugins/)
  const pluginPath = path.join(USER_PLUGINS_DIR, pluginName);

  // Ensure user plugins directory exists
  if (!fs.existsSync(USER_PLUGINS_DIR)) {
    fs.mkdirSync(USER_PLUGINS_DIR, { recursive: true });
  }

  // Install based on source type
  let installResult;
  if (installSource.type === 'zip') {
    installResult = await installFromZip(installSource.url, pluginName, pluginPath);
  } else {
    installResult = await installFromGitToPath(installSource.url, pluginName, installSource.branch, pluginPath);
  }

  // The plugin's manifest supplies the defaults; one that does not parse fails the install
  const read = installResult.success ? readPluginManifest(pluginPath) : { error: installResult.error };
  if (read.error) {
    // Cleanup on failure
    fs.rmSync(pluginPath, { recursive: true, force: true });
    return { success: false, error: read.error };
  }
  const pluginManifest = read.manifest;

  // Update config
  const config = loadConfig();
  config[pluginName] = {
    enabled: true,
    mountPath: pluginManifest?.defaultMountPath || `/${pluginName.replace('void-plugin-', '')}`,
    installedAt: new Date().toISOString(),
    installedFrom: installSource.url,
    installedVersion: version || pluginManifest?.version || 'unknown',
    navConfig: {
      navSection: pluginManifest?.nav?.section ?? null,
      navTitle: pluginManifest?.nav?.title || pluginName.replace('void-plugin-', '').replace(/-/g, ' '),
      navIcon: pluginManifest?.nav?.icon || 'box'
    }
  };
  saveConfig(config);

  console.log(`✅ Plugin "${pluginName}" installed successfully`);

  return {
    success: true,
    plugin: pluginName,
    requiresRestart: true,
    warnings: installResult.warnings,
    message: `Plugin "${pluginName}" installed. Restart required to activate.`
  };
};

/**
 * Uninstall a plugin (remove directory or symlink)
 * @param {string} pluginName - Plugin name to uninstall
 * @returns {{success: boolean, plugin?: string, requiresRestart?: boolean, message?: string, error?: string}}
 */
const uninstallPlugin = (pluginName) => {
  // Validate name
  const nameValidation = validatePluginName(pluginName);
  if (!nameValidation.valid) {
    return { success: false, error: nameValidation.error };
  }

  // Core plugins are part of the checkout and are never deleted
  if (isCorePlugin(pluginName)) {
    return { success: false, error: `Cannot uninstall built-in plugin "${pluginName}"` };
  }

  // Find plugin in either directory
  const pluginPath = getPluginPath(pluginName);

  if (!pluginPath) {
    return { success: false, error: `Plugin "${pluginName}" is not installed` };
  }

  if (isSymlink(pluginPath)) {
    // Just remove the symlink
    fs.unlinkSync(pluginPath);
  } else {
    // Regular directory - just remove it
    fs.rmSync(pluginPath, { recursive: true, force: true });
  }

  // Remove from config
  const config = loadConfig();
  delete config[pluginName];
  saveConfig(config);

  console.log(`🗑️ Plugin "${pluginName}" uninstalled`);

  return {
    success: true,
    plugin: pluginName,
    requiresRestart: true,
    message: `Plugin "${pluginName}" uninstalled. Restart required.`
  };
};

module.exports = {
  checkPluginContent,
  swapPluginDir,
  installFromZip,
  installFromGitToPath,
  installPlugin,
  resolveCatalogVersion,
  uninstallPlugin
};
