const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const versionService = require('../services/version-service');
const router = require('./ai');
const { runJob, resetJobs } = require('../services/ai/jobs');

const makeRes = () => {
  const res = new EventEmitter();
  res.headers = {}; res.chunks = []; res.writableEnded = false; res.statusCode = 200;
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; res.writableEnded = true; res.emit('finish'); return res; };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.write = (c) => { res.chunks.push(c); };
  res.end = () => { res.writableEnded = true; res.emit('finish'); };
  return res;
};

const post = (url, { address = '127.0.0.1' } = {}) => new Promise((resolve) => {
  const req = new EventEmitter();
  Object.assign(req, { method: 'POST', url, originalUrl: url, headers: { host: '127.0.0.1:4420' }, socket: { remoteAddress: address }, body: {} });
  const res = makeRes();
  res.on('finish', () => resolve(res));
  router.handle(req, res, () => resolve(res));
});

const realIsDocker = versionService.isDocker;
beforeEach(() => { resetJobs(); versionService.isDocker = () => false; });
afterEach(() => { versionService.isDocker = realIsDocker; resetJobs(); });

test('unknown package id -> 404', async () => {
  const res = await post('/software/nope/install');
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.code, 'UNKNOWN_PACKAGE');
});

test('bad action -> 400', async () => {
  const res = await post('/software/claude/explode');
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'INVALID_ACTION');
});

test('non-loopback -> 403', async () => {
  const res = await post('/software/claude/update', { address: '192.168.1.20' });
  assert.equal(res.statusCode, 403);
});

test('docker -> available:false', async () => {
  versionService.isDocker = () => true;
  const res = await post('/software/claude/update');
  assert.deepEqual(res.body, { available: false, reason: 'Not available in the Docker image' });
});

test('busy -> 409 JOB_BUSY (valid request, no install runs)', async () => {
  let release;
  const hold = new Promise((r) => { release = r; });
  const holder = runJob(makeRes(), new EventEmitter(), 'other-job', () => hold);
  const res = await post('/software/claude/update');
  assert.equal(res.statusCode, 409);
  assert.deepEqual({ code: res.body.code, running: res.body.running }, { code: 'JOB_BUSY', running: 'other-job' });
  release();
  await holder;
});
