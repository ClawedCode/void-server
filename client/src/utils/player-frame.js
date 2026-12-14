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
// - Both documents carry the same Content-Security-Policy: no host for any request, image, media, font,
//   frame, object, form or <base> (connect-src allows data: and blob: only), workers only from blob:, and Trusted
//   Types with one 'default' policy that lets eval and Function take strings (track code runs that way),
//   takes script URLs only from data: and blob: (the engines' AudioWorklet modules) and refuses every
//   HTML sink.
// - The player's first script removes what CSP does not cover (WebRTC, speech synthesis, XSLT) and keeps
//   frame elements and elements that reach a host past CSP (<link rel=prerender>) or navigate out of its
//   documents (no creating one, inserting one, importing one, defining one as a custom element, or parsing
//   one from an XHR response), so no fresh realm with those constructors appears.
//   It also tells the app what the policy refused, so the player can say why a track is quieter.
// - Engine builds (Tone.js, Strudel) go in as data: scripts: the frame loads nothing from any URL.

export const PLAYER_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' data: blob:",
  "style-src 'unsafe-inline'",
  // data: for a sample a track carries inline; blob: because Tone.js (standardized-audio-context) fetches
  // the AudioWorklet modules it makes as blobs (BitCrusher and the other worklet effects). A blob: URL here
  // is the player's own (blob:null), never a host; reading one as a document is refused below.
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

// How many different things the player reports as blocked (a track that loads 1000 samples is one note)
export const MAX_BLOCKED_NOTES = 8;
// The longest blocked URL the player sends (the app reads the host from it)
export const MAX_BLOCKED_URI = 2048;

// The player's first script
const isolationScript = parentOrigin => `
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

  // Elements the player never needs and track code must not have: frames (a new realm, with its own
  // WebRTC), and elements that reach a host past CSP or navigate: <link> (rel=prerender is fetched despite
  // the policy), <script> (speculation rules), <meta> (refresh), <base>, <a> and <area> (ping), <form>.
  // None can be made or put into a document. Natives are captured now and called through bound call, and
  // an element is matched by its HTML local name, not by instanceof: track code can redefine
  // Function.prototype.call or Symbol.hasInstance later.
  const uncurry = (fn) => Function.prototype.call.bind(fn);
  const apply = Reflect.apply;
  const getter = (proto, name) => uncurry(Object.getOwnPropertyDescriptor(proto, name).get);
  const nodeTypeOf = getter(Node.prototype, 'nodeType');
  const firstChildOf = getter(Node.prototype, 'firstChild');
  const nextSiblingOf = getter(Node.prototype, 'nextSibling');
  const localNameOf = getter(Element.prototype, 'localName');
  const namespaceOf = getter(Element.prototype, 'namespaceURI');
  // The HTML namespace, from this document's own root
  const XHTML = namespaceOf(document.documentElement);
  const REFUSED = Object.freeze({ __proto__: null, iframe: true, frame: true, object: true, embed: true, fencedframe: true,
    portal: true, link: true, script: true, meta: true, base: true, a: true, area: true, form: true });
  const refuse = (name) => { throw new DOMException('<' + name + '> is not available in the player', 'NotSupportedError'); };
  // The DOM's own brand check: the nodeType getter throws for anything that is not a node
  const nodeType = (value) => {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return 0;
    try { return nodeTypeOf(value); } catch { return 0; }
  };
  // The local name of a refused element, or null
  const refused = (node) => {
    if (nodeType(node) !== 1 || namespaceOf(node) !== XHTML) return null;
    const name = localNameOf(node);
    return REFUSED[name] === true ? name : null;
  };
  // The refused element in a node's tree, or null
  const refusedIn = (node) => {
    if (!nodeType(node)) return null;
    const name = refused(node);
    if (name) return name;
    for (let child = firstChildOf(node); child !== null; child = nextSiblingOf(child)) {
      const inner = refusedIn(child);
      if (inner) return inner;
    }
    return null;
  };
  const guard = (proto, name) => {
    const original = proto[name];
    if (typeof original !== 'function') return;
    lock(proto, name, function (...args) {
      for (let i = 0; i < args.length; i++) {
        const name = refusedIn(args[i]);
        if (name) refuse(name);
      }
      return apply(original, this, args);
    });
  };
  for (const name of ['createElement', 'createElementNS']) {
    const create = Document.prototype[name];
    lock(Document.prototype, name, function (...args) {
      const element = apply(create, this, args);
      const name = refused(element);
      if (name) refuse(name);
      return element;
    });
  }
  // Every way a node goes into a tree, or comes over from another document
  for (const name of ['appendChild', 'insertBefore', 'replaceChild']) guard(Node.prototype, name);
  for (const proto of [Element.prototype, Document.prototype, DocumentFragment.prototype]) {
    for (const name of ['append', 'prepend', 'replaceChildren', 'moveBefore']) guard(proto, name);
  }
  for (const proto of [Element.prototype, CharacterData.prototype, DocumentType.prototype]) {
    for (const name of ['after', 'before', 'replaceWith']) guard(proto, name);
  }
  guard(Element.prototype, 'insertAdjacentElement');
  for (const name of ['insertNode', 'surroundContents']) guard(Range.prototype, name);
  for (const name of ['importNode', 'adoptNode']) guard(Document.prototype, name);
  // A customized built-in (class extends HTMLIFrameElement) is constructed with new, not createElement
  // (options.extends is read once and handed on as plain text, so a getter cannot answer twice)
  const define = CustomElementRegistry.prototype.define;
  lock(CustomElementRegistry.prototype, 'define', function (name, constructor, options) {
    const base = options === undefined || options === null ? undefined : options.extends;
    if (base === undefined) return apply(define, this, [name, constructor]);
    const text = '' + base;
    if (REFUSED[text] === true) refuse(text);
    return apply(define, this, [name, constructor, { extends: text }]);
  });
  // execCommand makes elements of its own (createLink makes an <a>)
  lock(Document.prototype, 'execCommand', () => { throw new DOMException('execCommand is not available in the player', 'NotSupportedError'); });
  // XMLHttpRequest parses HTML and XML outside Trusted Types: no response comes back as a document
  const responseType = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'responseType');
  Object.defineProperty(XMLHttpRequest.prototype, 'responseType', {
    get () { return apply(responseType.get, this, []); },
    set (value) {
      const type = '' + value;
      if (type === 'document') throw new DOMException('Documents from responses are not available in the player', 'NotSupportedError');
      apply(responseType.set, this, [type]);
    },
    enumerable: true,
    configurable: false
  });
  Object.defineProperty(XMLHttpRequest.prototype, 'responseXML', { get: () => null, enumerable: true, configurable: false });

  const frames = [window.HTMLIFrameElement, window.HTMLFrameElement, window.HTMLObjectElement,
    window.HTMLEmbedElement, window.HTMLFencedFrameElement].filter(Boolean);
  for (const Frame of frames) {
    for (const name of ['contentWindow', 'contentDocument']) {
      if (name in Frame.prototype) Object.defineProperty(Frame.prototype, name, { get: () => null, configurable: false });
    }
    if ('getSVGDocument' in Frame.prototype) lock(Frame.prototype, 'getSVGDocument', () => null);
  }
  // The tab's session history is the app's: the player does not move through it
  for (const name of ['back', 'forward', 'go']) lock(History.prototype, name, () => {});

  // What the policy refused, told to the app once per host (or per keyword: eval, inline, a Trusted Types
  // sink) so it can say why a track is quieter than written: a sample from the web stays silent here. The
  // app reads the host from the URL itself (audio-preview-frame.js readPreviewMessage).
  const app = window.parent.parent;
  const appOrigin = ${inlineJson(parentOrigin)};
  const told = Object.create(null);
  let toldCount = 0;
  document.addEventListener('securitypolicyviolation', (event) => {
    const uri = '' + (event.blockedURI || '');
    const host = /^[a-z][a-z0-9+.-]*:[/][/](?:[^/?#@]*@)?([^/?#]+)/i.exec(uri);
    const key = host ? host[1] : uri;
    if (!key || told[key] || toldCount >= ${MAX_BLOCKED_NOTES}) return;
    told[key] = true;
    toldCount += 1;
    app.postMessage({ type: 'resource-blocked', uri: uri.slice(0, ${MAX_BLOCKED_URI}) }, appOrigin);
  }, true);
})();
`;

// The head every player document starts with: the policy, then the isolation script (which reports what
// the policy blocks to the app at parentOrigin)
export const playerHead = parentOrigin => `<meta charset="utf-8">
  <meta http-equiv="x-dns-prefetch-control" content="off">
  <meta http-equiv="Content-Security-Policy" content="${PLAYER_CSP}">
  <script>${isolationScript(parentOrigin)}${'<'}/script>`;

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
