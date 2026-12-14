// Voice in chat, local first. Pure helpers (no React, no DOM at import time) so tests/unit can import them.
//
// Reading aloud uses the browser's speech synthesis with on-device voices only (SpeechSynthesisVoice.localService),
// so the reply text never leaves the machine. Network voices (Chrome's "Google ..." voices, for one) send the text
// to the browser vendor; they are offered only after the owner turns them on.
//
// Dictation uses the browser's speech recognition. Where the browser can recognise on the device
// (SpeechRecognition.available({ processLocally: true })), that is used and nothing else is. Where it cannot,
// recognition is done by the browser vendor's servers (Chrome sends the audio to Google), so dictation stays off
// until the owner allows cloud recognition on that device. void-server itself never receives or stores audio.

export const VOICE_STORAGE_KEY = 'chat.voice';
export const VOICE_DEFAULTS = Object.freeze({
  voiceURI: null,
  rate: 1,
  allowNetworkVoices: false,
  allowCloudRecognition: false,
});
export const RATE_RANGE = Object.freeze({ min: 0.5, max: 2, step: 0.1 });

// Stored settings with anything unknown or out of range replaced by the default
export const normalizeVoiceSettings = value => {
  const v = value && typeof value === 'object' ? value : {};
  const rate = Number(v.rate);
  return {
    voiceURI: typeof v.voiceURI === 'string' && v.voiceURI ? v.voiceURI : null,
    rate:
      Number.isFinite(rate) && rate >= RATE_RANGE.min && rate <= RATE_RANGE.max
        ? rate
        : VOICE_DEFAULTS.rate,
    allowNetworkVoices: v.allowNetworkVoices === true,
    allowCloudRecognition: v.allowCloudRecognition === true,
  };
};

// The voices that may be used: on-device ones, plus network ones once allowed. On-device first, then by name.
export const usableVoices = (voices, { allowNetworkVoices = false } = {}) =>
  (Array.isArray(voices) ? voices : [])
    .filter(v => v && (v.localService || allowNetworkVoices))
    .sort(
      (a, b) =>
        Number(b.localService) - Number(a.localService) ||
        String(a.name).localeCompare(String(b.name))
    );

/**
 * The voice to read with: the chosen one while it is still usable, else an on-device default voice for the
 * language, else the first on-device voice for the language, else the first usable voice. null when none is usable.
 */
export const pickVoice = (voices, settings, language = 'en') => {
  const usable = usableVoices(voices, settings);
  if (!usable.length) return null;
  const chosen = settings?.voiceURI && usable.find(v => v.voiceURI === settings.voiceURI);
  if (chosen) return chosen;
  const lang = String(language || 'en')
    .toLowerCase()
    .split('-')[0];
  const sameLang = usable.filter(v => String(v.lang).toLowerCase().startsWith(lang));
  return sameLang.find(v => v.default) || sameLang[0] || usable[0];
};

// Memory labels and markdown marks a voice would read out literally
const LABEL_BRACKET =
  /\[\s*M\d{1,3}(?:-[a-z0-9]{4})?(?:\s*[,;]\s*M\d{1,3}(?:-[a-z0-9]{4})?)*\s*\]/g;

/** Text as it should be spoken: no memory labels, code fences, markdown marks or link targets */
export const speakableText = text =>
  String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' (code) ')
    .replace(LABEL_BRACKET, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`#>~]+/g, '')
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

// Utterances longer than this are split at sentence ends: some engines stop reading long text part way
export const MAX_UTTERANCE_CHARS = 220;

/** Text split into pieces of at most `max` characters, at sentence ends where it can, else at spaces */
export const splitForSpeech = (text, max = MAX_UTTERANCE_CHARS) => {
  const sentences = String(text ?? '').match(/[^.!?\n]+[.!?]*\s*|\n+/g) || [];
  const pieces = [];
  let current = '';
  const flush = () => {
    if (current.trim()) pieces.push(current.trim());
    current = '';
  };
  for (const sentence of sentences) {
    if ((current + sentence).length <= max) {
      current += sentence;
      continue;
    }
    flush();
    if (sentence.length <= max) {
      current = sentence;
      continue;
    }
    for (const word of sentence.split(/\s+/)) {
      if ((current + ' ' + word).trim().length > max) flush();
      current = current ? `${current} ${word}` : word;
    }
  }
  flush();
  return pieces;
};

/**
 * What dictation can do in this browser, from the SpeechRecognition constructor (or undefined) and the answer of
 * its on-device check (`available({ langs, processLocally: true })`, or null when the browser has no such check):
 *   { mode: 'none' }                      no speech recognition
 *   { mode: 'local' }                     on-device, ready
 *   { mode: 'local-install' }             on-device once the browser downloads the language model (owner's click)
 *   { mode: 'local-installing' }          that download is under way
 *   { mode: 'cloud' }                     only the vendor's servers recognise speech
 */
export const recognitionMode = (Ctor, onDeviceStatus) => {
  if (typeof Ctor !== 'function') return { mode: 'none' };
  if (onDeviceStatus === 'available') return { mode: 'local' };
  if (onDeviceStatus === 'downloadable') return { mode: 'local-install' };
  if (onDeviceStatus === 'downloading') return { mode: 'local-installing' };
  return { mode: 'cloud' };
};

// Whether the mic may listen now: on the device, or in the cloud once allowed on this device (also while the
// on-device model is not installed)
export const canDictate = (mode, settings) =>
  mode === 'local' ||
  ((mode === 'cloud' || mode === 'local-install') && settings?.allowCloudRecognition === true);

/** Dictated text added to what is already in the message box, with one space between */
export const appendDictation = (current, spoken) => {
  const add = String(spoken ?? '').trim();
  if (!add) return current;
  const base = String(current ?? '');
  return base && !/\s$/.test(base) ? `${base} ${add}` : `${base}${add}`;
};
