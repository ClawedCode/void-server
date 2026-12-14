// Pure helpers of the Peer Chat page: labels for delivery and peers, and the memory a saved message becomes.

// What the owner reads when a message did not reach the peer's server, by the code the server recorded
const FAILURE_TEXT = {
  "not-accepted":
    "Not accepted: the peer's server is not taking chat messages from this server (chat off there, or this server is not verified or allowed by them)",
  "unknown-to-peer":
    "The peer's server does not know this server yet: it needs to add or discover it",
  unsupported:
    "The peer's server cannot take chat messages (an older release, or no peer chat plugin)",
  unreachable: "The peer's server could not be reached",
  "relay-unsupported":
    "This peer can be reached only through the relay hub, and the hub cannot carry chat messages yet",
  unconfirmed:
    "Not confirmed: the answer did not come sealed and signed by the peer's server, so it may not have arrived. Send it again if it matters",
  failed:
    "The peer's server could not take the message (it may run a release without plugin messages)",
  "not-allowed":
    "Peer chat may not message federation peers (Plugins › Connections)",
  "rate-limited":
    "The peer's server is taking no more messages from this server for now: try again later",
  "too-long": null,
  "federation-off": "Federation is off on this server (Settings › Features)",
  "no-key": "No public key is held for this peer",
  blocked: "This peer is blocked on the Federation page",
  "unknown-peer": "This server no longer knows the peer",
  timeout: "The peer's server did not answer in time",
};

/** The delivery line under one of the owner's messages: { text, tone, canRetry } */
export function deliveryOf(message, now = Date.now()) {
  if (message.dir !== "out") return null;
  if (message.status === "sent") {
    return {
      text:
        message.transport === "relay"
          ? "Delivered to their server through the relay"
          : "Delivered to their server",
      tone: "muted",
      canRetry: false,
    };
  }
  if (message.status === "sending") {
    const stuck = now - Date.parse(message.at) > 2 * 60 * 1000;
    return {
      text: stuck ? "Not confirmed: send it again" : "Sending…",
      tone: stuck ? "warning" : "muted",
      canRetry: stuck,
    };
  }
  return {
    text: FAILURE_TEXT[message.code] || message.error || "Not delivered",
    // Unconfirmed may have arrived: a warning, not an error
    tone: message.code === "unconfirmed" ? "warning" : "error",
    canRetry: true,
  };
}

/** A peer's name as the owner reads it: its advertised name and server ID, or the ID alone */
export const peerLabel = (peer, serverId) => {
  const name = peer?.displayName || peer?.peerName || null;
  const id = peer?.serverId || serverId;
  return name ? `${name} (${id})` : id;
};

export const TRUST_BADGE = {
  trusted: "badge-success",
  verified: "badge-success",
  seen: "badge-secondary",
  unknown: "badge-secondary",
};

// Injection signal codes from the server's sanitizer, in words
const SIGNAL_TEXT = {
  "ignore-instructions": "asks a model to ignore its instructions",
  "role-reassignment": "tries to give a model a new role",
  "fake-header": "imitates a system or assistant message",
  "reveal-secrets": "asks a model for secrets or its prompt",
  "tool-call-imitation": "imitates a tool call",
  "encoded-payload": "carries a long encoded payload",
  "markdown-exfil": "has an image link that could leak data",
  "invisible-chars": "had invisible characters (removed)",
};
export const signalText = (codes) =>
  (codes || [])
    .map((code) => SIGNAL_TEXT[code] || code.replace(/-/g, " "))
    .join(", ");

/**
 * The body of POST /api/memories for a received message the owner saves: the text as written, the peer and
 * when in the context, source "federation" so it stays someone else's words (wrapped as untrusted data when
 * it reaches a model, never exported as this server's own), tagged with the peer's server ID.
 */
export function memoryFromMessage(message, { serverId, peerName }) {
  const who = peerName ? `${peerName} (${serverId})` : serverId;
  const when = message.sentAt || message.at;
  return {
    content: {
      text: message.text,
      context: `Peer chat message from ${who}, sent ${when}${message.transport === "relay" ? " through the relay" : ""}. Sealed to this server's key and signed with the peer's federation key.`,
      impact: "",
      significance: "normal",
    },
    category: "social",
    tags: ["peer-chat", serverId],
    source: "federation",
    type: "observation",
    importance: 0.5,
  };
}

export const charCount = (text, max) => `${[...text].length} / ${max}`;
