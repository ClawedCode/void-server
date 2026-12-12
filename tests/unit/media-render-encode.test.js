// ffmpeg argument lists for each output format (pure; the real encoders run in the e2e test).
const test = require('node:test')
const assert = require('node:assert/strict')
const { encodeArgs, gifPaletteArgs, gifEncodeArgs, FORMATS } = require('../../server/lib/media-render/encode')

const after = (args, flag) => args[args.indexOf(flag) + 1]

test('every format has an extension and a content type', () => {
  assert.deepEqual(FORMATS, {
    mp4: { ext: 'mp4', contentType: 'video/mp4' },
    webm: { ext: 'webm', contentType: 'video/webm' },
    gif: { ext: 'gif', contentType: 'image/gif' },
    png: { ext: 'png', contentType: 'image/png' }
  })
})

test('frames come in as PNGs on stdin at the render frame rate', () => {
  for (const format of ['mp4', 'webm', 'gif']) {
    const args = encodeArgs({ format, fps: 24, output: '/tmp/out' })
    assert.equal(after(args, '-f'), 'image2pipe')
    assert.equal(after(args, '-framerate'), '24')
    assert.equal(after(args, '-c:v'), 'png')
    assert.equal(after(args, '-i'), 'pipe:0')
    assert.equal(args.at(-1), '/tmp/out')
  }
})

test('mp4 is H.264 yuv420p with even dimensions and faststart', () => {
  const args = encodeArgs({ format: 'mp4', fps: 30, output: 'o.mp4' })
  assert.ok(args.includes('libx264'))
  assert.equal(after(args, '-pix_fmt'), 'yuv420p')
  assert.equal(after(args, '-movflags'), '+faststart')
  assert.match(after(args, '-vf'), /pad=ceil\(iw\/2\)\*2:ceil\(ih\/2\)\*2/)
  assert.ok(!args.includes('-c:a'))
})

test('webm is VP9', () => {
  const args = encodeArgs({ format: 'webm', fps: 30, output: 'o.webm' })
  assert.ok(args.includes('libvpx-vp9'))
  assert.equal(after(args, '-pix_fmt'), 'yuv420p')
})

test('audio is read through the file protocol only, padded and cut to the video length', () => {
  const mp4 = encodeArgs({ format: 'mp4', fps: 30, frames: 45, output: 'o.mp4', audio: '/data/a.wav' })
  const audioInput = mp4.indexOf('file:/data/a.wav')
  assert.ok(audioInput > 0)
  assert.equal(mp4[audioInput - 1], '-i')
  assert.equal(mp4[mp4.lastIndexOf('-protocol_whitelist', audioInput) + 1], 'file')
  assert.ok(mp4.lastIndexOf('-protocol_whitelist', audioInput) > mp4.indexOf('pipe:0'))
  assert.deepEqual(mp4.filter((a, i) => mp4[i - 1] === '-map'), ['0:v', '1:a'])
  assert.equal(after(mp4, '-c:a'), 'aac')
  assert.equal(after(mp4, '-af'), 'apad')
  // An exact cut at frames / fps: -shortest cuts at the muxer and overshoots when frames arrive slowly
  assert.equal(after(mp4, '-t'), '1.5')
  assert.ok(!mp4.includes('-shortest'))

  const webm = encodeArgs({ format: 'webm', fps: 24, frames: 12, output: 'o.webm', audio: '/data/a.wav' })
  assert.equal(after(webm, '-c:a'), 'libopus')
  assert.equal(after(webm, '-t'), '0.5')

  assert.throws(() => encodeArgs({ format: 'gif', fps: 10, output: 'o', audio: '/a.wav' }), /audio/)
})

test('gif goes through a lossless intermediate, a palette and paletteuse', () => {
  const first = encodeArgs({ format: 'gif', fps: 10, output: 'frames.mkv' })
  assert.equal(after(first, '-c:v'), 'png')
  assert.ok(first.includes('ffv1'))
  const palette = gifPaletteArgs({ input: 'frames.mkv', palette: 'p.png' })
  assert.match(after(palette, '-vf'), /^palettegen/)
  assert.equal(palette.at(-1), 'p.png')
  const gif = gifEncodeArgs({ input: 'frames.mkv', palette: 'p.png', output: 'o.gif' })
  assert.match(after(gif, '-lavfi'), /paletteuse/)
  assert.equal(after(gif, '-loop'), '0')
  assert.equal(gif.at(-1), 'o.gif')
})
