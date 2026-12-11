// The promise logic behind confirm() and <ConfirmDialog />, without React so it can be tested.
// confirm(options) queues a request and resolves true (confirmed) or false (cancelled) once the
// dialog mounted by <ConfirmDialog /> settles it. Requests queue: one dialog shows at a time.

const DEFAULTS = {
  title: 'Are you sure?',
  body: null,
  confirmLabel: 'Confirm',
  cancelLabel: 'Cancel',
  danger: false,
  requireText: null,
};

export const normalizeConfirm = options => ({
  ...DEFAULTS,
  ...(typeof options === 'string' ? { title: options } : options),
});

// With requireText set, the user has to type it (surrounding whitespace ignored) to confirm.
export const canConfirm = (options, typed = '') =>
  options.requireText === null ||
  options.requireText === undefined ||
  String(typed).trim() === String(options.requireText);

export const createConfirmStore = () => {
  let queue = [];
  let nextId = 1;
  const listeners = new Set();
  const current = () => queue[0] ?? null;
  const emit = () => listeners.forEach(fn => fn(current()));

  return {
    current,
    request: options =>
      new Promise(resolve => {
        queue = [...queue, { id: nextId++, options: normalizeConfirm(options), resolve }];
        emit();
      }),
    settle: value => {
      const [head, ...rest] = queue;
      if (!head) return;
      queue = rest;
      head.resolve(Boolean(value));
      emit();
    },
    subscribe: fn => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
};

export const confirmStore = createConfirmStore();

// Promise-returning replacement for window.confirm:
//   if (await confirm({ title: 'Delete wallet?', danger: true, requireText: wallet.id })) ...
export const confirm = options => confirmStore.request(options);
