// What keeps the audio player frames (Tone.js: audio-preview-frame.js, Strudel: strudel-preview-frame.js)
// off the network (#333). Track code may come from a peer, so the frame is built so that it cannot reach
// any host, the app's own included:
//
// - The app's <iframe sandbox="allow-scripts"> holds a wrapper document with no script, and the player is
//   a second sandboxed frame inside it. A frame can always navigate itself (location.href, a link, a meta
//   refresh; the Navigation API that could cancel that is off for opaque origins), but the navigation of a
//   nested frame is checked against its parent's frame-src: the wrapper's 'none' refuses every one.
//   Chromium still opens a TCP connection (and resolves the host name) for a navigation it then refuses;
//   no request is sent. docs/SECURITY.md "Audio Preview" says what remains.
// - Both documents carry the same Content-Security-Policy: no source for any fetch, image, media, font,
//   frame, object, form or <base>, workers only from blob:, and Trusted Types with one 'default' policy that lets eval and
//   Function take strings (track code runs that way), takes script URLs only from data: and blob: (the
//   engines' AudioWorklet modules) and refuses every HTML sink, so no markup can be parsed into a frame.
// - The player's first script removes what CSP does not cover (WebRTC, speech synthesis, XSLT) and refuses
//   to create frame elements, so no fresh realm with those constructors can appear.
// - Engine builds (Tone.js, Strudel) go in as data: scripts: the frame loads nothing from any URL.

export const PLAYER_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' data: blob:",
  "style-src 'unsafe-inline'",
  'connect-src data: blob:',
  "img-src 'none'",
  "media-src 'none'",
  "font-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  // Tone.js keeps time in a worker made from a blob: (unthrottled in a hidden frame). A worker inherits this
  // policy and has no WebRTC, so it reaches no more than the player does.
  'worker-src blob:',
  "object-src 'none'",
  "manifest-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "require-trusted-types-for 'script'",
  'trusted-types default',
].join('; ');

// Globals that reach a host outside CSP's reach, removed for good before any engine or track code runs
export const NETWORK_GLOBALS = [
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
  'speechSynthesis',
  'SpeechSynthesisUtterance',
  'SpeechRecognition',
  'webkitSpeechRecognition',
  'XSLTProcessor',
];

// Text in an inline <script>: JSON with "<" escaped cannot end the element
export const inlineJson = value => JSON.stringify(value).replace(/</g, '\\u003c');

// UTF-8 text -> base64 (btoa alone takes Latin-1 only)
const utf8ToBase64 = text => {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
};

// A script loaded from its own text, never from a URL
export const dataScript = source =>
  `<script src="data:text/javascript;charset=utf-8;base64,${utf8ToBase64(source)}">${'<'}/script>`;

// The player's first script
const isolationScript = () => `
(() => {
  const lock = (target, name, value) =>
    Object.defineProperty(target, name, { value, writable: false, enumerable: false, configurable: false });
  // eval and Function take strings (track code runs that way); script URLs only from data: and blob: (the
  // engines' AudioWorklet modules); no HTML at all
  if (window.trustedTypes) {
    window.trustedTypes.createPolicy('default', {
      createScript: (source) => source,
      createScriptURL: (url) => (/^(?:data|blob):/i.test(url) ? url : null)
    });
  }
  for (const name of ${inlineJson(NETWORK_GLOBALS)}) lock(window, name, undefined);

  // No frame element can be made, so no new realm (with its own WebRTC) can be reached
  const frames = [window.HTMLIFrameElement, window.HTMLFrameElement, window.HTMLObjectElement,
    window.HTMLEmbedElement, window.HTMLFencedFrameElement].filter(Boolean);
  for (const name of ['createElement', 'createElementNS']) {
    const create = Document.prototype[name];
    lock(Document.prototype, name, function (...args) {
      const element = create.apply(this, args);
      if (frames.some((Frame) => element instanceof Frame)) throw new DOMException('Frames are not available in the player', 'NotSupportedError');
      return element;
    });
  }
  for (const Frame of frames) {
    for (const name of ['contentWindow', 'contentDocument']) {
      if (name in Frame.prototype) Object.defineProperty(Frame.prototype, name, { get: () => null, configurable: false });
    }
    if ('getSVGDocument' in Frame.prototype) lock(Frame.prototype, 'getSVGDocument', () => null);
  }
  // The tab's session history is the app's: the player does not move through it
  for (const name of ['back', 'forward', 'go']) lock(History.prototype, name, () => {});
})();
`;

// The head every player document starts with: the policy, then the isolation script
export const playerHead = () => `<meta charset="utf-8">
  <meta http-equiv="x-dns-prefetch-control" content="off">
  <meta http-equiv="Content-Security-Policy" content="${PLAYER_CSP}">
  <script>${isolationScript()}${'<'}/script>`;

const escapeAttribute = value =>
  String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// The document the app's frame gets (its srcdoc): the wrapper, with the player document nested inside
export const wrapPlayerDocument = playerDocument => `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta http-equiv="x-dns-prefetch-control" content="off">
  <meta http-equiv="Content-Security-Policy" content="${PLAYER_CSP}">
  <style>
    html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; background: transparent; }
    iframe { display: block; border: 0; width: 100%; height: 100%; }
  </style>
</head>
<body><iframe sandbox="allow-scripts" allow="autoplay" srcdoc="${escapeAttribute(playerDocument)}"></iframe></body>
</html>
`;

// The player's window inside the app's frame (the wrapper's only child), or null before it exists
export const playerWindow = iframe => iframe?.contentWindow?.[0] ?? null;
