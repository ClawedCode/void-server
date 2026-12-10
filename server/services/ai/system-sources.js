// Injectable status sources for /api/ai/system. Later tasks (software + runtimes) register real ones.
// Absent sources mean "unknown", which the checklist reports as a todo step.
const sources = {
  // packageStatus(packageId) -> { installed: boolean } | null
  packageStatus: null,
  // runtimeProbe(runtimeId) -> { state: 'ready'|'stopped'|'loading'|..., models?: string[] } | null
  runtimeProbe: null,
  // splashStatus() -> boolean | { supported: boolean }
  splashStatus: null,
};

const setSystemSources = (next = {}) => Object.assign(sources, next);

const getSystemSources = () => sources;

module.exports = { setSystemSources, getSystemSources };
