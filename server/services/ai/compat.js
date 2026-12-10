// Harness x backend compatibility. Pure.
const { HARNESSES } = require('./harnesses');
const { BACKENDS } = require('./backends');

const no = (reason) => ({ ok: false, binding: null, reason });

const compatible = (harness, backend) => {
  if (!harness || !backend) return no('Unknown harness or backend.');

  if (backend.harnessOnly && backend.harnessOnly !== harness.id)
    return no(`${backend.label} only works with its own CLI.`);

  if (harness.id === 'direct') {
    if (backend.family === 'subscription') return no(`The built-in client can't use ${backend.label}.`);
    if (!backend.wire.some((w) => harness.wire.includes(w))) return no(`The built-in client can't speak ${backend.label}'s API.`);
    return { ok: true, binding: null, reason: null };
  }

  const isLocal = backend.family === 'local';
  const binding = harness.bindings.find((b) => b.backend
    ? b.backend === backend.id
    : backend.wire.includes(b.wire) && Boolean(b.local) === isLocal);
  if (binding) return { ok: true, binding, reason: null };

  if (backend.family === 'subscription') return no(`${harness.label} can't use ${backend.label}.`);
  if (!harness.wire.length) return no(`${harness.label} only runs on its own subscription.`);
  const wires =harness.wire.map((w) => w[0].toUpperCase() + w.slice(1)).join('/');
  return no(`${harness.label} speaks the ${wires} API; ${backend.label} doesn't.`);
};

const compatibilityMatrix = () => {
  const out = {};
  for (const h of HARNESSES) {
    out[h.id] = {};
    for (const b of BACKENDS) {
      const { ok, reason } = compatible(h, b);
      out[h.id][b.id] = { ok, reason };
    }
  }
  return out;
};

module.exports = { compatible, compatibilityMatrix };
