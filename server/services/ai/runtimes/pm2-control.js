// Thin wrapper over the pm2 API. connect() spawns a PM2 daemon when none runs, so only
// pm2Start may connect to a missing daemon; describe and stop check the RPC socket first.
const fs = require('fs');
const os = require('os');
const path = require('path');

let impl = null;
let sockExists = () => {
  const home = process.env.PM2_HOME || path.join(os.homedir(), '.pm2');
  return fs.existsSync(path.join(home, 'rpc.sock'));
};

const getPm2 = () => impl || require('pm2');

// Tests inject a fake pm2 and a socket check so no real daemon is ever touched.
const setPm2ForTests = (fake, { daemonUp } = {}) => {
  impl = fake;
  if (daemonUp) sockExists = daemonUp;
};

const call = (pm2, method, ...args) => new Promise((resolve, reject) => {
  pm2[method](...args, (err, result) => (err ? reject(err) : resolve(result)));
});

async function withConnection(fn) {
  const pm2 = getPm2();
  await call(pm2, 'connect');
  return fn(pm2).finally(() => pm2.disconnect());
}

const describeOn = async (pm2, name) => {
  const list = await call(pm2, 'describe', name);
  const proc = Array.isArray(list) ? list[0] : null;
  if (!proc) return { status: 'absent' };
  const env = proc.pm2_env || {};
  const args = Array.isArray(env.args) ? env.args : String(env.args || '').split(' ').filter(Boolean);
  return { status: env.status === 'online' ? 'online' : 'stopped', args, pid: proc.pid || null };
};

// -> { status: 'absent' | 'online' | 'stopped', args?, pid? }
const pm2Describe = async (name) => {
  if (!sockExists()) return { status: 'absent' };
  return withConnection((pm2) => describeOn(pm2, name));
};

// Replaces any existing app with the same name.
const pm2Start = ({ name, script, args, env }) => withConnection(async (pm2) => {
  if ((await describeOn(pm2, name)).status !== 'absent') await call(pm2, 'delete', name);
  await call(pm2, 'start', { name, script, args, env, interpreter: 'none', autorestart: true });
});

const pm2Stop = async (name) => {
  if (!sockExists()) return;
  await withConnection(async (pm2) => {
    if ((await describeOn(pm2, name)).status !== 'absent') await call(pm2, 'delete', name);
  });
};

module.exports = { pm2Describe, pm2Start, pm2Stop, setPm2ForTests };
