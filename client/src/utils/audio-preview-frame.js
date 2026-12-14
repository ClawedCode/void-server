// The audio preview frame: track code (Tone.js) is run inside an <iframe sandbox="allow-scripts">.
// Without allow-same-origin the frame has an opaque origin, so the code cannot read the app's storage
// (where the owner key lives), reach the app's DOM, or call the API as the owner. The player is nested in
// a wrapper document and cannot reach any host (player-frame.js). The app and the player talk only
// through the messages below; everything the player sends is treated as untrusted.
//
// App -> frame: { type: 'init', code } | 'play' | 'stop' | 'mute' | 'unmute' | 'rewind'
//               | { type: 'mute-instrument' | 'unmute-instrument', instrumentType }
// Frame -> app: 'ready' | 'playing' | 'stopped' | 'blocked' | { type: 'error', error }
//               | { type: 'progress', started, currentTime, duration, volumes: { <instrument>: dB } }
//               | { type: 'resource-blocked', uri } (player-frame.js: the policy refused a URL, or a
//                 keyword such as eval, once each; the app keeps only the host or the keyword)
//
// 'blocked': the browser did not let the frame start audio on the app's click (Safari wants the
// click inside the frame's own document). The player then lays the frame over its play button, so
// the next click lands in the frame and starts playback.

import {
  MAX_BLOCKED_URI,
  MAX_BLOCKED_NOTES,
  dataScript,
  playerHead,
  playerWindow,
  wrapPlayerDocument,
} from './player-frame.js';

export { playerWindow };

export const PREVIEW_FRAME_CLASS = 'audio-preview-iframe';
export const PREVIEW_SANDBOX = 'allow-scripts';
// A click in the app does not activate a cross-origin frame; with this, browsers that delegate
// autoplay (Chrome) let the frame's AudioContext start on it
export const PREVIEW_ALLOW = 'autoplay';

// What an opaque origin looks like on a message event
const FRAME_ORIGIN = 'null';
const MAX_ERROR_LENGTH = 500;
const MAX_VOLUMES = 64;
const MAX_NAME_LENGTH = 64;
// What a CSP violation names when it is not a URL
const BLOCKED_KEYWORDS = [
  'inline',
  'eval',
  'wasm-eval',
  'trusted-types-sink',
  'trusted-types-policy',
];
const NETWORK_PROTOCOLS = ['http:', 'https:', 'ws:', 'wss:'];
// Messages that carry nothing but their type
const SIGNALS = ['ready', 'playing', 'stopped', 'blocked'];
// How long the frame waits for its AudioContext to run before it reports 'blocked'
const START_GRACE_MS = 500;

// A finite number of seconds, never negative (Tone reports about -1e-13 for a transport just set to 0)
const seconds = value =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : null;

// { name: dB } with only short names and real numbers (-Infinity is a muted instrument)
const readVolumes = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const entries = Object.entries(value)
    .filter(
      ([name, db]) => name.length <= MAX_NAME_LENGTH && typeof db === 'number' && !Number.isNaN(db)
    )
    .slice(0, MAX_VOLUMES);
  return Object.fromEntries(entries);
};

// What a blocked URL names, read here rather than taken from the player: the host of a network URL (the
// URL parser gives it in ASCII, punycode for a non-ASCII name, without user or path), a known keyword, or
// else just the scheme. Null for anything else.
const readBlocked = uri => {
  if (typeof uri !== 'string' || uri.length > MAX_BLOCKED_URI) return null;
  if (BLOCKED_KEYWORDS.includes(uri)) return { what: uri, network: false };
  if (!URL.canParse(uri)) return null;
  const url = new URL(uri);
  if (NETWORK_PROTOCOLS.includes(url.protocol) && url.host)
    return { what: url.host, network: true };
  return { what: url.protocol, network: false };
};

// The message a preview frame sent, rebuilt from the fields the app uses, or null when the event is
// not from that frame's sandboxed document or is not a known message.
export const readPreviewMessage = (event, frameWindow) => {
  if (!frameWindow || event.source !== frameWindow || event.origin !== FRAME_ORIGIN) return null;
  const data = event.data;
  if (!data || typeof data !== 'object') return null;
  if (SIGNALS.includes(data.type)) return { type: data.type };
  if (data.type === 'error') {
    const error = typeof data.error === 'string' && data.error ? data.error : 'Playback failed';
    return { type: 'error', error: error.slice(0, MAX_ERROR_LENGTH) };
  }
  if (data.type === 'resource-blocked') {
    const blocked = readBlocked(data.uri);
    return blocked && { type: 'resource-blocked', ...blocked };
  }
  if (data.type === 'progress') {
    const currentTime = seconds(data.currentTime);
    const duration = seconds(data.duration);
    if (currentTime === null || duration === null) return null;
    return {
      type: 'progress',
      started: data.started === true,
      currentTime,
      duration,
      volumes: readVolumes(data.volumes),
    };
  }
  return null;
};

// The blocked notes a player keeps: each thing once, at most as many as a frame reports
export const addBlocked = (list, { what, network }) =>
  list.length >= MAX_BLOCKED_NOTES || list.some(item => item.what === what)
    ? list
    : [...list, { what, network }];

// What the player says about blocked things, or null when nothing was blocked
export const blockedNote = list => {
  const hosts = list.filter(item => item.network).map(item => item.what);
  const others = list.filter(item => !item.network).map(item => item.what);
  const parts = [];
  if (hosts.length) {
    parts.push(
      `This track loads from ${hosts.join(', ')}. The player has no network access, so what it loads from there stays silent.`
    );
  }
  if (others.length) parts.push(`The player's security policy refused: ${others.join(', ')}.`);
  return parts.length ? parts.join(' ') : null;
};

// An opaque origin cannot be named as a target, hence '*'. Nothing sent is secret: the track's own
// code and playback commands.
export const postToPreview = (frameWindow, message) => frameWindow?.postMessage(message, '*');

// The player of the first preview frame on the page (the mood page has one player and a timeline that
// follows it)
export const findPreviewWindow = (doc = globalThis.document) =>
  playerWindow(doc?.querySelector(`.${PREVIEW_FRAME_CLASS}`));

// The player's script. It answers only the app (its parent's parent), and only at the app's origin. The track code is run by
// a direct eval inside the message handler, so its `var`s land in that scope: the helpers carry a
// `preview` prefix to stay clear of names a track would use.
const frameScript = parentOrigin => `
    window.toneJsInstruments = {};
    window.toneJsParts = {};
    window.progressInterval = null;

    (() => {
    const previewParentOrigin = ${JSON.stringify(parentOrigin).replace(/</g, '\\u003c')};
    const previewApp = window.parent.parent;
    const previewPost = (message) => previewApp.postMessage(message, previewParentOrigin);

    const previewVolumes = () => {
      const volumes = {};
      Object.entries(window.toneJsInstruments || {}).forEach(([name, instrument]) => {
        if (instrument && instrument.volume && typeof instrument.volume.value === 'number') {
          volumes[name] = instrument.volume.value;
        }
      });
      return volumes;
    };

    // Resolves once the AudioContext runs. When it stays suspended the app is told, and the next
    // click or key press in this document starts it.
    let previewStarting = null;
    const previewStartAudio = () => {
      if (!previewStarting) {
        previewStarting = new Promise((resolve, reject) => {
          Tone.start().then(resolve, reject);
          setTimeout(() => {
            if (Tone.context.state === 'running') return;
            previewPost({ type: 'blocked' });
            const onGesture = () => {
              window.removeEventListener('click', onGesture, true);
              window.removeEventListener('keydown', onGesture, true);
              Tone.start().then(resolve, reject);
            };
            window.addEventListener('click', onGesture, true);
            window.addEventListener('keydown', onGesture, true);
          }, ${START_GRACE_MS});
        });
        const done = () => { previewStarting = null; };
        previewStarting.then(done, done);
      }
      return previewStarting;
    };

    const previewInstruments = (instrumentType) => {
      if (typeof instrumentType !== 'string' || !window.toneJsInstruments) return [];
      return Object.entries(window.toneJsInstruments).filter(([varName, inst]) => {
        if (!inst) return false;
        let constructorName = inst.constructor.name;
        if (inst.name && typeof inst.name === 'string') constructorName = inst.name;
        return constructorName === instrumentType ||
          varName.toLowerCase().includes(instrumentType.toLowerCase()) ||
          instrumentType.toLowerCase().includes(varName.toLowerCase());
      }).map(([, inst]) => inst);
    };

    window.addEventListener('message', async (event) => {
      if (event.source !== previewApp || event.origin !== previewParentOrigin) return;
      if (!event.data || typeof event.data !== 'object') return;
      const { type, instrumentType, code } = event.data;

      if (type === 'init') {
        try {
          eval(code);
          if (typeof window.initToneJsEngine === 'function') {
            await window.initToneJsEngine();
          }
          previewPost({ type: 'ready' });
        } catch (err) {
          previewPost({ type: 'error', error: String(err && err.message) });
        }
      }

      if (type === 'play') {
        try {
          await previewStartAudio();
          Tone.Transport.position = 0;
          Tone.Transport.start('+0.1');

          clearInterval(window.progressInterval);
          window.progressInterval = setInterval(() => {
            const started = Tone.Transport.state === 'started';
            previewPost({
              type: 'progress',
              started,
              currentTime: Tone.Transport.seconds,
              duration: 90,
              volumes: started ? previewVolumes() : {}
            });
          }, 100);

          previewPost({ type: 'playing' });
        } catch (err) {
          previewPost({ type: 'error', error: String(err && err.message) });
        }
      }

      if (type === 'stop') {
        Tone.Transport.stop();
        Tone.Transport.cancel();
        Tone.Transport.position = 0;

        // Reported once the transport has stopped, before the track's own objects are touched below
        if (window.progressInterval) {
          clearInterval(window.progressInterval);
          window.progressInterval = null;
        }
        previewPost({ type: 'stopped' });

        if (window.toneJsInstruments) {
          Object.values(window.toneJsInstruments).forEach(instrument => {
            if (!instrument) return;
            if (typeof instrument.triggerRelease === 'function') instrument.triggerRelease();
            if (typeof instrument.releaseAll === 'function') instrument.releaseAll();
            if (instrument.volume) instrument.volume.value = -Infinity;
          });
        }

        if (window.toneJsParts) {
          Object.values(window.toneJsParts).forEach(part => {
            if (part && typeof part.stop === 'function') part.stop();
          });
        }
      }

      if (type === 'rewind') Tone.Transport.position = 0;

      if (type === 'mute') Tone.Destination.mute = true;
      if (type === 'unmute') Tone.Destination.mute = false;

      if (type === 'mute-instrument') {
        previewInstruments(instrumentType).forEach(inst => {
          if (inst.volume) {
            inst._savedVolume = inst.volume.value;
            inst.volume.value = -Infinity;
          }
        });
      }

      if (type === 'unmute-instrument') {
        previewInstruments(instrumentType).forEach(inst => {
          if (inst.volume) {
            inst.volume.value = inst._savedVolume !== undefined ? inst._savedVolume : 0;
          }
        });
      }
    });
    })();
`;

// The frame's document (its srcdoc): the wrapper around the player. parentOrigin is the app's own origin
// (window.location.origin); toneSource is the text of the installed Tone.js build (the one the
// server-side renderer runs), put in as a data: script so the player loads nothing from a URL.
export const buildPreviewDocument = (parentOrigin, toneSource) =>
  wrapPlayerDocument(`<!DOCTYPE html>
<html>
<head>
  ${playerHead(parentOrigin)}
  ${dataScript(toneSource)}
  <style>
    html, body { margin: 0; padding: 0; height: 100%; background: transparent; cursor: pointer; }
  </style>
</head>
<body>
  <script>${frameScript(parentOrigin)}${'<'}/script>
</body>
</html>
`);
