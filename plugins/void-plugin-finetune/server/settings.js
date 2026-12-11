// Runner settings (data/void-plugin-finetune/settings.json): the ssh host alias and remote directory, and the
// HTTP runner URL. The runner's bearer token is never here: it is the named secret
// void-plugin-finetune/RUNNER_TOKEN. The ssh host must be a Host alias from the owner's ~/.ssh/config, so the
// connection details (user, key, port, jump hosts) stay in the ssh config and never pass through this plugin.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { bad } = require('./errors')
const { checkHostAlias, checkRemoteDir, parseSshHosts } = require('./commands')

const DEFAULTS = { ssh: { host: '', remoteDir: 'void-finetune' }, http: { url: '' } }
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])
const MAX_URL = 500

// https anywhere, http only to this machine (an ssh tunnel, say); no credentials, query or fragment
function checkRunnerUrl (value) {
  if (value === '') return ''
  if (typeof value !== 'string' || value.length > MAX_URL || !URL.canParse(value)) throw bad('runner URL must be an http(s) URL')
  const url = new URL(value)
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname))
  if (!secure) throw bad('runner URL must use https (plain http only to localhost)')
  if (url.username || url.password || url.search || url.hash) throw bad('runner URL must not carry credentials, a query or a fragment')
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

const createSettings = ({ file, lib, sshConfigPath = path.join(os.homedir(), '.ssh', 'config') }) => {
  const { readJson, updateJson } = lib

  const get = async () => {
    const stored = await readJson(file, {})
    return {
      ssh: { ...DEFAULTS.ssh, ...stored.ssh },
      http: { ...DEFAULTS.http, ...stored.http }
    }
  }

  const sshHosts = () => (fs.existsSync(sshConfigPath) ? parseSshHosts(fs.readFileSync(sshConfigPath, 'utf8')) : [])

  // Applies a partial { ssh: { host, remoteDir }, http: { url } }; returns { value, changed } (changed: dotted keys)
  const update = async (patch = {}) => {
    const current = await get()
    const next = { ssh: { ...current.ssh }, http: { ...current.http } }
    const ssh = patch.ssh || {}
    const http = patch.http || {}
    if (ssh.host !== undefined) {
      if (ssh.host !== '') {
        checkHostAlias(ssh.host)
        if (!sshHosts().includes(ssh.host)) throw bad('host must be a Host alias from your ~/.ssh/config')
      }
      next.ssh.host = ssh.host
    }
    if (ssh.remoteDir !== undefined) next.ssh.remoteDir = checkRemoteDir(ssh.remoteDir)
    if (http.url !== undefined) next.http.url = checkRunnerUrl(http.url)
    const changed = ['ssh.host', 'ssh.remoteDir', 'http.url'].filter((key) => {
      const [group, field] = key.split('.')
      return next[group][field] !== current[group][field]
    })
    if (changed.length) await updateJson(file, {}, () => next, { mode: 0o600 })
    return { value: next, changed }
  }

  return { get, update, sshHosts }
}

module.exports = { createSettings }
