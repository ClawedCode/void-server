// The SuperCollider sandbox: a Docker image built on the owner's machine from docker/supercollider, and
// the `docker run` arguments of one render. docs/SECURITY.md (SuperCollider renderer) explains each flag.
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const IMAGE = 'void-supercollider:local'
const CONTRACT_LABEL = 'org.void-server.supercollider.contract'
const VERSION_LABEL = 'org.opencontainers.image.version'
const CONTEXT_DIR = path.resolve(__dirname, '../../../../docker/supercollider')

// A hash of the build context (Dockerfile, build-score.scd, render.sh), set as a label at build time: an
// image built from other files is reported as needing an update
const contextHash = (dir = CONTEXT_DIR) => {
  const hash = crypto.createHash('sha256')
  for (const name of fs.readdirSync(dir).sort()) hash.update(`${name}\0`).update(fs.readFileSync(path.join(dir, name))).update('\0')
  return hash.digest('hex').slice(0, 16)
}
const CONTRACT = contextHash()

// The SuperCollider version the Dockerfile pins (ARG SUPERCOLLIDER_VERSION=1:3.13.0+repack-3 -> 3.13.0):
// apt installs exactly that version or the build fails, so it labels the image
const pinnedVersion = (dir = CONTEXT_DIR) => {
  const match = /^ARG SUPERCOLLIDER_VERSION=(?:\d+:)?([0-9][0-9.]*)/m.exec(fs.readFileSync(path.join(dir, 'Dockerfile'), 'utf8'))
  return match ? match[1].replace(/\.$/, '') : null
}
const VERSION = pinnedVersion()

// Every render container carries the role label and this server's instance label (a hash of its data
// directory), so a server cleans up only its own containers when it starts
const ROLE_LABEL = 'org.void-server.role=supercollider-render'
const instanceLabel = (dataDir) => `org.void-server.instance=${crypto.createHash('sha256').update(dataDir).digest('hex').slice(0, 12)}`

const LIMITS = Object.freeze({
  memory: '512m', // sclang with the class library is about 150 MB; the rest is headroom for the synthesis
  cpus: '1',
  pids: 64,
  tmpfs: '64m' // /tmp: HOME for sclang and the score file; the audio leaves through stdout
})

// -> argv for `docker build` (install, or update: a full rebuild that also picks up Debian updates)
const buildArgs = ({ update = false } = {}) =>
  ['build', '--pull', ...(update ? ['--no-cache'] : []), '--label', `${CONTRACT_LABEL}=${CONTRACT}`,
    ...(VERSION ? ['--label', `${VERSION_LABEL}=${VERSION}`] : []), '-t', IMAGE, CONTEXT_DIR]

/**
 * -> argv for `docker run` of one render. The container gets no network, a read-only root, no
 * capabilities, no privilege gain, an unprivileged user, capped memory (no swap), CPU and processes, a
 * small tmpfs, and one read-only mount: the job's input directory holding piece.scd. The audio comes back
 * on stdout, so nothing is written to the host. render.sh stops both steps within timeLimitSec, so the
 * container also stops when the server that started it is gone.
 */
const dockerRunArgs = ({ name, instance, inputDir, durationSec, sampleRate, channels, seed, timeLimitSec, image = IMAGE, limits = LIMITS }) => [
  'run', '--rm', '--name', name, '--label', ROLE_LABEL, '--label', instance,
  '--network', 'none',
  '--read-only',
  '--cap-drop', 'ALL',
  '--security-opt', 'no-new-privileges',
  '--user', '65534:65534',
  '--memory', limits.memory, '--memory-swap', limits.memory,
  '--cpus', limits.cpus,
  '--pids-limit', String(limits.pids),
  '--ulimit', 'nofile=256:256',
  '--tmpfs', `/tmp:rw,nosuid,nodev,noexec,size=${limits.tmpfs},mode=1777`,
  '--mount', `type=bind,source=${inputDir},target=/work/in,readonly`,
  '--log-driver', 'none',
  image,
  String(durationSec), String(sampleRate), String(channels), String(seed), String(Math.ceil(timeLimitSec))
]

// `docker image inspect` output (a JSON array) -> { present, contract, version }
const parseInspect = (stdout) => {
  let parsed = null
  try { parsed = JSON.parse(stdout) } catch { parsed = null }
  const labels = (Array.isArray(parsed) && parsed[0]?.Config?.Labels) || {}
  return { present: Array.isArray(parsed) && parsed.length > 0, contract: labels[CONTRACT_LABEL] || null, version: labels[VERSION_LABEL] || null }
}

/**
 * The image as Docker sees it. exec(file, args) resolves { stdout } or rejects with the error (code,
 * stderr). -> { docker: 'missing' | 'down' | 'up', present, contract, version, current }
 */
const inspectImage = async (exec) => {
  const result = await exec('docker', ['image', 'inspect', IMAGE]).then(
    ({ stdout }) => ({ ok: true, stdout }),
    (err) => ({ ok: false, err })
  )
  if (result.ok) {
    const image = parseInspect(result.stdout)
    return { docker: 'up', ...image, current: image.contract === CONTRACT }
  }
  const { err } = result
  if (err.code === 'ENOENT') return { docker: 'missing', present: false, contract: null, version: null, current: false }
  const text = `${err.stderr || ''} ${err.message || ''}`
  if (/no such image/i.test(text)) return { docker: 'up', present: false, contract: null, version: null, current: false }
  return { docker: 'down', present: false, contract: null, version: null, current: false }
}

/**
 * Removes this server's render containers left behind by a crash (exec as for inspectImage). Never
 * rejects; -> the number removed.
 */
const removeOrphans = async (exec, instance) => {
  const listed = await exec('docker', ['ps', '-aq', '--filter', `label=${ROLE_LABEL}`, '--filter', `label=${instance}`]).catch(() => null)
  const ids = listed ? listed.stdout.split(/\s+/).filter(id => /^[0-9a-f]{12,64}$/.test(id)) : []
  if (!ids.length) return 0
  await exec('docker', ['rm', '-f', ...ids]).catch(() => null)
  return ids.length
}

module.exports = {
  IMAGE, CONTRACT, VERSION, contextHash, pinnedVersion, instanceLabel, CONTRACT_LABEL, CONTEXT_DIR, LIMITS,
  buildArgs, dockerRunArgs, inspectImage, parseInspect, removeOrphans
}
