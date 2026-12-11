// Can a preset take images? The harness must have a way to pass them (harnesses.js `imageInput`) and the backend
// must serve a model that sees: always (`vision: true`), never (false), or per model ('per-model'), where the
// preset's own `vision: true` says its configured models accept images.
const { harnessById: defaultHarnessById } = require('./harnesses');
const { backendById: defaultBackendById } = require('./backends');

const presetSupportsVision = (preset, { harnessById = defaultHarnessById, backendById = defaultBackendById } = {}) => {
  const harness = harnessById(preset?.harness);
  const backend = backendById(preset?.backend);
  if (!harness?.imageInput || !backend) return false;
  if (backend.vision === true) return true;
  return backend.vision === 'per-model' && preset.vision === true;
};

module.exports = { presetSupportsVision };
