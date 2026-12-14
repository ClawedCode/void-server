// Audio engines as the Audio pages show them (GET /api/audio/engines; ADR 0015). Plain logic, unit-tested
// under Node. A track without an engine is Tone.js.

export const DEFAULT_ENGINE = 'tone';

export const ENGINE_LABELS = {
  tone: 'Tone.js',
  strudel: 'Strudel',
  supercollider: 'SuperCollider',
};

// Where an opt-in engine is installed from
export const INSTALL_PLACE = 'Settings › AI › Software';
export const INSTALL_PATH = '/settings/ai?view=software';

export const engineOf = track => track?.engine || DEFAULT_ENGINE;

export const engineLabel = id => ENGINE_LABELS[id] || id;

// The engine's entry from the list, or a stand-in while the list is loading or failed to load
export const engineEntry = (engines, id) =>
  engines?.find(entry => entry.id === id) || {
    id,
    name: engineLabel(id),
    license: null,
    source: null,
    installed: false,
    available: false,
    reason: null,
    liveSupported: false,
  };

// Why a track's code cannot be rendered or played here, or null when it can. `engines` null means the
// list is not loaded yet: nothing is blocked on it then (the server answers for itself).
export const engineProblem = (engines, id) => {
  if (!engines) return null;
  const entry = engineEntry(engines, id);
  if (entry.available) return null;
  return entry.reason || `Needs ${entry.name}`;
};

// The short badge for a track whose engine is missing here ("Needs Strudel"), or null
export const engineNeeds = (engines, id) =>
  engines && !engineEntry(engines, id).available ? `Needs ${engineLabel(id)}` : null;

// The engines a new track can be written for: every listed one, unavailable ones disabled with a reason
export const engineOptions = engines =>
  (engines || [{ id: DEFAULT_ENGINE, name: ENGINE_LABELS.tone, available: true }]).map(entry => ({
    value: entry.id,
    label: entry.license ? `${entry.name} (${entry.license})` : entry.name,
    description: entry.available ? undefined : entry.reason || 'Not available here',
  }));

// What the Strudel card in Software shows: [tone, label] for its pill
export const installPill = entry => {
  if (!entry) return ['muted', 'Loading'];
  if (entry.state === 'installed') return ['success', `Installed ${entry.version || ''}`.trim()];
  if (entry.state === 'damaged') return ['error', 'Damaged'];
  if (entry.state === 'outdated') return ['warning', 'Other version'];
  return ['muted', 'Not installed'];
};

// A starting point for a new track in each engine
export const STARTER_CODE = {
  tone: `const synth = new Tone.PolySynth(Tone.Synth).toDestination()
new Tone.Sequence((time, note) => synth.triggerAttackRelease(note, '8n', time), ['C4', 'E4', 'G4', 'B4'], '4n').start(0)
Tone.Transport.bpm.value = 90
`,
  strudel: `setcps(0.5)
$: note("<c3 a2 f2 g2>").s("sawtooth").lpf(900).gain(.4)
$: note("c5 e5 g5 b5").s("triangle").gain(.2).room(.4)
`,
  supercollider: '',
};
