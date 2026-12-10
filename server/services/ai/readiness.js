// Is a preset usable right now? Checks config, package, and runtime. Never probes sign-in state:
// sign-in problems surface from the run itself (see SIGN_IN_PATTERN).
const { harnessById } = require('./harnesses');
const { backendById } = require('./backends');
const { materialize } = require('./materialize');

const SIGN_IN_PATTERN = /not (logged|signed) in|please (log|sign) ?in|run .* login|unauthori[sz]ed|invalid api key/i;

// Until the package and runtime services exist, a missing source means "not checked".
const presetReadiness = async (preset, { packageStatus, runtimeProbe, runtimes = {} } = {}) => {
  const checks = [];
  const result = (reason, fix) => ({ ready: false, checks, reason, fix });

  if (preset?.enabled === false) {
    checks.push({ id: 'enabled', label: 'Preset enabled', state: 'blocked' });
    return result('Preset is disabled', { kind: 'openSettings' });
  }

  const m = materialize(preset, { runtimes });
  if (!m.ok) {
    checks.push({ id: 'config', label: 'Configuration valid', state: 'blocked' });
    return result(m.error, { kind: 'openSettings' });
  }
  checks.push({ id: 'config', label: 'Configuration valid', state: 'ok' });

  const harness = harnessById(preset.harness);
  if (harness.packageId) {
    if (!packageStatus) {
      checks.push({ id: 'package', label: `${harness.label} (not checked)`, state: 'ok' });
    } else {
      const status = await packageStatus(harness.packageId);
      if (status?.installed === false) {
        checks.push({ id: 'package', label: `${harness.label} installed`, state: 'todo' });
        return result(`${harness.label} is not installed`, { kind: 'installPackage', package: harness.packageId });
      }
      checks.push({ id: 'package', label: `${harness.label} installed`, state: 'ok' });
    }
  }

  const backend = backendById(preset.backend);
  if (backend.runtimeId) {
    const name = backend.label.replace(/\s*\(.*\)$/, '');
    // A missing probe, or one that returns undefined for runtimes it doesn't manage, means "not checked".
    // null is different: it means a managed runtime that is not usable (not installed / unsupported).
    const probe = runtimeProbe ? await runtimeProbe(backend.runtimeId) : undefined;
    if (probe === undefined) {
      checks.push({ id: 'runtime', label: `${name} (not checked)`, state: 'ok' });
    } else {
      const state = probe?.state;
      if (state !== 'ready') {
        const label = `${name} ready`;
        if (state === 'loading') {
          checks.push({ id: 'runtime', label, state: 'todo' });
          return result(`${name} is loading`, null);
        }
        if (state === 'stopped') {
          checks.push({ id: 'runtime', label, state: 'todo' });
          return result(`${name} is stopped`, { kind: 'startRuntime', runtime: backend.runtimeId });
        }
        checks.push({ id: 'runtime', label, state: 'blocked' });
        return result(`${name} is ${state || 'unavailable'}`, { kind: 'openSettings' });
      }
      checks.push({ id: 'runtime', label: `${name} ready`, state: 'ok' });
    }
  }

  return { ready: true, checks, reason: null, fix: null };
};

module.exports = { presetReadiness, SIGN_IN_PATTERN };
