// Hardware detection for the AI setup recommendation. Cached per process.
const nodeOs = require('os');
const { execFile } = require('child_process');

const GB = 1024 ** 3;

// Resolves { error, stdout }; never rejects. No shell.
const run = (cmd, args, timeout) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (error, stdout) => resolve({ error, stdout: stdout || '' }));
  });

const parseNvidiaSmi = (text) => {
  const vrams = String(text || '')
    .split('\n')
    .map((line) => line.match(/,\s*(\d+)\s*MiB/i))
    .filter(Boolean)
    .map((m) => Math.round(Number(m[1]) / 1024));
  if (!vrams.length) return { status: 'unknown', maxVramGb: 0 };
  return { status: 'available', maxVramGb: Math.max(...vrams) };
};

let cached = null;

const _resetCache = () => { cached = null; };

const detect = async ({ os = nodeOs, execFileImpl = run } = {}) => {
  if (cached) return cached;
  const platform = os.platform();
  const arch = os.arch();
  const chip = os.cpus()[0]?.model || null;

  let macosVersion = null;
  if (platform === 'darwin') {
    const { error, stdout } = await execFileImpl('sw_vers', ['-productVersion'], 1500);
    if (!error && stdout.trim()) macosVersion = stdout.trim();
  }

  const smi = await execFileImpl('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader'], 3000);
  const cuda = smi.error
    ? { status: smi.error.code === 'ENOENT' ? 'absent' : 'unknown', maxVramGb: 0 }
    : parseNvidiaSmi(smi.stdout);

  cached = {
    platform,
    arch,
    appleSilicon: platform === 'darwin' && arch === 'arm64',
    chip,
    macosVersion,
    totalMemoryGb: Math.round(os.totalmem() / GB),
    cuda,
  };
  return cached;
};

module.exports = { detect, parseNvidiaSmi, _resetCache };
