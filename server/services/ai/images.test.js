const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sniffImageType, normalizeImages, MAX_IMAGE_BYTES, MAX_IMAGES } = require('./images');

// Smallest byte strings that carry each format's signature.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46]);
const GIF = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'void-images-test-'));

test('sniffImageType reads png, jpeg, gif and webp from magic bytes', () => {
  assert.equal(sniffImageType(PNG), 'image/png');
  assert.equal(sniffImageType(JPEG), 'image/jpeg');
  assert.equal(sniffImageType(GIF), 'image/gif');
  assert.equal(sniffImageType(Buffer.from('GIF87a\x01\x00', 'latin1')), 'image/gif');
  assert.equal(sniffImageType(WEBP), 'image/webp');
});

test('sniffImageType rejects everything else, including look-alikes', () => {
  for (const bytes of [
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
    Buffer.from('%PDF-1.7'),
    Buffer.from('BM\x00\x00'), // bmp
    Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WAVEfmt ')]), // a RIFF that is not webp
    Buffer.from([0x89, 0x50, 0x4e, 0x47]), // truncated png signature
    Buffer.alloc(0),
  ]) {
    assert.equal(sniffImageType(bytes), null, bytes.toString('latin1'));
  }
  assert.equal(sniffImageType('not a buffer'), null);
});

test('normalizeImages accepts a Buffer, base64 and a data URL; the sniffed type wins over the claimed one', () => {
  const r = normalizeImages([
    { data: PNG, mimeType: 'image/jpeg' }, // claimed type is ignored
    { data: JPEG.toString('base64') },
    { data: `data:image/gif;base64,${GIF.toString('base64')}` },
  ]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.images.map((i) => i.mimeType), ['image/png', 'image/jpeg', 'image/gif']);
  assert.ok(Buffer.isBuffer(r.images[0].data));
  assert.equal(r.images[0].base64, PNG.toString('base64'));
  assert.equal(r.images[1].bytes, JPEG.length);
});

test('normalizeImages: an empty or missing list is fine and yields no images', () => {
  assert.deepEqual(normalizeImages(undefined), { ok: true, images: [] });
  assert.deepEqual(normalizeImages([]), { ok: true, images: [] });
});

test('normalizeImages rejects unknown formats, bad base64 and malformed entries', () => {
  assert.match(normalizeImages([{ data: Buffer.from('<svg/>') }]).error, /png, jpeg, webp or gif/);
  assert.match(normalizeImages([{ data: '***not base64***' }]).error, /base64/);
  assert.match(normalizeImages([{}]).error, /data or a path/);
  assert.match(normalizeImages([{ data: PNG, path: '/x.png' }]).error, /data or a path/);
  assert.match(normalizeImages('x.png').error, /array/);
  assert.equal(normalizeImages([null]).ok, false);
});

test('normalizeImages enforces the count and per-image size caps', () => {
  assert.equal(MAX_IMAGES, 8);
  assert.equal(MAX_IMAGE_BYTES, 10 * 1024 * 1024);
  const nine = Array.from({ length: 9 }, () => ({ data: PNG }));
  assert.match(normalizeImages(nine).error, /At most 8 images/);
  const big = Buffer.concat([PNG, Buffer.alloc(64)]);
  assert.match(normalizeImages([{ data: big }], { maxBytes: 32 }).error, /larger than/);
  assert.equal(normalizeImages([{ data: big }], { maxBytes: big.length }).ok, true);
  assert.match(normalizeImages([{ data: PNG }, { data: PNG }], { maxCount: 1 }).error, /At most 1 image/);
});

test('normalizeImages reads a path inside an allowed root and sniffs it', () => {
  const root = tmpDir();
  fs.mkdirSync(path.join(root, 'uploads'));
  fs.writeFileSync(path.join(root, 'uploads', 'shot.dat'), WEBP); // the extension says nothing
  const rel = normalizeImages([{ path: 'uploads/shot.dat' }], { roots: [root] });
  assert.equal(rel.ok, true);
  assert.equal(rel.images[0].mimeType, 'image/webp');
  const abs = normalizeImages([{ path: path.join(root, 'uploads', 'shot.dat') }], { roots: [root] });
  assert.equal(abs.ok, true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('normalizeImages refuses paths outside the allowed roots, symlink escapes, missing files and oversized files', () => {
  const root = tmpDir();
  const outside = tmpDir();
  fs.writeFileSync(path.join(outside, 'secret.png'), PNG);
  assert.match(normalizeImages([{ path: path.join(outside, 'secret.png') }], { roots: [root] }).error, /outside/);
  assert.match(normalizeImages([{ path: '../secret.png' }], { roots: [root] }).error, /outside/);
  fs.symlinkSync(path.join(outside, 'secret.png'), path.join(root, 'link.png'));
  assert.match(normalizeImages([{ path: 'link.png' }], { roots: [root] }).error, /outside/);
  assert.match(normalizeImages([{ path: 'missing.png' }], { roots: [root] }).error, /not found/);
  fs.mkdirSync(path.join(root, 'dir.png'));
  assert.match(normalizeImages([{ path: 'dir.png' }], { roots: [root] }).error, /not a file/);
  fs.writeFileSync(path.join(root, 'big.png'), Buffer.concat([PNG, Buffer.alloc(100)]));
  assert.match(normalizeImages([{ path: 'big.png' }], { roots: [root], maxBytes: 50 }).error, /larger than/);
  // A second explicit root is honoured.
  assert.equal(normalizeImages([{ path: path.join(outside, 'secret.png') }], { roots: [root, outside] }).ok, true);
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

test('normalizeImages is idempotent on its own output', () => {
  const once = normalizeImages([{ data: PNG }]);
  const twice = normalizeImages(once.images);
  assert.equal(twice.ok, true);
  assert.equal(twice.images[0].base64, once.images[0].base64);
});
