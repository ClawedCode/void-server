const { spawn, execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs').promises;
const path = require('path');
const AdmZip = require('adm-zip');

const { DATA_DIR } = require('../utils/data-dir');
const { HttpError } = require('../lib/http-error');
const { downloadVerified } = require('../utils/verified-download');

const FFMPEG_VERSION = '9.1';
// A stalled download would hold every caller sharing it; give up after this long per archive.
const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000;

// Pinned ffmpeg 9.1 builds per platform-arch. Every SHA-256 comes from the publisher's own checksum
// file (BtbN's checksums.sha256 for the 2026-11-30 auto-build, martin-riedl.de's per-file .sha256).
// `members` maps the exact archive entry to the file name installed in data/bin; nothing else is extracted.
// A platform-arch not listed here never downloads: the caller gets the "install ffmpeg" 503.
const BTBN = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-11-30-12-45';
const BTBN_BUILD = 'ffmpeg-n9.1-7-gb19b76de55';
const RIEDL = 'https://ffmpeg.martin-riedl.de/download/macos';

const btbn = (target, ext, exe, sha256) => {
  const dir = `${BTBN_BUILD}-${target}-gpl-9.1`;
  return [{
    url: `${BTBN}/${dir}.${ext}`,
    sha256,
    members: { [`${dir}/bin/ffprobe${exe}`]: `ffprobe${exe}`, [`${dir}/bin/ffmpeg${exe}`]: `ffmpeg${exe}` }
  }];
};

const riedl = (build, ffprobeSha256, ffmpegSha256) => [
  { url: `${RIEDL}/${build}/ffprobe.zip`, sha256: ffprobeSha256, members: { ffprobe: 'ffprobe' } },
  { url: `${RIEDL}/${build}/ffmpeg.zip`, sha256: ffmpegSha256, members: { ffmpeg: 'ffmpeg' } }
];

const FFMPEG_DOWNLOADS = {
  'linux-x64': btbn('linux64', 'tar.xz', '', '1baa4ab43583a6c9882e7c7e61ed3bf16f8f09254c9a4265d616c30fe1fdf173'),
  'linux-arm64': btbn('linuxarm64', 'tar.xz', '', '4d1269102e02fc809d6564c8c914b955e8210c7cda4a0ae6abaa8601a6388c0f'),
  'win32-x64': btbn('win64', 'zip', '.exe', '9eed0a1d7afe36f2ecb44c03104a545c62ef87cc017f7d862ea18bffe0204a14'),
  'win32-arm64': btbn('winarm64', 'zip', '.exe', 'aacf1a4bb73a3da118361d0a7e02dc9a3ebbd805b9218994b1a1cfad2579b73f'),
  'darwin-arm64': riedl('arm64/1795207104_9.1',
    '6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd',
    '1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1'),
  'darwin-x64': riedl('amd64/1795212433_9.1',
    '41ca7b7cba7992e33f1da3f1bf54db8ec103a4d387b1bfac3162062e8b1074ad',
    '35b3d82cccc2c1d644d49d15f5e57eb913a08ef68f798042c90eecec62c51f1e')
};

const defaultDeps = () => ({
  binDir: path.join(DATA_DIR, 'bin'),
  platform: process.platform,
  arch: process.arch,
  fetch: (...a) => fetch(...a),
  runTar: (args) => promisify(execFile)('tar', args, { windowsHide: true }),
  downloads: FFMPEG_DOWNLOADS
});
let deps = defaultDeps();
// Tests only: swap the network, tar, platform and install directory.
const setFfmpegDeps = (patch) => { deps = { ...deps, ...patch }; cachedFfmpegPath = null; inflightDownload = null; };
const resetFfmpegDeps = () => setFfmpegDeps(defaultDeps());

let cachedFfmpegPath = null;
let inflightDownload = null;

const exeName = (name) => (deps.platform === 'win32' ? `${name}.exe` : name);
const exists = (p) => fs.access(p).then(() => true, () => false);

/**
 * Check if a binary exists in PATH
 */
function checkBinaryInPath(binary) {
  const isWindows = process.platform === 'win32';
  const cmd = isWindows ? 'where' : 'which';

  return new Promise((resolve) => {
    // where.exe / which are real executables: no shell needed on any platform
    const check = spawn(cmd, [binary], { windowsHide: true });

    let output = '';
    check.stdout.on('data', (data) => { output += data.toString(); });

    check.on('close', (code) => {
      if (code === 0 && output.trim()) {
        // Return first path found
        resolve(output.trim().split('\n')[0].trim());
      } else {
        resolve(null);
      }
    });

    check.on('error', () => resolve(null));
  });
}

// Extracts only the named members of a verified archive into staging; returns [{ src, name }].
async function extractMembers(archive, members, staging) {
  const entries = Object.keys(members);
  const zip = archive.endsWith('.zip') ? new AdmZip(archive) : null;
  if (!zip) await deps.runTar(['-xf', archive, '-C', staging, ...entries]);

  const staged = [];
  for (const entry of entries) {
    const name = members[entry];
    if (zip) {
      const found = zip.getEntry(entry);
      if (!found || found.isDirectory) throw new Error(`${entry} not found in the ffmpeg archive`);
      await fs.writeFile(path.join(staging, name), found.getData());
      staged.push({ src: path.join(staging, name), name });
      continue;
    }
    const src = path.join(staging, entry);
    const stat = await fs.lstat(src).catch(() => null);
    if (!stat || !stat.isFile()) throw new Error(`${entry} in the ffmpeg archive is not a regular file`);
    staged.push({ src, name });
  }
  return staged;
}

async function installPinned(archives) {
  const binDir = deps.binDir;
  await fs.mkdir(binDir, { recursive: true });
  const staging = await fs.mkdtemp(path.join(binDir, '.ffmpeg-download-'));

  const install = async () => {
    const staged = [];
    for (const [i, { url, sha256, members }] of archives.entries()) {
      const archive = path.join(staging, `archive-${i}${url.endsWith('.tar.xz') ? '.tar.xz' : '.zip'}`);
      console.log(`📥 Downloading ffmpeg ${FFMPEG_VERSION} from ${new URL(url).host}`);
      await downloadVerified(url, archive, { sha256, fetch: deps.fetch, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
      staged.push(...await extractMembers(archive, members, staging));
    }
    // ffmpeg goes last: its presence in data/bin is what marks the install complete.
    const ffmpegName = exeName('ffmpeg');
    staged.sort((a, b) => (a.name === ffmpegName) - (b.name === ffmpegName));
    for (const { src, name } of staged) {
      await fs.chmod(src, 0o755);
      await fs.rename(src, path.join(binDir, name));
    }
    return path.join(binDir, ffmpegName);
  };

  return install().finally(() => fs.rm(staging, { recursive: true, force: true }));
}

/**
 * Download, verify and install the pinned ffmpeg (and ffprobe) for this platform.
 * Concurrent callers share one download. Unsupported platforms get a 503 asking to install ffmpeg.
 */
function downloadFfmpeg() {
  const key = `${deps.platform}-${deps.arch}`;
  const archives = deps.downloads[key];
  if (!archives) {
    return Promise.reject(new HttpError(503, `ffmpeg was not found and there is no verified download for ${key}. Install ffmpeg (it includes ffprobe) and try again.`));
  }
  if (!inflightDownload) {
    console.log(`🔧 FFmpeg not found. Downloading pinned ffmpeg ${FFMPEG_VERSION} for ${key}...`);
    inflightDownload = installPinned(archives)
      .then((ffmpegPath) => { console.log(`✅ FFmpeg installed to ${ffmpegPath}`); return ffmpegPath; })
      .finally(() => { inflightDownload = null; });
  }
  return inflightDownload;
}

/**
 * Get path to ffmpeg binary, downloading if necessary
 */
async function getFfmpegPath() {
  // Return cached path if valid
  if (cachedFfmpegPath && await exists(cachedFfmpegPath)) return cachedFfmpegPath;

  // Check local bin directory first
  const localPath = path.join(deps.binDir, exeName('ffmpeg'));
  if (await exists(localPath)) {
    cachedFfmpegPath = localPath;
    return localPath;
  }

  // Check PATH
  const pathBinary = await checkBinaryInPath('ffmpeg');
  if (pathBinary) {
    cachedFfmpegPath = pathBinary;
    return pathBinary;
  }

  cachedFfmpegPath = await downloadFfmpeg();
  return cachedFfmpegPath;
}

/**
 * Get path to ffprobe binary
 */
async function getFfprobePath() {
  const ffmpegPath = await getFfmpegPath();
  const dir = path.dirname(ffmpegPath);
  // Check same directory as ffmpeg
  const localPath = path.join(dir, exeName('ffprobe'));
  if (await exists(localPath)) return localPath;

  // Check PATH
  const pathBinary = await checkBinaryInPath('ffprobe');
  if (pathBinary) return pathBinary;

  throw new Error('ffprobe not found. It should be installed alongside ffmpeg.');
}

/**
 * Check if ffmpeg is available (without downloading)
 */
async function isFfmpegAvailable() {
  // Check local
  if (await exists(path.join(deps.binDir, exeName('ffmpeg')))) return true;

  // Check PATH
  const pathBinary = await checkBinaryInPath('ffmpeg');
  return !!pathBinary;
}

/**
 * True when ffmpeg and ffprobe are both installed, without downloading anything: isFfmpegAvailable never
 * downloads, and getFfprobePath is only reached once ffmpeg is known to exist. `service` is this module or a
 * test double with the same two methods.
 */
async function ffmpegToolsAvailable(service = module.exports) {
  return (await service.isFfmpegAvailable()) && service.getFfprobePath().then(() => true, () => false);
}

/**
 * Run ffmpeg with arguments
 */
async function runFfmpeg(args) {
  const ffmpegPath = await getFfmpegPath();

  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { windowsHide: true });

    let stderr = '';
    proc.stderr.on('data', (data) => { stderr += data.toString(); });

    proc.on('close', (code) => {
      if (code === 0) resolve({ code, stderr });
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr}`));
    });

    proc.on('error', reject);
  });
}

/**
 * Run ffprobe with arguments
 */
async function runFfprobe(args) {
  const ffprobePath = await getFfprobePath();

  return new Promise((resolve, reject) => {
    const proc = spawn(ffprobePath, args, { windowsHide: true });

    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (data) => { stdout += data.toString(); });
    proc.stderr.on('data', (data) => { stderr += data.toString(); });

    proc.on('close', (code) => {
      if (code === 0) resolve({ code, stdout, stderr });
      else reject(new Error(`ffprobe exited with code ${code}: ${stderr}`));
    });

    proc.on('error', reject);
  });
}

module.exports = {
  getFfmpegPath,
  getFfprobePath,
  isFfmpegAvailable,
  ffmpegToolsAvailable,
  runFfmpeg,
  runFfprobe,
  downloadFfmpeg,
  FFMPEG_DOWNLOADS,
  setFfmpegDeps,
  resetFfmpegDeps
};
