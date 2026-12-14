// The live player frame for Strudel tracks. Same sandbox and message protocol as the Tone.js frame
// (audio-preview-frame.js: an <iframe sandbox="allow-scripts"> with an opaque origin, messages only), plus
// what the offline render page has: a Content-Security-Policy that allows no network (connect-src data:
// and blob: only), a seeded Math.random, and a fetch that answers only from the inline sample map. The
// Strudel build itself is the owner's verified install (GET /api/audio/engines/strudel/build), put into
// the document as a data: script: the frame never loads anything from a URL. Strudel is AGPL-3.0 and is
// never part of the client bundle (ADR 0015).
//
// App -> frame: { type: 'init', code } | 'play' | 'stop' | 'mute' | 'unmute' | 'rewind'
// Frame -> app: 'ready' | 'playing' | 'stopped' | 'blocked' | { type: 'error', error }
//               | { type: 'progress', started, currentTime, duration }

// No network source; no forms or <base>; frames, objects and workers fall under default-src 'none'.
// navigate-to never shipped in any browser, so the frame navigating itself is not covered: see SECURITY.md.
export const STRUDEL_PREVIEW_CSP =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; connect-src data: blob:; worker-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; form-action 'none'; base-uri 'none'";

// WebRTC is not covered by connect-src: its constructors are removed before the build or the track runs,
// and cannot be put back
export const WEBRTC_GLOBALS = [
  'RTCPeerConnection',
  'webkitRTCPeerConnection',
  'RTCDataChannel',
  'RTCSessionDescription',
  'RTCIceCandidate',
  'RTCRtpSender',
  'RTCRtpReceiver',
  'RTCRtpTransceiver',
  'RTCDtlsTransport',
  'RTCIceTransport',
  'RTCSctpTransport',
  'RTCCertificate',
];

// The offline render page's seed (server/lib/audio-render/strudel/harness.js), so the player sounds like
// the render
const PREVIEW_SEED = 1;
// How long the frame waits for its AudioContext to run before it reports 'blocked'
const START_GRACE_MS = 500;

// Text in an inline <script>: JSON with "<" escaped cannot end the element
const inlineJson = value => JSON.stringify(value).replace(/</g, '\\u003c');

// UTF-8 text -> base64 (btoa alone takes Latin-1 only)
const utf8ToBase64 = text => {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
};

// Runs first: no WebRTC, seeded Math.random (the render page's generator) and a fetch that knows only the samples
const sandboxScript = (seed, samples) => `
(() => {
  for (const name of ${inlineJson(WEBRTC_GLOBALS)}) {
    Object.defineProperty(window, name, { value: undefined, writable: false, enumerable: false, configurable: false });
  }
  let state = ${Number(seed) >>> 0};
  Math.random = function random () {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const samples = ${inlineJson(samples)};
  const realFetch = window.fetch.bind(window);
  const bytesOf = (base64) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  window.fetch = (input, init) => {
    const url = String(typeof input === 'string' ? input : (input && input.url) || '').replace(/^\\.\\//, '');
    if (Object.prototype.hasOwnProperty.call(samples, url)) return Promise.resolve(new Response(bytesOf(samples[url])));
    if (/^(?:data|blob):/i.test(url)) return realFetch(input, init);
    return Promise.reject(new TypeError('The network is off here: ' + url.slice(0, 120)));
  };
})();
`;

// The frame's player. It answers only its parent, and only at the app's origin.
const frameScript = (parentOrigin, durationSec) => `
(() => {
  const previewParentOrigin = ${inlineJson(parentOrigin)};
  const durationSec = ${Number(durationSec) || 30};
  const post = (message) => window.parent.postMessage(message, previewParentOrigin);
  const S = window.strudel;
  const message = (err) => String((err && err.message) || err || 'Playback failed');
  let code = null;
  let repl = null;
  let evalError = null;
  let startedAt = null;
  let timer = null;

  const prepared = (async () => {
    if (!S || typeof S.webaudioRepl !== 'function') throw new Error('Strudel could not be loaded');
    await S.evalScope(S);
    await S.registerSynthSounds();
    S.miniAllStrings();
    // webaudioRepl makes the context it is given the current one, closing the current one first: given
    // the current context itself (its default), it closes it. So it gets a new one, before initAudio.
    repl = S.webaudioRepl({
      audioContext: new AudioContext(),
      transpiler: S.transpiler,
      onEvalError: (err) => { evalError = err; },
    });
    await S.initAudio({});
    // .play() marks a pattern to be heard, as a $: block does (as in the render)
    S.Pattern.prototype.play = function () { return this.p('$'); };
  })();

  // Resolves once the AudioContext runs; when it stays suspended the app is told, and the next click or
  // key press in this document starts it
  const startAudio = () => new Promise((resolve, reject) => {
    const context = S.getAudioContext();
    context.resume().then(() => { if (context.state === 'running') resolve(); }, reject);
    setTimeout(() => {
      if (context.state === 'running') return resolve();
      post({ type: 'blocked' });
      const onGesture = () => {
        window.removeEventListener('click', onGesture, true);
        window.removeEventListener('keydown', onGesture, true);
        context.resume().then(resolve, reject);
      };
      window.addEventListener('click', onGesture, true);
      window.addEventListener('keydown', onGesture, true);
    }, ${START_GRACE_MS});
  });

  const evaluate = async (autoplay) => {
    evalError = null;
    const pattern = await repl.evaluate(code, autoplay);
    if (!pattern || evalError) throw evalError || new Error('The code could not be evaluated');
    if (pattern === S.silence) throw new Error('The code does not produce a pattern: end it with one, mark patterns with $:, or call .play()');
  };

  const stop = () => {
    clearInterval(timer);
    timer = null;
    startedAt = null;
    if (repl) repl.scheduler.stop();
    post({ type: 'stopped' });
  };

  const play = async () => {
    await startAudio();
    await evaluate(true);
    const context = S.getAudioContext();
    startedAt = context.currentTime;
    clearInterval(timer);
    // The player plays what a render would hold: the first durationSec seconds
    timer = setInterval(() => {
      const currentTime = context.currentTime - startedAt;
      if (currentTime >= durationSec) return stop();
      post({ type: 'progress', started: true, currentTime, duration: durationSec });
    }, 100);
    post({ type: 'playing' });
  };

  const setMuted = (muted) => {
    const output = S.getSuperdoughAudioController().output;
    if (output && output.destinationGain) output.destinationGain.gain.value = muted ? 0 : 1;
  };

  window.addEventListener('message', async (event) => {
    if (event.source !== window.parent || event.origin !== previewParentOrigin) return;
    if (!event.data || typeof event.data !== 'object') return;
    const { type } = event.data;
    try {
      if (type === 'init') {
        if (typeof event.data.code !== 'string') return;
        code = event.data.code;
        await prepared;
        await evaluate(false);
        post({ type: 'ready' });
      }
      if (type === 'play' && code !== null) await play();
      if (type === 'stop') stop();
      if (type === 'rewind' && startedAt !== null) { stop(); await play(); }
      if (type === 'mute') setMuted(true);
      if (type === 'unmute') setMuted(false);
    } catch (err) {
      post({ type: 'error', error: message(err) });
    }
  });
})();
`;

/**
 * The frame's document (its srcdoc). parentOrigin is the app's origin (window.location.origin); build is
 * the text of the installed Strudel build; samples is { 'samples/<file>': base64 } from the preview
 * route; durationSec is how long a render would be.
 */
export const buildStrudelPreviewDocument = (
  parentOrigin,
  { build, samples = {}, durationSec = 30, seed = PREVIEW_SEED }
) => `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="${STRUDEL_PREVIEW_CSP}">
  <script>${sandboxScript(seed, samples)}${'<'}/script>
  <script src="data:text/javascript;charset=utf-8;base64,${utf8ToBase64(build)}">${'<'}/script>
  <style>
    html, body { margin: 0; padding: 0; height: 100%; background: transparent; cursor: pointer; }
  </style>
</head>
<body>
  <script>${frameScript(parentOrigin, durationSec)}${'<'}/script>
</body>
</html>
`;
