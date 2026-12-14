// The one list of core navigation items. The sidebar (components/Navigation.jsx) and the command
// palette (components/CommandPalette.jsx) both render from it, merged with plugin nav entries and
// actions by lib/nav.js. Plain data, so it is unit-tested under Node.
//
// Item fields:
//   id        stable id: recents, badges and test hooks key on it (kebab-case, unique, children too)
//   label     shown in the sidebar and the palette
//   path      the page. An item without a path is a sidebar section whose children are its links;
//             an item with a path is a link, and its children are sub-pages found through the palette.
//   icon      lucide icon name in kebab-case (as plugins use)
//   group     'top' (above the divider), 'main' (sorted by label, with plugin entries) or 'footer'
//   keywords  other words the palette matches (aliases, what the page is for)
//   feature   optional feature id (server/services/feature-registry.js): hidden while it is off
//   badge     optional static badge; live counts come from setNavBadge(id, value) in lib/navBadges.js
//   testId    optional data-testid override (otherwise derived from the label or path)
//   shortcut  optional letter: `g` then this letter opens the page (lib/nav.js navShortcuts; unique)
//   children  optional [{ id, label, path, icon?, keywords?, feature?, shortcut? }]

export const NAV_ITEMS = [
  {
    id: 'dashboard',
    shortcut: 'h',
    label: 'Dashboard',
    path: '/',
    icon: 'home',
    group: 'top',
    keywords: ['home', 'overview', 'health', 'status'],
  },
  {
    id: 'chat',
    shortcut: 'c',
    label: 'Chat',
    path: '/chat',
    icon: 'message-square',
    group: 'main',
    keywords: ['conversation', 'talk', 'ask', 'messages'],
  },
  {
    id: 'logs',
    shortcut: 'l',
    label: 'Logs',
    path: '/logs',
    icon: 'file-text',
    group: 'main',
    keywords: ['server logs', 'pm2', 'output', 'errors'],
    children: [
      {
        id: 'logs-audit',
        label: 'Audit',
        path: '/logs?tab=audit',
        keywords: ['audit log', 'who changed'],
      },
      {
        id: 'logs-browser',
        label: 'Browser errors',
        path: '/logs?tab=browser',
        keywords: ['client errors'],
      },
      {
        id: 'logs-incidents',
        label: 'Incidents',
        path: '/logs?tab=incidents',
        keywords: ['failures', 'recurring'],
      },
    ],
  },
  {
    id: 'memories',
    shortcut: 'm',
    label: 'Memories',
    path: '/memories',
    icon: 'brain',
    group: 'main',
    keywords: ['memory', 'knowledge', 'graph', 'neo4j', 'recall'],
    children: [
      {
        id: 'memories-inbox',
        label: 'Memory inbox',
        path: '/memories/inbox',
        keywords: ['review', 'approve', 'imports', 'pending', 'contradictions', 'entities'],
      },
      {
        id: 'memories-timeline',
        label: 'Memory timeline',
        path: '/memories/timeline',
        keywords: ['when did I learn', 'history', 'entities', 'people', 'superseded'],
      },
      {
        id: 'memories-maintenance',
        label: 'Maintenance',
        path: '/memories/maintenance',
        keywords: ['backup', 'restore', 'snapshot'],
      },
      {
        id: 'memories-hygiene',
        label: 'Hygiene',
        path: '/memories/hygiene',
        keywords: ['duplicates', 'merge', 'cleanup', 'contradictions', 'scan'],
      },
      {
        id: 'memories-visualization',
        label: 'Visualization',
        path: '/memories/visualization',
        keywords: ['graph view', '3d'],
      },
      {
        id: 'memories-settings',
        label: 'Memory settings',
        path: '/memories/settings',
        keywords: ['embeddings'],
      },
    ],
  },
  {
    id: 'audio',
    shortcut: 'a',
    label: 'Audio',
    path: '/audio',
    icon: 'music',
    group: 'main',
    keywords: ['music', 'sound', 'tracks'],
    feature: 'audio',
    children: [
      { id: 'audio-moods', label: 'Moods', path: '/audio/moods', keywords: ['mood', 'training'] },
      {
        id: 'audio-library',
        label: 'Library',
        path: '/audio/library',
        keywords: ['tracks', 'songs'],
      },
      {
        id: 'audio-samples',
        label: 'Samples',
        path: '/audio/samples',
        keywords: ['strudel', 'sample', 'upload', 'wav'],
      },
      {
        id: 'audio-sharing',
        label: 'Sharing',
        path: '/audio/sharing',
        keywords: ['peers', 'sync'],
      },
    ],
  },
  {
    id: 'images',
    shortcut: 'i',
    label: 'Images',
    path: '/images',
    icon: 'image',
    group: 'main',
    keywords: [
      'image generation',
      'generate',
      'pictures',
      'gallery',
      'stable diffusion',
      'comfyui',
      'openai',
    ],
    feature: 'imagegen',
  },
  {
    id: 'browsers',
    shortcut: 'b',
    label: 'Browsers',
    path: '/browsers',
    icon: 'globe',
    group: 'main',
    keywords: ['browser profiles', 'chrome', 'sessions', 'login'],
    feature: 'browsers',
  },
  {
    id: 'federation',
    shortcut: 'f',
    label: 'Federation',
    path: '/federation',
    icon: 'network',
    group: 'main',
    keywords: ['peers', 'network', 'relay', 'dht', 'share'],
    feature: 'federation',
  },
  {
    id: 'wallet',
    shortcut: 'w',
    label: 'Wallet',
    path: '/wallet',
    icon: 'wallet',
    group: 'main',
    keywords: ['solana', 'crypto', 'tokens', 'send', 'sign'],
    feature: 'wallet',
  },
  {
    id: 'ipfs',
    label: 'IPFS',
    path: '/ipfs',
    icon: 'hard-drive',
    group: 'main',
    keywords: ['pin', 'files', 'storage', 'pinata'],
    feature: 'ipfs',
  },
  {
    id: 'renders',
    shortcut: 'r',
    label: 'Renders',
    path: '/renders',
    icon: 'film',
    group: 'main',
    keywords: [
      'render',
      'video',
      'mp4',
      'gif',
      'shader',
      'glsl',
      'canvas',
      'three.js',
      'animation',
    ],
    feature: 'renders',
  },
  {
    id: 'walkthroughs',
    label: 'Walkthroughs',
    path: '/walkthroughs',
    icon: 'clapperboard',
    group: 'main',
    keywords: ['tour', 'demo', 'record', 'scenario'],
    feature: 'walkthroughs',
  },
  {
    id: 'plugins',
    shortcut: 'p',
    label: 'Plugins',
    path: '/plugins',
    icon: 'box',
    group: 'main',
    keywords: ['extensions', 'install', 'add-ons'],
  },
  {
    id: 'prompts',
    label: 'Prompts',
    icon: 'file-code',
    group: 'main',
    keywords: ['prompt'],
    children: [
      {
        id: 'prompts-templates',
        shortcut: 't',
        label: 'Templates',
        path: '/prompts/templates',
        icon: 'file-code',
        keywords: ['prompt templates'],
      },
      {
        id: 'prompts-variables',
        shortcut: 'v',
        label: 'Variables',
        path: '/prompts/variables',
        icon: 'braces',
        keywords: ['prompt variables', 'system prompt'],
      },
    ],
  },
  {
    id: 'settings',
    shortcut: 's',
    label: 'Settings',
    path: '/settings',
    icon: 'settings',
    group: 'footer',
    keywords: ['preferences', 'theme', 'owner', 'password', 'secrets', 'mcp'],
    testId: 'nav-settings-button',
    children: [
      {
        id: 'settings-ai',
        label: 'AI',
        path: '/settings/ai',
        keywords: ['providers', 'models', 'presets', 'ollama'],
      },
      {
        id: 'settings-jobs',
        label: 'Jobs',
        path: '/settings/jobs',
        keywords: ['scheduler', 'schedule', 'cron'],
      },
      {
        id: 'settings-features',
        label: 'Features',
        path: '/settings/features',
        keywords: ['optional', 'turn off', 'disable', 'enable'],
      },
      {
        id: 'settings-policy',
        label: 'Policy',
        path: '/settings/policy',
        keywords: ['output policy', 'rules', 'safety', 'filter', 'violations', 'block'],
      },
      {
        id: 'settings-imagegen',
        label: 'Image generation',
        path: '/settings/imagegen',
        keywords: [
          'images',
          'stable diffusion',
          'comfyui',
          'openai images',
          'generators',
          'defaults',
        ],
      },
      {
        id: 'settings-api',
        label: 'API explorer',
        path: '/settings/api',
        keywords: ['api', 'routes', 'endpoints', 'openapi', 'curl', 'rest'],
      },
    ],
  },
];

// Old paths and where they live now. The router answers each `from` with a redirect to `to` (the
// query string is kept). Add a row here whenever a page moves.
export const REDIRECTS = [{ from: '/settings/providers', to: '/settings/ai' }];
