/**
 * IPFS Service
 *
 * Manages IPFS pinning for files and directories.
 * Uses HTTP API for Docker compatibility, falls back to CLI for native installations.
 */

const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');
const { dataPath } = require('../utils/data-dir');
const https = require('https');
const http = require('http');
const { writeJsonAtomic } = require('../lib/atomic-json');
const { coalesce } = require('../lib/coalesce');
const { HttpError } = require('../lib/http-error');
const { isCid, cidDigest } = require('./federation/records/record-format');

// Configuration paths
const DATA_DIR = dataPath('ipfs');
const CONFIG_PATH = dataPath('ipfs.json');
const PINS_PATH = path.join(DATA_DIR, 'pins.json');
const TEMPLATE_PATH = path.resolve(__dirname, '../../data_template/ipfs.json');

// ipfs.json can hold a Pinata JWT: owner-only
const writeConfig = (config) => writeJsonAtomic(CONFIG_PATH, config, { mode: 0o600 });

// Default configuration
const DEFAULT_CONFIG = {
  enabled: true,
  gateway: 'http://localhost:8080/ipfs',
  apiUrl: process.env.IPFS_API_URL || 'http://localhost:5001',
  publicGateway: 'https://gateway.pinata.cloud/ipfs',
  pinata: {
    enabled: false,
    jwt: '',
    gateway: 'https://gateway.pinata.cloud/ipfs'
  }
};

// Pinata API
const PINATA_API = 'https://api.pinata.cloud';

// File type mappings
const FILE_TYPE_MAP = {
  // Images
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'ico', 'bmp', 'tiff'],
  // Documents
  document: ['pdf', 'doc', 'docx', 'txt', 'rtf', 'odt', 'xls', 'xlsx', 'ppt', 'pptx', 'csv'],
  // Media
  media: ['mp3', 'wav', 'ogg', 'flac', 'mp4', 'webm', 'avi', 'mov', 'mkv', 'm4a', 'aac'],
  // Code
  code: ['js', 'jsx', 'ts', 'tsx', 'py', 'rb', 'go', 'rs', 'java', 'c', 'cpp', 'h', 'css', 'html', 'json', 'yaml', 'yml', 'md', 'sh', 'sol'],
  // Archives
  archive: ['zip', 'tar', 'gz', 'rar', '7z', 'bz2']
};

/**
 * Initialize data directory and config. Concurrent callers share one run, so none reads ipfs.json
 * while another is still creating it.
 */
const initialize = coalesce(() => 'init', async () => {
  // Ensure data directory exists
  await fs.mkdir(DATA_DIR, { recursive: true });

  // Initialize config from template if needed
  const configExists = fsSync.existsSync(CONFIG_PATH);
  if (!configExists) {
    const templateExists = fsSync.existsSync(TEMPLATE_PATH);
    if (templateExists) {
      await writeConfig(JSON.parse(await fs.readFile(TEMPLATE_PATH, 'utf8')));
      console.log('📋 IPFS config initialized from template');
    } else {
      await writeConfig(DEFAULT_CONFIG);
      console.log('📋 IPFS config initialized with defaults');
    }
  } else {
    // Migrate old Docker hostnames to localhost (v0.13.5+)
    const content = await fs.readFile(CONFIG_PATH, 'utf8');
    const config = JSON.parse(content);
    let needsSave = false;

    // Fix Docker hostnames (from when running in Docker mode)
    if (config.apiUrl && !config.apiUrl.includes('localhost') && !config.apiUrl.includes('127.0.0.1')) {
      config.apiUrl = 'http://localhost:5001';
      needsSave = true;
    }
    if (config.gateway && !config.gateway.includes('localhost') && !config.gateway.includes('127.0.0.1') && !config.gateway.includes('pinata')) {
      config.gateway = 'http://localhost:8080/ipfs';
      needsSave = true;
    }

    if (needsSave) {
      await writeConfig(config);
      console.log('📋 IPFS config migrated to localhost (from Docker hostnames)');
    }
  }

  // Initialize pins registry if needed
  const pinsExists = fsSync.existsSync(PINS_PATH);
  if (!pinsExists) {
    await writeJsonAtomic(PINS_PATH, { pins: [], stats: { totalPinned: 0, lastPinned: null } });
  }
});

/**
 * Load configuration
 */
async function loadConfig() {
  await initialize();
  const content = await fs.readFile(CONFIG_PATH, 'utf8');
  const envOverrides = {};
  if (process.env.IPFS_API_URL) envOverrides.apiUrl = process.env.IPFS_API_URL;
  if (process.env.IPFS_GATEWAY_URL) envOverrides.gateway = process.env.IPFS_GATEWAY_URL;
  return { ...DEFAULT_CONFIG, ...JSON.parse(content), ...envOverrides };
}

/**
 * Save configuration
 */
async function saveConfig(config) {
  await writeConfig(config);
}

/**
 * Detect file type from filename
 */
function detectFileType(filename) {
  const ext = path.extname(filename).toLowerCase().slice(1);
  for (const [type, extensions] of Object.entries(FILE_TYPE_MAP)) {
    if (extensions.includes(ext)) return type;
  }
  return 'other';
}

/**
 * Make HTTP request to IPFS API
 */
function ipfsRequest(endpoint, options = {}) {
  return new Promise(async (resolve, reject) => {
    const config = await loadConfig();
    const apiUrl = new URL(config.apiUrl);
    const isHttps = apiUrl.protocol === 'https:';
    const client = isHttps ? https : http;

    const reqOptions = {
      hostname: apiUrl.hostname,
      port: apiUrl.port || (isHttps ? 443 : 5001),
      path: `/api/v0/${endpoint}`,
      method: options.method || 'POST',
      headers: options.headers || {},
      timeout: options.timeout || 30000
    };

    const req = client.request(reqOptions, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          // IPFS API returns newline-delimited JSON for some endpoints
          const lines = data.trim().split('\n');
          const results = lines.map(line => {
            if (!line) return null;
            return JSON.parse(line);
          }).filter(Boolean);
          resolve(results.length === 1 ? results[0] : results);
        } else {
          reject(new Error(`IPFS API error: ${res.statusCode} - ${data}`));
        }
      });
    });

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('IPFS API timeout'));
    });

    if (options.body) {
      req.write(options.body);
    }
    req.end();
  });
}

/**
 * Check if IPFS daemon is running (rejects when it is not)
 * @param {object} [options] { timeout } in ms (default 30s)
 */
async function checkDaemon({ timeout } = {}) {
  const result = await ipfsRequest('id', { timeout });
  return { online: true, peerId: result.ID, addresses: result.Addresses };
}

/**
 * Check NAT/network reachability status
 * Analyzes node addresses to determine if publicly reachable
 */
async function checkNatStatus() {
  const result = await ipfsRequest('id');
  const addresses = result.Addresses || [];

  // Categorize addresses
  const publicAddrs = [];
  const relayAddrs = [];
  const localAddrs = [];

  for (const addr of addresses) {
    if (addr.includes('/p2p-circuit/')) {
      relayAddrs.push(addr);
    } else if (addr.includes('/ip4/127.') || addr.includes('/ip4/192.168.') ||
               addr.includes('/ip4/10.') || addr.includes('/ip4/172.16.') ||
               addr.includes('/ip6/::1') || addr.includes('/ip6/fe80')) {
      localAddrs.push(addr);
    } else if (addr.includes('/ip4/') || addr.includes('/ip6/')) {
      // Check if it's a routable public IP
      const ipMatch = addr.match(/\/ip4\/(\d+\.\d+\.\d+\.\d+)/);
      if (ipMatch) {
        const ip = ipMatch[1];
        // Skip CGNAT range (100.64.0.0/10)
        if (!ip.startsWith('100.64.') && !ip.startsWith('100.65.') &&
            !ip.startsWith('100.66.') && !ip.startsWith('100.67.')) {
          publicAddrs.push(addr);
        }
      } else {
        publicAddrs.push(addr); // IPv6 public
      }
    }
  }

  // Determine reachability status
  let status = 'unknown';
  let message = '';

  if (publicAddrs.length > 0) {
    status = 'public';
    message = 'Your node is publicly reachable. Content you pin will be accessible via public gateways.';
  } else if (relayAddrs.length > 0) {
    status = 'relay';
    message = 'Your node is behind NAT and using relay circuits. Content may be slow or unreachable from public gateways. Consider port forwarding UDP/TCP 4001.';
  } else if (localAddrs.length > 0) {
    status = 'local';
    message = 'Your node only has local addresses. It cannot serve content to the public network.';
  } else {
    status = 'offline';
    message = 'No addresses found. IPFS daemon may not be fully initialized.';
  }

  // Get peer count for additional context
  let peerCount = 0;
  const peersResult = await ipfsRequest('swarm/peers');
  peerCount = peersResult.Peers?.length || 0;

  return {
    status,
    message,
    publicAddrs,
    relayAddrs,
    localAddrs,
    peerCount,
    isPubliclyReachable: status === 'public',
    needsPortForward: status === 'relay' || status === 'local'
  };
}

/**
 * Pin a file to IPFS via HTTP API
 */
async function pinFile(filePath, metadata = {}) {
  return pinBuffer(await fs.readFile(filePath), { ...metadata, name: metadata.name || path.basename(filePath) });
}

/**
 * Pin in-memory content via HTTP API; metadata.name names it (default "file").
 * cidV1Raw adds it as a CID v1 raw-leaves sha2-256 block (what a record's id is; the hash is named, not left to
 * the node's default).
 */
async function pinBuffer(fileContent, metadata = {}, { cidV1Raw = false } = {}) {
  const config = await loadConfig();
  const filename = (metadata.name || 'file').replace(/["\r\n]/g, '_');
  const result = await addContent(fileContent, filename, { cidV1Raw });

  const pin = {
    cid: result.Hash,
    name: filename,
    type: metadata.type || detectFileType(filename),
    size: fileContent.length,
    pinnedAt: new Date().toISOString(),
    gatewayUrl: `${config.gateway}/${result.Hash}`,
    source: metadata.source || 'upload'
  };

  await addPinToRegistry(pin);
  console.log(`📌 Pinned file: ${pin.cid} (${pin.name})`);
  return pin;
}

// Adds content to the node and pins it; resolves the node's answer ({ Hash, ... }). Writes no registry entry.
async function addContent(fileContent, filename, { cidV1Raw = false, timeout } = {}) {
  const boundary = '----IPFSBoundary' + Date.now();
  const formData = [
    `--${boundary}`,
    `Content-Disposition: form-data; name="file"; filename="${filename}"`,
    'Content-Type: application/octet-stream',
    '',
    fileContent.toString('binary'),
    `--${boundary}--`
  ].join('\r\n');

  return ipfsRequest(cidV1Raw ? 'add?pin=true&cid-version=1&raw-leaves=true&hash=sha2-256' : 'add?pin=true', {
    headers: {
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Content-Length': Buffer.byteLength(formData, 'binary')
    },
    body: Buffer.from(formData, 'binary'),
    timeout
  });
}

/**
 * Add the bytes of a published record to the node as a CID v1 raw block and pin them, without a registry entry
 * (a caller adding many notes them at once with addPinsToRegistry); resolves the CID the node gave.
 */
async function addRecordBlock(bytes, cid, { timeout } = {}) {
  return (await addContent(bytes, `record-${cid}`, { cidV1Raw: true, timeout })).Hash;
}

/**
 * Collect a readable stream into a Buffer, giving up (and destroying the stream) as soon as more than maxBytes
 * have arrived. Rejects with code 'TOO_LARGE' then.
 */
function readCapped(stream, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    stream.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        settle(reject, Object.assign(new Error(`Response is larger than ${maxBytes} bytes`), { code: 'TOO_LARGE' }));
        stream.destroy();
        return;
      }
      chunks.push(chunk);
    });
    stream.on('end', () => settle(resolve, Buffer.concat(chunks)));
    stream.on('error', (err) => settle(reject, err));
    stream.on('close', () => settle(reject, new Error('Stream closed before the end')));
  });
}

/**
 * Fetch one raw block from the IPFS node, never reading more than maxBytes of it
 */
async function getBlock(cid, { maxBytes = 65536, timeout = 30000 } = {}) {
  const config = await loadConfig();
  const apiUrl = new URL(config.apiUrl);
  const isHttps = apiUrl.protocol === 'https:';
  const client = isHttps ? https : http;

  return new Promise((resolve, reject) => {
    const req = client.request({
      hostname: apiUrl.hostname,
      port: apiUrl.port || (isHttps ? 443 : 5001),
      path: `/api/v0/block/get?arg=${encodeURIComponent(cid)}`,
      method: 'POST',
      timeout
    }, (res) => {
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.destroy();
        return reject(new Error(`IPFS API error: ${res.statusCode}`));
      }
      readCapped(res, maxBytes).then(resolve, reject);
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('IPFS API timeout'));
    });
    req.end();
  });
}

/**
 * Pin a block the node already holds and note it in the registry
 */
async function pinCid(cid, metadata = {}) {
  const config = await loadConfig();
  await ipfsRequest(`pin/add?arg=${encodeURIComponent(cid)}`);
  await addPinToRegistry({
    cid,
    name: metadata.name || cid,
    type: 'record',
    size: metadata.size || 0,
    pinnedAt: new Date().toISOString(),
    gatewayUrl: `${config.gateway}/${cid}`,
    source: 'void-record-import'
  });
  console.log(`📌 Pinned record: ${cid}`);
}

/**
 * Pin content from a URL
 */
async function pinUrl(url, metadata = {}) {
  const config = await loadConfig();

  // Fetch the URL content
  const content = await new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    client.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        // Follow redirect
        return pinUrl(res.headers.location, metadata).then(resolve).catch(reject);
      }
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });

  // Extract filename from URL
  const urlPath = new URL(url).pathname;
  const filename = metadata.name || path.basename(urlPath) || 'unnamed';

  // Create form data
  const boundary = '----IPFSBoundary' + Date.now();
  const formData = [
    `--${boundary}`,
    `Content-Disposition: form-data; name="file"; filename="${filename}"`,
    'Content-Type: application/octet-stream',
    '',
    content.toString('binary'),
    `--${boundary}--`
  ].join('\r\n');

  const result = await ipfsRequest('add?pin=true', {
    headers: {
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Content-Length': Buffer.byteLength(formData, 'binary')
    },
    body: Buffer.from(formData, 'binary')
  });

  const pin = {
    cid: result.Hash,
    name: filename,
    type: metadata.type || detectFileType(filename),
    size: content.length,
    pinnedAt: new Date().toISOString(),
    gatewayUrl: `${config.gateway}/${result.Hash}`,
    source: 'url',
    sourceUrl: url
  };

  await addPinToRegistry(pin);
  console.log(`📌 Pinned URL: ${pin.cid} (${url})`);
  return pin;
}

/**
 * Pin a directory recursively
 */
async function pinDirectory(dirPath, metadata = {}) {
  const config = await loadConfig();
  const dirname = path.basename(dirPath);

  // Get directory size
  const size = await getDirectorySize(dirPath);

  // Build multipart form with all files
  const boundary = '----IPFSBoundary' + Date.now();
  const parts = [];

  async function addFiles(dir, prefix = '') {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        await addFiles(fullPath, relativePath);
      } else {
        const content = await fs.readFile(fullPath);
        parts.push(
          `--${boundary}`,
          `Content-Disposition: form-data; name="file"; filename="${relativePath}"`,
          'Content-Type: application/octet-stream',
          '',
          content.toString('binary')
        );
      }
    }
  }

  await addFiles(dirPath);
  parts.push(`--${boundary}--`);

  const formData = parts.join('\r\n');

  // Add with wrap-with-directory to get a single CID for the whole directory
  const results = await ipfsRequest('add?pin=true&wrap-with-directory=true', {
    headers: {
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Content-Length': Buffer.byteLength(formData, 'binary')
    },
    body: Buffer.from(formData, 'binary'),
    timeout: 120000
  });

  // Last result is the directory wrapper
  const dirResult = Array.isArray(results) ? results[results.length - 1] : results;

  const pin = {
    cid: dirResult.Hash,
    name: metadata.name || dirname,
    type: 'directory',
    size: size,
    pinnedAt: new Date().toISOString(),
    gatewayUrl: `${config.gateway}/${dirResult.Hash}`,
    source: 'directory'
  };

  await addPinToRegistry(pin);
  console.log(`📌 Pinned directory: ${pin.cid} (${dirname})`);
  return pin;
}

// One CID token: letters and digits only, so nothing can be appended to the API query or path
const CID_TOKEN = /^[A-Za-z0-9]{1,128}$/;

/**
 * Throw unless `cid` may be unpinned: 400 when it is not one CID token this server can read, 409 when it names an own
 * published record or an own plugin statement in any spelling. Every unpin runs it before any request; routes may
 * call it first.
 */
async function assertUnpinnable(cid) {
  if (typeof cid !== 'string' || !CID_TOKEN.test(cid) || !isCid(cid)) throw new HttpError(400, 'Not a CID');
  // Required here, not at load: the record service wires this module in, and loading it must not touch disk
  const { getRecordService, RECORD_UNPIN_REFUSAL } = require('./federation/records/record-service');
  if (await getRecordService().isOwnRecord(cid)) throw new HttpError(409, RECORD_UNPIN_REFUSAL);
  const { getStatementPins, STATEMENT_UNPIN_REFUSAL } = require('./plugin-manager/statements/statement-pins');
  if (await getStatementPins().isOwnCid(cid)) throw new HttpError(409, STATEMENT_UNPIN_REFUSAL);
}

/**
 * Unpin content from IPFS
 */
async function unpin(cid) {
  await assertUnpinnable(cid);
  await ipfsRequest(`pin/rm?arg=${encodeURIComponent(cid)}`);
  await removePinFromRegistry(cid);
  console.log(`📤 Unpinned: ${cid}`);
  return { success: true, cid };
}

/**
 * List all pins from registry
 */
async function listPins() {
  await initialize();
  const content = await fs.readFile(PINS_PATH, 'utf8');
  const data = JSON.parse(content);
  return data.pins || [];
}

/**
 * Get service status
 */
async function getStatus() {
  await initialize();
  const config = await loadConfig();

  let daemonOnline = false;
  let peerId = null;
  let natStatus = null;

  // An unreachable daemon is a normal state here (the IPFS page shows Offline), not an error
  const status = await checkDaemon().catch(() => ({ online: false, peerId: null }));
  daemonOnline = status.online;
  peerId = status.peerId;

  // Get NAT status if daemon is online (it may stop between the two calls)
  if (daemonOnline) {
    natStatus = await checkNatStatus().catch(() => null);
  }

  const pins = await listPins();

  // Calculate metrics by type
  const metrics = {
    totalPins: pins.length,
    byType: {}
  };

  for (const pin of pins) {
    const type = pin.type || 'other';
    metrics.byType[type] = (metrics.byType[type] || 0) + 1;
  }

  return {
    enabled: config.enabled,
    daemonOnline,
    peerId,
    gateway: config.gateway,
    publicGateway: config.publicGateway,
    apiUrl: config.apiUrl,
    metrics,
    config,
    nat: natStatus
  };
}

// Registry helpers

async function addPinToRegistry(pin) {
  const content = await fs.readFile(PINS_PATH, 'utf8');
  const data = JSON.parse(content);

  // Check for duplicate
  const existing = data.pins.find(p => p.cid === pin.cid);
  if (!existing) {
    data.pins.unshift(pin); // Add to beginning (newest first)
    data.stats.totalPinned = data.pins.length;
    data.stats.lastPinned = pin.pinnedAt;
    await writeJsonAtomic(PINS_PATH, data);
  }

  return pin;
}

// Notes several pins with one registry write; pins already noted are left as they are
async function addPinsToRegistry(pins) {
  await initialize();
  const data = JSON.parse(await fs.readFile(PINS_PATH, 'utf8'));
  const known = new Set(data.pins.map(p => p.cid));
  const fresh = [];
  for (const pin of pins) {
    if (known.has(pin.cid)) continue;
    known.add(pin.cid);
    fresh.push(pin);
  }
  if (fresh.length === 0) return 0;
  data.pins.unshift(...[...fresh].reverse()); // newest first
  data.stats.totalPinned = data.pins.length;
  data.stats.lastPinned = fresh.at(-1).pinnedAt;
  await writeJsonAtomic(PINS_PATH, data);
  return fresh.length;
}

/**
 * A registry entry for a published record held on this server, as publishing writes it
 */
async function recordPin(cid, size) {
  const config = await loadConfig();
  return { cid, name: `record-${cid}`, type: 'record', size, pinnedAt: new Date().toISOString(), gatewayUrl: `${config.gateway}/${cid}`, source: 'void-record' };
}

async function removePinFromRegistry(cid) {
  const content = await fs.readFile(PINS_PATH, 'utf8');
  const data = JSON.parse(content);

  data.pins = data.pins.filter(p => p.cid !== cid);
  data.stats.totalPinned = data.pins.length;
  await writeJsonAtomic(PINS_PATH, data);
}

async function getDirectorySize(dirPath) {
  let size = 0;
  const entries = await fs.readdir(dirPath, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      size += await getDirectorySize(fullPath);
    } else {
      const stats = await fs.stat(fullPath);
      size += stats.size;
    }
  }

  return size;
}

// ============================================================================
// Pinata Integration
// ============================================================================

/**
 * Make request to Pinata API. `endpoint` is a path with its query (`/data/pinList?status=pinned`), sent as given.
 * Pinata's errors and timeouts reject with 502 (an upstream failure, shown to the owner), no JWT with 409.
 */
async function pinataRequest(endpoint, options = {}) {
  const config = await loadConfig();
  const jwt = config.pinata?.jwt;
  if (!jwt) throw new HttpError(409, 'Pinata JWT not configured');
  const url = new URL(endpoint, PINATA_API);

  return new Promise((resolve, reject) => {
    const reqOptions = {
      hostname: url.hostname,
      port: 443,
      path: url.pathname + url.search,
      method: options.method || 'POST',
      headers: {
        'Authorization': `Bearer ${jwt}`,
        ...options.headers
      },
      timeout: options.timeout || 60000
    };

    const req = https.request(reqOptions, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          // Parsed here, inside the stream callback: a body that is not JSON must reject, not throw out of it
          let parsed;
          try {
            parsed = JSON.parse(data);
          } catch {
            return reject(new HttpError(502, `Pinata API answered ${res.statusCode} with a body that is not JSON`));
          }
          resolve(parsed);
        } else {
          reject(new HttpError(502, `Pinata API error: ${res.statusCode} - ${data.slice(0, 500)}`));
        }
      });
    });

    // No answer at all (DNS, refused, reset) is an upstream failure too
    req.on('error', (err) => reject(new HttpError(502, `Pinata API request failed: ${err.code || err.message}`)));
    req.on('timeout', () => {
      req.destroy();
      reject(new HttpError(502, 'Pinata API timeout'));
    });

    if (options.body) {
      req.write(options.body);
    }
    req.end();
  });
}

/**
 * Check Pinata authentication
 */
async function checkPinata() {
  const config = await loadConfig();
  if (!config.pinata?.jwt) {
    return { configured: false, authenticated: false };
  }

  const result = await pinataRequest('/data/testAuthentication', { method: 'GET' });
  return { configured: true, authenticated: true, message: result.message };
}

// What the re-upload path answers for a record this server holds
const RECORD_REUPLOAD_REFUSAL = 'This CID is a published record. Re-uploading it would give it another CID: pin it by its CID from Federation › Records instead.';

/**
 * Throw 409 when `cid` names a record the record store holds or an own plugin statement, in any spelling: both are
 * pinned remotely by their CID (records/record-remote-pin.js), never re-uploaded
 */
async function assertNotRecord(cid) {
  const digest = typeof cid === 'string' && CID_TOKEN.test(cid) ? cidDigest(cid) : null;
  if (!digest) return;
  // Required here, not at load, as in assertUnpinnable
  const { getRecordStore } = require('./federation/records/record-store');
  if (await getRecordStore().entryByDigest(digest)) throw new HttpError(409, RECORD_REUPLOAD_REFUSAL);
  const { getStatementPins, STATEMENT_REUPLOAD_REFUSAL } = require('./plugin-manager/statements/statement-pins');
  if (await getStatementPins().isOwnCid(cid)) throw new HttpError(409, STATEMENT_REUPLOAD_REFUSAL);
}

/**
 * Pin existing CID to Pinata by fetching from local IPFS and uploading
 * (Free plan doesn't support pinByHash, so we fetch and re-upload). Pinata gives the upload its own CID, so this is
 * refused for records.
 */
async function pinByHashToPinata(cid, name = '') {
  await assertNotRecord(cid);
  const config = await loadConfig();

  // Fetch content from local IPFS node
  console.log(`📥 Fetching ${cid} from local IPFS...`);
  const ipfsContent = await new Promise((resolve, reject) => {
    const url = new URL(`/api/v0/cat?arg=${cid}`, config.apiUrl);
    const client = url.protocol === 'https:' ? https : http;

    const req = client.request(url, { method: 'POST', timeout: 60000 }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(Buffer.concat(chunks));
        } else {
          reject(new Error(`Failed to fetch from IPFS: ${res.statusCode}`));
        }
      });
    });

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('IPFS fetch timeout'));
    });
    req.end();
  });

  // Get pin info for metadata
  const pins = await listPins();
  const pinInfo = pins.find(p => p.cid === cid);
  const filename = name || pinInfo?.name || cid;
  const fileType = pinInfo?.type || detectFileType(filename);

  // Build multipart form data for Pinata
  const boundary = '----PinataBoundary' + Date.now();

  const pinataMetadata = JSON.stringify({
    name: filename,
    keyvalues: {
      type: fileType,
      source: 'void-server',
      originalCid: cid
    }
  });

  const parts = [
    `--${boundary}\r\n`,
    `Content-Disposition: form-data; name="pinataMetadata"\r\n`,
    `Content-Type: application/json\r\n\r\n`,
    pinataMetadata,
    `\r\n--${boundary}\r\n`,
    `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n`,
    `Content-Type: application/octet-stream\r\n\r\n`
  ].join('');

  const ending = `\r\n--${boundary}--\r\n`;

  const formData = Buffer.concat([
    Buffer.from(parts, 'utf8'),
    ipfsContent,
    Buffer.from(ending, 'utf8')
  ]);

  console.log(`📤 Uploading to Pinata (${ipfsContent.length} bytes)...`);

  const result = await pinataRequest('/pinning/pinFileToIPFS', {
    headers: {
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Content-Length': formData.length
    },
    body: formData,
    timeout: 120000
  });

  console.log(`📌 Pinned to Pinata: ${result.IpfsHash}`);

  // Update local pin registry with Pinata status
  await updatePinPinataStatus(cid, {
    published: true,
    pinataCid: result.IpfsHash,
    timestamp: result.Timestamp
  });

  return {
    success: true,
    cid: result.IpfsHash,
    originalCid: cid,
    name: filename,
    size: result.PinSize,
    timestamp: result.Timestamp,
    gatewayUrl: `${config.pinata.gateway}/${result.IpfsHash}`
  };
}

/**
 * Unpin from Pinata
 */
async function unpinFromPinata(cid) {
  await assertUnpinnable(cid);
  await pinataRequest(`/pinning/unpin/${cid}`, { method: 'DELETE' });
  console.log(`📤 Unpinned from Pinata: ${cid}`);
  return { success: true, cid };
}

// Pinata's largest page of its pin list
const PINATA_PIN_LIST_LIMIT = 1000;

/**
 * List pins from Pinata: the pinned ones only, newest first, at most PINATA_PIN_LIST_LIMIT. Resolves
 * { pins, total, truncated }: total is Pinata's count of pinned files (the length of pins when it gives none), and
 * truncated says the account holds more than the list shows.
 */
async function listPinataFiles() {
  const result = await pinataRequest(`/data/pinList?status=pinned&pageLimit=${PINATA_PIN_LIST_LIMIT}&includeCount=true`, { method: 'GET' });
  const pins = Array.isArray(result?.rows) ? result.rows : [];
  const total = Number.isInteger(result?.count) && result.count >= pins.length ? result.count : pins.length;
  return { pins, total, truncated: total > pins.length };
}

/**
 * Update pin's Pinata status in registry
 */
async function updatePinPinataStatus(cid, pinataData) {
  const content = await fs.readFile(PINS_PATH, 'utf8');
  const data = JSON.parse(content);

  const pin = data.pins.find(p => p.cid === cid);
  if (pin) {
    pin.pinata = pinataData;
    await writeJsonAtomic(PINS_PATH, data);
  }

  return pin;
}

module.exports = {
  initialize,
  loadConfig,
  saveConfig,
  checkDaemon,
  checkNatStatus,
  pinFile,
  pinBuffer,
  addRecordBlock,
  addPinsToRegistry,
  recordPin,
  readCapped,
  getBlock,
  pinCid,
  pinUrl,
  pinDirectory,
  assertUnpinnable,
  unpin,
  listPins,
  getStatus,
  // Pinata
  checkPinata,
  pinByHashToPinata,
  assertNotRecord,
  unpinFromPinata,
  listPinataFiles
};
