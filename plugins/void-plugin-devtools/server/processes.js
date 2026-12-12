// Processes owned by the same OS user as void-server, listed with ps (fixed arguments), and kill with the rules
// that keep the server alive: never pid 1, never the server itself, the process that started it or its PM2
// daemon, never another user's process, never while the server runs as root, and never a process whose command
// line changed since the owner looked at it. Only SIGTERM and SIGKILL are sent.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { httpError } = require('./errors')

const STATS_ARGS = ['-A', '-ww', '-o', 'pid=,ppid=,uid=,pcpu=,pmem=,etime=,comm=']
const COMMAND_ARGS = ['-A', '-ww', '-o', 'pid=,args=']
const SIGNALS = ['SIGTERM', 'SIGKILL']
const COMMAND_CHARS = 300
const MAX_PID = 2 ** 31 - 1
// ps formats numbers for the C locale only when asked to
const PS_ENV = { ...process.env, LC_ALL: 'C' }

const STATS_LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\S+)\s+(.+)$/
const ARGS_LINE = /^\s*(\d+)(?:\s(.*))?$/

// A positive integer pid (number or digit string), or null. A negative pid would signal a process group.
const parsePid = (value) => {
  const text = typeof value === 'number' ? String(value) : value
  if (typeof text !== 'string' || !/^[1-9][0-9]{0,9}$/.test(text)) return null
  const pid = Number(text)
  return pid <= MAX_PID ? pid : null
}

const parsePsStats = (text) => String(text).split('\n').flatMap((line) => {
  const m = STATS_LINE.exec(line)
  return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), uid: Number(m[3]), cpu: Number(m[4]), mem: Number(m[5]), elapsed: m[6], comm: m[7].trim() }] : []
})

const parsePsArgs = (text) => new Map(String(text).split('\n').flatMap((line) => {
  const m = ARGS_LINE.exec(line)
  return m ? [[Number(m[1]), (m[2] || '').trim()]] : []
}))

// The server's own pid, parent, user id and, under PM2, the daemon's pid (PM2_HOME/pm2.pid, else the parent)
const serverSelf = (env = process.env) => {
  const underPm2 = env.pm_id !== undefined
  const pidFile = path.join(env.PM2_HOME || path.join(os.homedir(), '.pm2'), 'pm2.pid')
  const fromFile = underPm2 && fs.existsSync(pidFile) ? parsePid(fs.readFileSync(pidFile, 'utf8').trim()) : null
  return {
    pid: process.pid,
    ppid: process.ppid,
    uid: typeof process.getuid === 'function' ? process.getuid() : null,
    daemonPid: underPm2 ? (fromFile ?? process.ppid) : null
  }
}

// Why a pid may never be signalled, or null
const protectedReason = (pid, self) => {
  if (pid <= 1) return 'pid 1 is the system init process'
  if (pid === self.pid) return 'this is the void-server process'
  if (pid === self.daemonPid) return 'this is the PM2 daemon that supervises void-server'
  if (pid === self.ppid) return 'this process started void-server'
  return null
}

const roleOf = (pid, self, children) => {
  if (pid === self.pid) return 'server'
  if (pid === self.daemonPid) return 'pm2-daemon'
  if (pid === self.ppid) return 'server-parent'
  return children.has(pid) ? 'server-child' : null
}

// Every pid below root in the parent tree
const descendantsOf = (root, stats) => {
  const kids = new Map()
  for (const p of stats) kids.set(p.ppid, [...(kids.get(p.ppid) || []), p.pid])
  const found = new Set()
  const queue = [...(kids.get(root) || [])]
  while (queue.length) {
    const pid = queue.shift()
    if (found.has(pid)) continue
    found.add(pid)
    queue.push(...(kids.get(pid) || []))
  }
  return found
}

// An executable path shows its file name; a title a process set itself (PM2's daemon) shows as it is
const nameOf = (comm) => (comm.startsWith('/') ? path.basename(comm) : comm)

const tryKill = (kill, pid, signal) => {
  try {
    kill(pid, signal)
    return null
  } catch (err) {
    return err
  }
}

function createProcesses ({ run, kill = process.kill.bind(process), self = serverSelf(), waitMs = 1000 }) {
  const ps = async (args) => {
    const result = await run('ps', args, { env: PS_ENV })
    if (result.code !== 0) throw httpError(503, 'Could not list processes: ps is not available or failed on this system')
    return result.stdout
  }

  const list = async () => {
    if (self.uid == null) throw httpError(501, 'Listing processes needs ps and user ids (macOS or Linux)')
    const stats = parsePsStats(await ps(STATS_ARGS))
    const commands = parsePsArgs(await ps(COMMAND_ARGS))
    const children = descendantsOf(self.pid, stats)
    const processes = stats.filter(p => p.uid === self.uid).map((p) => {
      const full = commands.get(p.pid) ?? p.comm
      const reason = protectedReason(p.pid, self)
      return {
        pid: p.pid,
        ppid: p.ppid,
        name: nameOf(p.comm),
        cpu: p.cpu,
        mem: p.mem,
        elapsed: p.elapsed,
        command: full.slice(0, COMMAND_CHARS),
        commandTruncated: full.length > COMMAND_CHARS,
        role: roleOf(p.pid, self, children),
        protected: Boolean(reason),
        protectedReason: reason
      }
    })
    return { self: { pid: self.pid, daemonPid: self.daemonPid, root: self.uid === 0 }, processes }
  }

  // { pid, signal, name, alive }: alive says whether the process is still there waitMs after the signal
  const killProcess = async ({ pid: rawPid, signal, expectedCommand } = {}) => {
    const pid = parsePid(rawPid)
    if (!pid) throw httpError(400, 'pid must be a positive whole number')
    if (!SIGNALS.includes(signal)) throw httpError(400, `signal must be one of ${SIGNALS.join(', ')}`)
    if (self.uid === 0) throw httpError(403, 'void-server runs as root, so killing processes is disabled')
    const reason = protectedReason(pid, self)
    if (reason) throw httpError(403, `Refused: ${reason}`)
    const target = (await list()).processes.find(p => p.pid === pid)
    if (!target) throw httpError(404, `No process ${pid} owned by the void-server user`)
    if (target.protected) throw httpError(403, `Refused: ${target.protectedReason}`)
    if (expectedCommand !== undefined && expectedCommand !== target.command) {
      throw httpError(409, `Process ${pid} is running something else now; refresh the list and try again`)
    }
    const err = tryKill(kill, pid, signal)
    if (err?.code === 'ESRCH') throw httpError(404, `Process ${pid} has already exited`)
    if (err?.code === 'EPERM') throw httpError(403, `Not permitted to signal process ${pid}`)
    if (err) throw err
    await new Promise(resolve => setTimeout(resolve, waitMs))
    const probe = tryKill(kill, pid, 0)
    return { pid, signal, name: target.name, alive: !probe || probe.code === 'EPERM' }
  }

  return { list, kill: killProcess }
}

module.exports = { createProcesses, parsePid, parsePsStats, parsePsArgs }
