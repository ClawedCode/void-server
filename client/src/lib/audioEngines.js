// Audio engines as the Audio pages show them (GET /api/audio/engines; ADR 0015). Plain logic, unit-tested
// under Node. A track without an engine is Tone.js.

export const DEFAULT_ENGINE = 'tone';

const ENGINE_LABELS = {
  tone: 'Tone.js',
  strudel: 'Strudel',
  supercollider: 'SuperCollider',
};

// Where an opt-in engine is installed from
export const INSTALL_PATH = '/settings/ai?view=software';

export const engineOf = track => track?.engine || DEFAULT_ENGINE;

export const engineLabel = id => ENGINE_LABELS[id] || id;

// Engines the Audio pages can play live in the sandboxed player frame; the others play their render
const LIVE_ENGINES = ['tone', 'strudel'];
export const hasLivePreview = id => LIVE_ENGINES.includes(id);

// SuperCollider: how a render runs here, from its engine entry (details.mode), or null for other engines
// and while the list is loading. [tone, text] for the render panel and editor.
export const sandboxSummary = entry => {
  const mode = entry?.details?.mode;
  if (!mode) return null;
  if (mode === 'native') {
    return [
      'warning',
      "Native mode: renders run your own SuperCollider with Void Server's permissions, and only code you wrote or changed yourself.",
    ];
  }
  return [
    'muted',
    'Renders in a throwaway Docker container: no network, read-only, 512 MB of memory, 10 minutes at most.',
  ];
};

// Why native SuperCollider will not render this track (its code is still the code that came from a peer
// or an AI), or null. The server decides from the stored track (codeOrigin); this only
// explains it before the click.
export const nativeRefusal = (entry, track) => {
  if (entry?.details?.mode !== 'native' || !track || track.codeOrigin === 'owner') return null;
  const why =
    track.codeOrigin === 'peer'
      ? 'This code came from a peer'
      : track.codeOrigin === 'ai'
        ? 'This code was written by an AI'
        : 'Where this code came from is not known';
  return `${why}: native SuperCollider runs only code you wrote or changed yourself (saving it unchanged is not enough). Read it, make it your own in the editor and save, or switch SuperCollider back to the Docker sandbox.`;
};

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

// What an opt-in engine's card in Software shows: [tone, label] for its pill
export const installPill = entry => {
  if (entry.details?.mode === 'native') {
    return entry.available ? ['warning', 'Native'] : ['error', 'Not found'];
  }
  if (entry.state === 'installed') return ['success', `Installed ${entry.version || ''}`.trim()];
  if (entry.state === 'damaged') return ['error', 'Damaged'];
  if (entry.state === 'outdated') return ['warning', 'Other version'];
  return ['muted', 'Not installed'];
};

/**
 * What an opt-in engine's card in Software says and offers: { note, installLabel, removeBody, install,
 * remove, blocked }. note: where the engine lives; blocked: why it cannot be installed here (shown), or
 * null. SuperCollider is a Docker image built on this machine, or the owner's own install in native mode.
 */
export const engineCard = entry => {
  const present = !!entry.state && entry.state !== 'not-installed';
  if (entry.id !== 'supercollider') {
    return {
      note: `installs ${entry.version} into your data directory, never into Void Server itself`,
      installLabel: present ? 'Install again' : 'Install',
      removeBody: `Deletes data/vendor/${entry.id}/. Tracks written for ${entry.name} stay in the library; they play and render again once you reinstall it.`,
      install: entry.state !== 'installed',
      remove: present,
      blocked: null,
    };
  }
  const details = entry.details || {};
  if (details.mode === 'native') {
    return {
      note: 'native mode: renders run your own SuperCollider install',
      install: false,
      remove: false,
      blocked: entry.available ? null : entry.reason,
    };
  }
  const blocked = details.docker && details.docker !== 'up' ? entry.reason : null;
  const image = details.image || {};
  return {
    note: `renders in a Docker image built on this machine${image.version ? ` (SuperCollider ${image.version})` : ''}, never part of Void Server itself`,
    installLabel: image.present ? 'Build again' : 'Build image',
    removeBody:
      'Removes the Docker image void-supercollider:local. SuperCollider tracks stay in the library; they render again once you build it.',
    install: !blocked && entry.state !== 'installed',
    remove: !blocked && !!image.present,
    blocked,
  };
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
  supercollider: `// End the code with a Score, an Array of [time, [command, ...]] or a Pattern.
// ~duration, ~sampleRate and ~channels are set; SynthDefs you .add are sent to the server.
SynthDef(\\pluck, { |out = 0, freq = 220, amp = 0.2|
  var env = EnvGen.kr(Env.perc(0.005, 1.5), doneAction: 2);
  var sig = Pluck.ar(WhiteNoise.ar(0.5), Impulse.kr(0), 0.05, freq.reciprocal, 3, 0.4);
  Out.ar(out, Pan2.ar(sig * env * amp, Rand(-0.5, 0.5)));
}).add;
Pbind(
  \\instrument, \\pluck,
  \\degree, Pseq([0, 2, 4, 7, 4, 2], inf),
  \\octave, 4,
  \\dur, 0.25,
  \\amp, 0.5
)
`,
};
