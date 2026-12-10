// The one registry of status sources, shared by preset readiness and /api/ai/system.
// Later tasks (software + runtimes) register real ones. Absent sources mean "unknown".
const sources = {
  // packageStatus(packageId) -> { installed: boolean } | null
  packageStatus: null,
  // runtimeProbe(runtimeId) -> { state: 'ready'|'stopped'|'loading'|..., models?: string[] } | null
  runtimeProbe: null,
  // splashStatus() -> boolean | { supported: boolean }
  splashStatus: null,
};

const setStatusSources = (next = {}) => Object.assign(sources, next);

const getStatusSources = () => sources;

module.exports = { setStatusSources, getStatusSources };
