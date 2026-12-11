// ffmpeg auto-download: pinned table, SHA-256 verification, member-only extraction, shared in-flight download.
// No network: fetch and tar are injected.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Readable } = require('stream');
const AdmZip = require('adm-zip');

const ffmpeg = require('./ffmpeg-service');
const { downloadVerified } = require('../utils/verified-download');

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const body = (buf) => Readable.toWeb(Readable.from([buf]));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ffmpeg-svc-'));

const zipOf = (files) => {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) zip.addFile(name, Buffer.from(content));
  return zip.toBuffer();
};

const fakeFetch = (byUrl, calls = []) => async (url) => {
  calls.push(url);
  return { ok: true, status: 200, url, headers: new Map(), body: body(byUrl[url]) };
};

const zipSpec = (archive) => [{
  url: 'https://example.test/ffmpeg.zip',
  sha256: sha(archive),
  members: { 'build/bin/ffprobe': 'ffprobe', 'build/bin/ffmpeg': 'ffmpeg' }
}];

test.afterEach(() => ffmpeg.resetFfmpegDeps());

test('every pinned download is https, carries a SHA-256 and installs ffmpeg and ffprobe', () => {
  const keys = Object.keys(ffmpeg.FFMPEG_DOWNLOADS).sort();
  assert.deepEqual(keys, ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64']);
  for (const [key, archives] of Object.entries(ffmpeg.FFMPEG_DOWNLOADS)) {
    const exe = key.startsWith('win32') ? '.exe' : '';
    const installed = archives.flatMap((a) => Object.values(a.members)).sort();
    assert.deepEqual(installed, [`ffmpeg${exe}`, `ffprobe${exe}`], key);
    for (const a of archives) {
      assert.match(a.url, /^https:\/\//, key);
      assert.doesNotMatch(a.url, /latest/, key);
      assert.match(a.sha256, /^[0-9a-f]{64}$/, key);
    }
  }
});

test('an unsupported platform answers 503 with install guidance and never downloads', async () => {
  const calls = [];
  ffmpeg.setFfmpegDeps({ platform: 'freebsd', arch: 'x64', fetch: fakeFetch({}, calls), binDir: tmp() });
  await assert.rejects(ffmpeg.downloadFfmpeg(), (err) => err.status === 503 && /Install ffmpeg/.test(err.message));
  assert.equal(calls.length, 0);
});

test('a verified zip installs only the named members and removes staging', async () => {
  const binDir = tmp();
  const archive = zipOf({ 'build/bin/ffmpeg': 'FFMPEG', 'build/bin/ffprobe': 'FFPROBE', 'build/bin/ffplay': 'X' });
  const spec = zipSpec(archive);
  ffmpeg.setFfmpegDeps({ platform: 'linux', arch: 'x64', binDir, downloads: { 'linux-x64': spec }, fetch: fakeFetch({ [spec[0].url]: archive }) });

  const installed = await ffmpeg.downloadFfmpeg();
  assert.equal(installed, path.join(binDir, 'ffmpeg'));
  assert.deepEqual(fs.readdirSync(binDir).sort(), ['ffmpeg', 'ffprobe']);
  assert.equal(fs.readFileSync(path.join(binDir, 'ffprobe'), 'utf8'), 'FFPROBE');
  assert.equal(await ffmpeg.isFfmpegAvailable(), true);
});

test('a SHA-256 mismatch installs nothing', async () => {
  const binDir = tmp();
  const archive = zipOf({ 'build/bin/ffmpeg': 'FFMPEG', 'build/bin/ffprobe': 'FFPROBE' });
  const spec = [{ ...zipSpec(archive)[0], sha256: 'a'.repeat(64) }];
  ffmpeg.setFfmpegDeps({ platform: 'linux', arch: 'x64', binDir, downloads: { 'linux-x64': spec }, fetch: fakeFetch({ [spec[0].url]: archive }) });

  await assert.rejects(ffmpeg.downloadFfmpeg(), /SHA-256/);
  assert.deepEqual(fs.readdirSync(binDir), []);
});

test('concurrent callers share one in-flight download', async () => {
  const binDir = tmp();
  const archive = zipOf({ 'build/bin/ffmpeg': 'FFMPEG', 'build/bin/ffprobe': 'FFPROBE' });
  const spec = zipSpec(archive);
  const calls = [];
  ffmpeg.setFfmpegDeps({ platform: 'linux', arch: 'x64', binDir, downloads: { 'linux-x64': spec }, fetch: fakeFetch({ [spec[0].url]: archive }, calls) });

  const [a, b, c] = await Promise.all([ffmpeg.downloadFfmpeg(), ffmpeg.downloadFfmpeg(), ffmpeg.downloadFfmpeg()]);
  assert.equal(calls.length, 1);
  assert.equal(a, b);
  assert.equal(b, c);
});

test('tar archives extract only the named members and refuse a non-regular member', async () => {
  const archive = Buffer.from('pretend tar.xz');
  const spec = [{ url: 'https://example.test/ffmpeg.tar.xz', sha256: sha(archive), members: { 'b/bin/ffprobe': 'ffprobe', 'b/bin/ffmpeg': 'ffmpeg' } }];
  const tarCalls = [];
  const runTar = (link) => async (args) => {
    tarCalls.push(args);
    const staging = args[3];
    fs.mkdirSync(path.join(staging, 'b', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(staging, 'b', 'bin', 'ffprobe'), 'FFPROBE');
    if (link) fs.symlinkSync('/etc/passwd', path.join(staging, 'b', 'bin', 'ffmpeg'));
    else fs.writeFileSync(path.join(staging, 'b', 'bin', 'ffmpeg'), 'FFMPEG');
  };
  const base = { platform: 'linux', arch: 'arm64', downloads: { 'linux-arm64': spec }, fetch: fakeFetch({ [spec[0].url]: archive }) };

  const binDir = tmp();
  ffmpeg.setFfmpegDeps({ ...base, binDir, runTar: runTar(false) });
  await ffmpeg.downloadFfmpeg();
  assert.deepEqual(tarCalls[0].slice(4), ['b/bin/ffprobe', 'b/bin/ffmpeg']);
  assert.deepEqual(fs.readdirSync(binDir).sort(), ['ffmpeg', 'ffprobe']);

  const linkDir = tmp();
  ffmpeg.setFfmpegDeps({ ...base, binDir: linkDir, runTar: runTar(true) });
  await assert.rejects(ffmpeg.downloadFfmpeg(), /not a regular file/);
  assert.deepEqual(fs.readdirSync(linkDir), []);
});

test('downloadVerified refuses non-https URLs and redirects off https', async () => {
  const dest = path.join(tmp(), 'out');
  const data = Buffer.from('bytes');
  await assert.rejects(downloadVerified('http://example.test/x', dest, { sha256: sha(data), fetch: fakeFetch({}) }), /non-https/);
  const downgrade = async () => ({ ok: true, status: 200, url: 'http://example.test/x', headers: new Map(), body: body(data) });
  await assert.rejects(downloadVerified('https://example.test/x', dest, { sha256: sha(data), fetch: downgrade }), /off https/);
  await assert.rejects(downloadVerified('https://example.test/x', dest, { sha256: 'nope', fetch: fakeFetch({}) }), /pinned SHA-256/);
  assert.equal(fs.existsSync(dest), false);
});
