// ffmpeg argument lists for render output, and a frame encoder fed PNGs on stdin. Always argument
// arrays through spawn, never a shell. Audio is read only through the file protocol, so a playlist
// file cannot make ffmpeg reach the network.
const { spawn } = require('child_process')

const FORMATS = {
  mp4: { ext: 'mp4', contentType: 'video/mp4' },
  webm: { ext: 'webm', contentType: 'video/webm' },
  gif: { ext: 'gif', contentType: 'image/gif' },
  png: { ext: 'png', contentType: 'image/png' }
}

const frameInput = (fps) => ['-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', 'pipe:0']
const audioInput = (audio) => ['-protocol_whitelist', 'file', '-i', `file:${audio}`]
// Silence pads short audio; -shortest then ends the file with the video
const audioOutput = (codec, bitrate) => ['-map', '0:v', '-map', '1:a', '-af', 'apad', '-c:a', codec, '-b:a', bitrate, '-shortest']

const VIDEO_CODECS = {
  // yuv420p needs even dimensions: pad odd sizes by one pixel
  mp4: ['-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'],
  webm: ['-c:v', 'libvpx-vp9', '-crf', '32', '-b:v', '0', '-row-mt', '1', '-pix_fmt', 'yuv420p'],
  // gif: a lossless intermediate first; gifPaletteArgs and gifEncodeArgs make the gif from it
  gif: ['-c:v', 'ffv1']
}
const AUDIO_CODECS = { mp4: ['aac', '192k'], webm: ['libopus', '128k'] }

// Frames (PNG on stdin) -> output. For gif, output is the intermediate (.mkv)
const encodeArgs = ({ format, fps, output, audio = null }) => {
  if (!VIDEO_CODECS[format]) throw new Error(`No encoder for ${format}`)
  if (audio && !AUDIO_CODECS[format]) throw new Error(`${format} output cannot carry audio`)
  return [
    '-v', 'error', '-y',
    ...frameInput(fps),
    ...(audio ? [...audioInput(audio), ...audioOutput(...AUDIO_CODECS[format])] : []),
    ...VIDEO_CODECS[format],
    output
  ]
}

const gifPaletteArgs = ({ input, palette }) =>
  ['-v', 'error', '-y', '-i', input, '-vf', 'palettegen=stats_mode=diff', '-frames:v', '1', '-update', '1', palette]

const gifEncodeArgs = ({ input, palette, output }) =>
  ['-v', 'error', '-y', '-i', input, '-i', palette, '-lavfi', '[0:v][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle', '-loop', '0', output]

// Spawns ffmpeg reading frames from stdin. write(buffer) resolves once the chunk is handed to the
// pipe; finish() closes stdin and resolves when ffmpeg exits cleanly; kill() stops it.
const startEncoder = (bin, args) => {
  const proc = spawn(bin, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
  let stderr = ''
  proc.stderr.on('data', (data) => { stderr = (stderr + data).slice(-4000) })
  // EPIPE after ffmpeg exits surfaces through `done` instead
  proc.stdin.on('error', () => {})
  const done = new Promise((resolve, reject) => {
    proc.on('error', reject)
    proc.on('close', (code, signal) => {
      if (code === 0) return resolve()
      const last = stderr.trim().split('\n').pop()
      reject(new Error(`ffmpeg failed: ${last || `exit ${code ?? signal}`}`))
    })
  })
  done.catch(() => {})
  const write = (chunk) => new Promise((resolve, reject) => {
    proc.stdin.write(chunk, (err) => {
      if (!err) return resolve()
      done.then(() => reject(err), reject)
    })
  })
  const finish = () => {
    proc.stdin.end()
    return done
  }
  const kill = () => { proc.kill('SIGKILL') }
  return { write, finish, kill }
}

module.exports = { FORMATS, encodeArgs, gifPaletteArgs, gifEncodeArgs, startEncoder }
