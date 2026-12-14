// Dictation audio for the server's whisper.cpp (POST /api/speech/transcribe): the browser records the mic at
// its own rate, then this turns the samples into a 16 kHz, mono, 16-bit WAV file, so no converter is needed on
// either side. Pure functions, no DOM, so tests/unit can import them.

export const DICTATION_SAMPLE_RATE = 16000;

/** Float32Array chunks -> one Float32Array */
export const joinChunks = chunks => {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
};

/**
 * Samples at `fromRate` -> samples at `toRate` (lower), each output sample the mean of the input samples it
 * covers (a simple low-pass that keeps speech clear and stops aliasing). The same rate is returned as is.
 */
export const downsample = (samples, fromRate, toRate = DICTATION_SAMPLE_RATE) => {
  if (fromRate === toRate) return samples;
  if (!(fromRate > toRate)) throw new Error(`Cannot resample ${fromRate} Hz up to ${toRate} Hz`);
  const ratio = fromRate / toRate;
  const out = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(samples.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += samples[j];
    out[i] = end > start ? sum / (end - start) : 0;
  }
  return out;
};

/** Float samples (-1..1) -> a 16-bit PCM mono WAV file (ArrayBuffer) */
export const encodeWav = (samples, sampleRate = DICTATION_SAMPLE_RATE) => {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const text = (offset, s) =>
    [...s].forEach((ch, i) => view.setUint8(offset + i, ch.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buffer;
};

/** What the mic recorded (chunks at `rate`) -> the WAV file the server takes */
export const dictationWav = (chunks, rate) => encodeWav(downsample(joinChunks(chunks), rate));
