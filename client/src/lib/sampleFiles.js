// Sample file names for Strudel tracks (data/audio/samples), as the server's name rule has them
// (server/services/audio-samples-service.js, LOCAL_SAMPLE in server/lib/audio-render/strudel/validate.js):
// letters, digits, ".", "_" and "-", starting with a letter or digit, at most 127 characters, ending in an
// audio extension. The server decides; this only suggests a name from an uploaded file's name.

export const SAMPLE_EXTENSIONS = ['wav', 'mp3', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'opus', 'webm'];
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,126}$/;
const MAX_NAME = 127;

const extensionOf = name => {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
};

export const isSampleName = name =>
  typeof name === 'string' && NAME.test(name) && SAMPLE_EXTENSIONS.includes(extensionOf(name));

// "My Kick (1).WAV" -> "My-Kick-1.wav"; null when the name has no audio extension
export const sampleNameFor = fileName => {
  const base = String(fileName ?? '')
    .split(/[\\/]/)
    .pop();
  const ext = extensionOf(base);
  if (!SAMPLE_EXTENSIONS.includes(ext)) return null;
  const stem =
    base
      .slice(0, base.length - ext.length - 1)
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^[^A-Za-z0-9]+/, '')
      .replace(/[-.]+$/, '')
      .slice(0, MAX_NAME - ext.length - 1) || 'sample';
  return `${stem}.${ext}`;
};

// How a track names the file, ready to paste: samples({ kick: 'samples/kick.wav' })
export const sampleSnippet = name => {
  const key =
    name
      .slice(0, name.lastIndexOf('.'))
      .replace(/[^A-Za-z0-9_]+/g, '_')
      .replace(/^(?=\d)/, 's')
      .toLowerCase() || 'sample';
  return `samples({ ${key}: 'samples/${name}' })`;
};
