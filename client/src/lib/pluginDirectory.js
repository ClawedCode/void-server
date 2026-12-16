// The plugin directory (ADR 0023) as the Discover tab shows it: who signed a statement, how it reached this
// server, what a plugin asks for, and the install confirmation the server checks. No DOM, so it runs under Node.

// What each capability gives a plugin (docs/PLUGINS.md#capabilities), in one line for the install dialog
export const CAPABILITY_INFO = {
  ai: 'Run prompts through your AI provider',
  render: 'Render HTML to images in a sandboxed browser',
  broadcast: 'Send live events to your open pages',
  walkthrough: 'Ship walkthrough scenarios',
  secrets: 'Store and read its own encrypted secrets',
  schedule: 'Run recurring jobs',
  tools: 'Add tools to the MCP server for AI agents',
  memory: 'Read shared memories from your memory graph',
  notify: 'Add notifications',
  worker: 'Keep a long-running worker going',
  imagegen: 'Generate images with your generators',
  datasets: 'Read all your chats and memories in bulk',
  media: 'Render code to video and run media checks',
  ipfs: 'Pin files on your IPFS node',
  queue: 'Keep time-slotted work queues',
  audio: 'Read and add to your audio library',
  checkout: 'Work on the void-server checkout and run your CLI agents there',
  chatContext: 'Add its own text to your chat prompts',
  bus: 'Send requests and events to other plugins',
  federation: "Message your federation peers under this server's identity",
  web: 'Fetch public web pages',
  memoryScope: 'Write, link and search memories in its own scope of your memory graph',
};

// Capabilities that reach the owner's private data, the server itself or its peers: shown first and marked
export const SENSITIVE_CAPABILITIES = new Set([
  'datasets',
  'checkout',
  'secrets',
  'memory',
  'tools',
]);

export const TIER_LABELS = {
  own: 'You',
  trusted: 'Trusted peer',
  verified: 'Verified peer',
  other: 'Not verified',
};

// A wallet key shortened for a label: first and last four characters
export const shortKey = key =>
  typeof key === 'string' && key.length > 12 ? `${key.slice(0, 4)}…${key.slice(-4)}` : key || '';

// Who signed a statement, as a label
export const signerLabel = statement =>
  statement.own ? 'You' : `Wallet ${shortKey(statement.author)}`;

// How a statement reached this server: "via Tee (trusted), void-b2c3 (seen)"
export const viaLabel = statement => {
  if (statement.own) return 'Signed on this server';
  if (!statement.via?.length) return '';
  // bound: the signer is a wallet the peer's binding names, signed by both, so the peer speaks for itself
  const names = statement.via.map(
    v => `${v.name || v.serverId} (${v.trustLevel}${v.bound ? ', its own wallet' : ''})`
  );
  return `via ${names.join(', ')}`;
};

// A listing's capabilities for the install dialog, each with what it gives (unknown ones marked): the
// ones new to an update first, then the wide-reach ones
export const describeCapabilities = (capabilities = [], added = []) =>
  [...capabilities]
    .map(name => ({
      name,
      info: CAPABILITY_INFO[name] || 'Not known to this server: the plugin gets nothing for it',
      sensitive: SENSITIVE_CAPABILITIES.has(name),
      known: Object.hasOwn(CAPABILITY_INFO, name),
      added: added.includes(name),
    }))
    .sort(
      (a, b) =>
        Number(b.added) - Number(a.added) ||
        Number(b.sensitive) - Number(a.sensitive) ||
        a.name.localeCompare(b.name)
    );

// The confirmation the server checks: exactly what the dialog showed
export const confirmationFor = (pluginName, listing) => ({
  name: pluginName,
  sha256: listing.sha256,
  capabilities: [...listing.capabilities],
});

// One line per trust tier, best first: "Trusted peers ★4.5 (2)"
const TIER_PLURAL = {
  own: 'You',
  trusted: 'Trusted peers',
  verified: 'Verified peers',
  other: 'Others',
};
export const summaryLines = (summary = []) =>
  summary.map(s => `${TIER_PLURAL[s.tier] || s.tier} ★${s.mean.toFixed(1)} (${s.count})`);

// Stars for a rating, filled and empty
export const stars = rating => '★'.repeat(rating) + '☆'.repeat(Math.max(0, 5 - rating));

// The owner's current review of a plugin, if any
export const ownReview = plugin => plugin.reviews.find(r => r.own) || null;

// A plugin's short name for headings
export const pluginTitle = plugin => plugin.name.replace(/^void-plugin-/, '');

// Filter by a search text over name, repository, descriptions and listing categories
export const matchesSearch = (plugin, text) => {
  const q = text.trim().toLowerCase();
  if (!q) return true;
  const fields = [
    plugin.name,
    plugin.repository,
    plugin.catalog?.description,
    ...plugin.listings.flatMap(l => [l.description, l.category]),
  ];
  return fields.some(f => typeof f === 'string' && f.toLowerCase().includes(q));
};

// One line for one of the owner's statements in "Your statements": what it says and about which plugin
const KIND_LABELS = { listing: 'Listing', review: 'Review', retract: 'Retraction' };
export const ownStatementLine = s => {
  const name = (s.name || '').replace(/^void-plugin-/, '');
  if (s.kind === 'review')
    return `${KIND_LABELS.review} of ${name} ${s.version} ${stars(s.rating)}`;
  if (s.kind === 'listing') return `${KIND_LABELS.listing} of ${name} ${s.version}`;
  return `${KIND_LABELS.retract} of a statement about ${name}`;
};

// What to tell the owner about pinning their statements (`pins` and `own` from GET /api/plugins/directory): why
// none are pinned, or how many wait for the node; null when every one is pinned (or there are none)
export const statementPinNotice = (pins, own = []) => {
  if (!pins?.available || own.length === 0) return null;
  if (!pins.ipfs)
    return {
      kind: 'off',
      text: 'The IPFS feature is off, so your statements are not pinned. Turn it on in Settings › Features.',
    };
  const waiting = own.filter(s => !s.pinned).length;
  if (!waiting) return null;
  return {
    kind: 'waiting',
    text: `${waiting} of your statements ${waiting === 1 ? 'is' : 'are'} not pinned on your IPFS node yet. They are tried again every 15 minutes.`,
  };
};
