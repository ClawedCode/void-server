// The whisper.cpp sandbox: a Docker image built on the owner's machine from docker/whisper, and the
// `docker run` arguments of one transcription. docs/SECURITY.md (Dictation) explains each flag; the
// pattern is the SuperCollider renderer's (lib/audio-render/supercollider/docker.js).
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { instanceLabel } = require('../audio-render/supercollider/docker')

const IMAGE = 'void-whisper:local'
const CONTRACT_LABEL = 'org.void-server.whisper.contract'
const VERSION_LABEL = 'org.opencontainers.image.version'
const CONTEXT_DIR = path.resolve(__dirname, '../../../docker/whisper')

// A hash of the build context: an image built from other files is reported as needing an update
const contextHash = (dir = CONTEXT_DIR) => {
  const hash = crypto.createHash('sha256')
  for (const name of fs.readdirSync(dir).sort()) hash.update(`${name}\0`).update(fs.readFileSync(path.join(dir, name))).update('\0')
  return hash.digest('hex').slice(0, 16)
}
const CONTRACT = contextHash()

// The whisper.cpp release the Dockerfile pins (ARG WHISPER_VERSION=1.9.6); the build checks its archive's hash
const pinnedVersion = (dir = CONTEXT_DIR) => {
  const match = /^ARG WHISPER_VERSION=([0-9][0-9.]*)/m.exec(fs.readFileSync(path.join(dir, 'Dockerfile'), 'utf8'))
  return match ? match[1].replace(/\.$/, '') : null
}
const VERSION = pinnedVersion()

// Every transcription container carries the role label and this server's instance label (a hash of its
// data directory, shared with the SuperCollider renderer), so a server cleans up only its own containers
const ROLE_LABEL = 'org.void-server.role=whisper-transcribe'

// The small multilingual model needs about 1 GB; the rest is headroom
const LIMITS = Object.freeze({ memory: '1536m', cpus: 4, pids: 64, tmpfs: '16m' })

// -> argv for `docker build` (install, or update: a full rebuild without the build cache)
const buildArgs = ({ update = false } = {}) =>
  ['build', '--pull', ...(update ? ['--no-cache'] : []), '--label', `${CONTRACT_LABEL}=${CONTRACT}`,
    ...(VERSION ? ['--label', `${VERSION_LABEL}=${VERSION}`] : []), '-t', IMAGE, CONTEXT_DIR]

/**
 * -> argv for `docker run` of one transcription. No network, a read-only root, no capabilities, no
 * privilege gain, an unprivileged user, capped memory (no swap), CPU and processes, a small tmpfs, and two
 * read-only mounts: the job directory holding audio.wav and the model file. The text comes back on stdout.
 * whisperArgs: whisper-cli's arguments (paths as the container sees them).
 */
const dockerRunArgs = ({ name, instance, inputDir, modelFile, threads, whisperArgs, image = IMAGE, limits = LIMITS }) => [
  'run', '--rm', '--name', name, '--label', ROLE_LABEL, '--label', instance,
  '--network', 'none',
  '--read-only',
  '--cap-drop', 'ALL',
  '--security-opt', 'no-new-privileges',
  '--user', '65534:65534',
  '--memory', limits.memory, '--memory-swap', limits.memory,
  '--cpus', String(Math.min(threads, limits.cpus)),
  '--pids-limit', String(limits.pids),
  '--ulimit', 'nofile=256:256',
  '--tmpfs', `/tmp:rw,nosuid,nodev,noexec,size=${limits.tmpfs},mode=1777`,
  '--mount', `type=bind,source=${inputDir},target=/work/in,readonly`,
  '--mount', `type=bind,source=${modelFile},target=/models/model.bin,readonly`,
  '--log-driver', 'none',
  image,
  ...whisperArgs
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
  const result = await exec('docker', ['image', 'inspect', IMAGE]).then(({ stdout }) => ({ ok: true, stdout }), (err) => ({ ok: false, err }))
  const none = { present: false, contract: null, version: null, current: false }
  if (result.ok) {
    const image = parseInspect(result.stdout)
    return { docker: 'up', ...image, current: image.contract === CONTRACT }
  }
  const { err } = result
  if (err.code === 'ENOENT') return { docker: 'missing', ...none }
  if (/no such image/i.test(`${err.stderr || ''} ${err.message || ''}`)) return { docker: 'up', ...none }
  return { docker: 'down', ...none }
}

// Removes this server's transcription containers left behind by a crash; never rejects -> the number removed
const removeOrphans = async (exec, instance) => {
  const listed = await exec('docker', ['ps', '-aq', '--filter', `label=${ROLE_LABEL}`, '--filter', `label=${instance}`]).catch(() => null)
  const ids = listed ? listed.stdout.split(/\s+/).filter(id => /^[0-9a-f]{12,64}$/.test(id)) : []
  if (!ids.length) return 0
  await exec('docker', ['rm', '-f', ...ids]).catch(() => null)
  return ids.length
}

module.exports = {
  IMAGE, CONTRACT, VERSION, CONTRACT_LABEL, CONTEXT_DIR, LIMITS,
  contextHash, instanceLabel, buildArgs, dockerRunArgs, inspectImage, removeOrphans
}
