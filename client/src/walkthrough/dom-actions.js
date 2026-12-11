// Built-in DOM steps (click, type, scroll, hover) run by the stream page against a same-origin
// frame's document, so pages need no bridge for them. `getDocument()` is re-read on every poll
// because the frame may still be loading or may have reloaded; `sleep(ms, signal)` and the
// AbortSignal are injected so a stop cancels the step at once.
const POLL_MS = 100;
const DEFAULT_TIMEOUT_MS = 10000;
const MAX_TIMEOUT_MS = 60000;
const TYPE_MS = 40;
const TEXT_TYPES = ['text', 'search', 'email', 'url', 'tel', 'number'];
const SUBMIT_TYPES = ['submit', 'image'];
const HOVER_EVENTS = [
  ['pointerover', true],
  ['pointerenter', false],
  ['mouseover', true],
  ['mouseenter', false],
  ['pointermove', true],
  ['mousemove', true],
];

const sameOrigin = (url, doc, origin) =>
  URL.canParse(url, doc.baseURI) && new URL(url, doc.baseURI).origin === origin;

// Resolves to { doc, el } or { error }. A document on any other origin (including about:blank) counts as not loaded yet.
const waitFor = async ({ getDocument, origin, selector, timeout, sleep, signal }) => {
  let elapsed = 0;
  for (;;) {
    const doc = getDocument();
    if (doc && doc.location?.origin === origin) {
      if (!selector) return { doc, el: doc.documentElement };
      let el = null;
      try {
        el = doc.querySelector(selector);
      } catch {
        return { error: `Invalid selector: ${selector}` };
      }
      if (el) return { doc, el };
    }
    if (elapsed >= timeout || signal?.aborted) {
      return {
        error: selector
          ? `Element not found: ${selector} (waited ${timeout} ms)`
          : `Page did not load (waited ${timeout} ms)`,
      };
    }
    await sleep(POLL_MS, signal);
    elapsed += POLL_MS;
  }
};

const click = (doc, el, step, { origin }) => {
  if (el.disabled) return `Element is disabled: ${step.selector}`;
  const link = el.closest('a[href], area[href]');
  if (link && !sameOrigin(link.getAttribute('href'), doc, origin)) {
    return `Refusing to click a link that leaves the app: ${link.getAttribute('href')}`;
  }
  const control = el.closest('button, input');
  if (control?.form && SUBMIT_TYPES.includes(control.type)) {
    const action = control.getAttribute('formaction') ?? control.form.getAttribute('action') ?? '';
    if (!sameOrigin(action, doc, origin))
      return `Refusing to click a submit button whose form leaves the app: ${action}`;
  }
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.click();
  return null;
};

const hover = (doc, el) => {
  const win = doc.defaultView;
  for (const [type, bubbles] of HOVER_EVENTS)
    el.dispatchEvent(new win.MouseEvent(type, { bubbles, cancelable: true }));
  return null;
};

const textFieldError = (el, selector) => {
  if (el.tagName === 'INPUT') {
    const type = String(el.type || 'text').toLowerCase();
    if (type === 'password') return `Refusing to type into a password field: ${selector}`;
    if (type === 'file') return `Refusing to type into a file input: ${selector}`;
    if (!TEXT_TYPES.includes(type)) return `Not a text field: ${selector}`;
  } else if (el.tagName !== 'TEXTAREA') return `Not a text field: ${selector}`;
  if (el.disabled || el.getAttribute('readonly') !== null)
    return `Field is read-only or disabled: ${selector}`;
  return null;
};

// Sets the value through the element prototype's setter so frameworks that track `value` see the change.
const type = async (doc, el, step, { sleep, signal }) => {
  const refused = textFieldError(el, step.selector);
  if (refused) return refused;
  const win = doc.defaultView;
  const setValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
  const input = value => {
    setValue.call(el, value);
    el.dispatchEvent(new win.Event('input', { bubbles: true }));
  };
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.focus();
  input('');
  for (let i = 1; i <= step.text.length; i++) {
    await sleep(TYPE_MS, signal);
    if (signal?.aborted) return null;
    input(step.text.slice(0, i));
  }
  el.dispatchEvent(new win.Event('change', { bubbles: true }));
  return null;
};

const scroll = (doc, el, step) => {
  if (step.selector) {
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    return null;
  }
  const { to } = step;
  const target =
    to === 'top'
      ? { top: 0 }
      : to === 'bottom'
        ? { top: doc.documentElement.scrollHeight }
        : { left: to.x, top: to.y };
  doc.defaultView.scrollTo({ ...target, behavior: 'smooth' });
  return null;
};

const HANDLERS = { click, hover, type, scroll };

export const isDomAction = name => typeof name === 'string' && Object.hasOwn(HANDLERS, name);

// Resolves to an error message, or null when the step succeeded (or was aborted).
export const runDomAction = async ({ step, getDocument, origin, sleep, signal }) => {
  const timeout = Math.min(step.timeout || DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);
  const found = await waitFor({
    getDocument,
    origin,
    selector: step.selector,
    timeout,
    sleep,
    signal,
  });
  if (signal?.aborted) return null;
  if (found.error) return found.error;
  return HANDLERS[step.action](found.doc, found.el, step, { origin, sleep, signal });
};
