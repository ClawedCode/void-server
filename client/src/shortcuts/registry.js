// Keyboard shortcut registry. Plain JS (no React, no DOM at import time), unit-tested under Node.
// Components register through useShortcut (./useShortcut.js); ShortcutsLayer binds the one keydown
// listener and renders the `?` help overlay from the registry's snapshot.
//
// Key specs: space-separated steps, each `[mod+][alt+][shift+]key`.
//   '?'        one key            'g m'    g, then m within sequenceTimeoutMs
//   'mod+k'    Cmd on macOS, Ctrl elsewhere            'Escape'  named keys as KeyboardEvent.key
// Letters and named keys must match Shift exactly (so `g` is not Shift+G); punctuation such as `?`
// or `/` ignores Shift, which some layouts need to type it.
//
// Shortcuts never fire while the focus is in an input, textarea, select or contenteditable element
// (unless registered with allowInInputs), nor inside an open dialog (it owns its keys, e.g. Escape).
// When several registrations share the same keys the latest wins, so a page can take `/` over.
// An entry without a handler is listed in the help overlay but never run (the command palette's
// Cmd/Ctrl+K, which Layout handles itself).

const MODIFIER_KEYS = new Set(['shift', 'control', 'alt', 'meta', 'capslock', 'altgraph', 'os']);
const KEY_LABELS = { escape: 'Esc', enter: 'Enter', arrowup: '↑', arrowdown: '↓', ' ': 'Space' };

const normalizeKey = key => key.toLowerCase();
const shiftMatters = key => /^[a-z0-9]$/.test(key) || key.length > 1;

export const parseShortcut = spec => {
  const steps = String(spec ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!steps.length) throw new Error('Empty shortcut');
  return steps.map(step => {
    const parts = step.split('+');
    const key = normalizeKey(parts.pop());
    const flags = new Set(parts.map(p => p.toLowerCase()));
    return { key, mod: flags.has('mod'), alt: flags.has('alt'), shift: flags.has('shift') };
  });
};

const labelKey = key => KEY_LABELS[key] || (key.length === 1 ? key.toUpperCase() : key);

// Labels per step for <kbd> elements: 'mod+k' -> ['⌘ K'] on macOS, ['Ctrl K'] elsewhere.
export const formatShortcut = (spec, { mac = false } = {}) =>
  parseShortcut(spec).map(step =>
    [
      step.mod && (mac ? '⌘' : 'Ctrl'),
      step.alt && (mac ? '⌥' : 'Alt'),
      step.shift && 'Shift',
      labelKey(step.key),
    ]
      .filter(Boolean)
      .join(' ')
  );

const stepOf = event => ({
  key: normalizeKey(event.key),
  mod: Boolean(event.metaKey || event.ctrlKey),
  alt: Boolean(event.altKey),
  shift: Boolean(event.shiftKey),
});

const sameStep = (want, got) =>
  want.key === got.key &&
  want.mod === got.mod &&
  want.alt === got.alt &&
  (!shiftMatters(want.key) || want.shift === got.shift);

const startsWith = (steps, seq) =>
  seq.length <= steps.length && seq.every((step, i) => sameStep(steps[i], step));

const TYPING_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

// Focus is somewhere keys are text: shortcuts stay out of the way.
export const isTypingTarget = target =>
  Boolean(target && (target.isContentEditable || TYPING_TAGS.has(target.tagName)));

const inDialog = target =>
  Boolean(target?.closest?.('[role="dialog"], [role="alertdialog"], [aria-modal="true"]'));

// Help overlay groups, scopes in first-registered order; for shared keys only the latest is shown.
export const groupByScope = entries => {
  const latest = new Map(entries.map(entry => [entry.keys, entry]));
  const groups = new Map();
  for (const entry of entries) {
    if (latest.get(entry.keys) !== entry) continue;
    if (!groups.has(entry.scope)) groups.set(entry.scope, []);
    groups.get(entry.scope).push(entry);
  }
  return [...groups].map(([scope, shortcuts]) => ({ scope, shortcuts }));
};

export const createShortcutRegistry = ({ sequenceTimeoutMs = 1500, now = Date.now } = {}) => {
  let entries = [];
  let pending = [];
  let lastAt = 0;
  const listeners = new Set();
  const changed = () => listeners.forEach(fn => fn());

  const register = ({
    keys,
    description,
    scope = 'Global',
    handler = null,
    allowInInputs = false,
  }) => {
    const entry = { keys, description, scope, handler, allowInInputs, steps: parseShortcut(keys) };
    entries = [...entries, entry];
    changed();
    return () => {
      if (!entries.includes(entry)) return;
      entries = entries.filter(e => e !== entry);
      changed();
    };
  };

  // Latest registration first among the runnable entries for this target
  const candidates = typing =>
    entries.filter(e => e.handler && (!typing || e.allowInInputs)).reverse();

  const match = (seq, active) => ({
    exact: active.find(e => e.steps.length === seq.length && startsWith(e.steps, seq)),
    prefix: active.some(e => e.steps.length > seq.length && startsWith(e.steps, seq)),
  });

  // Returns true when the event was taken as (part of) a shortcut.
  const handleKeyDown = event => {
    if (event.defaultPrevented || event.isComposing || event.repeat) return false;
    if (!event.key || MODIFIER_KEYS.has(event.key.toLowerCase())) return false;
    if (inDialog(event.target)) {
      pending = [];
      return false;
    }
    const step = stepOf(event);
    const active = candidates(isTypingTarget(event.target));
    if (now() - lastAt > sequenceTimeoutMs) pending = [];

    let seq = [...pending, step];
    let found = match(seq, active);
    if (!found.exact && !found.prefix && pending.length) {
      seq = [step];
      found = match(seq, active);
    }
    if (found.exact) {
      pending = [];
      event.preventDefault?.();
      found.exact.handler(event);
      return true;
    }
    if (found.prefix) {
      pending = seq;
      lastAt = now();
      return true;
    }
    pending = [];
    return false;
  };

  return {
    register,
    handleKeyDown,
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => entries,
  };
};

// The app's registry (one keydown listener in ShortcutsLayer serves it).
export const shortcuts = createShortcutRegistry();
