// Pure helpers of the vocals page (no React), unit-tested under node.

export const TEXT_MAX = 1000;

export const NOTE_PRESETS = [
  { label: 'Major chord', notes: 'C3 E3 G3' },
  { label: 'Minor chord', notes: 'A2 C3 E3' },
  { label: 'Four-chord loop', notes: 'C3+E3+G3:2 A2+C3+E3:2 F2+A2+C3:2 G2+B2+D3:2' },
  { label: 'Melody', notes: 'C4:1 D4:1 E4:1 G4:2 E4:1 D4:1 C4:2' },
];

export const DEFAULT_FORM = {
  text: '',
  engine: '',
  voice: '',
  mode: 'synth',
  notes: NOTE_PRESETS[0].notes,
  waveform: 'saw',
  bpm: 120,
  trackId: '',
  bands: 16,
  formantShift: 0,
  mix: 1,
  peakDb: -1,
};

const BADGES = {
  queued: 'badge badge-info',
  rendering: 'badge badge-warning',
  done: 'badge badge-success',
  failed: 'badge badge-danger',
};

export const ACTIVE = ['queued', 'rendering'];

export const statusBadge = status => ({ className: BADGES[status] || 'badge badge-secondary', label: status });

const capitalize = word => word.charAt(0).toUpperCase() + word.slice(1);

export const carrierSummary = carrier => {
  if (carrier?.type === 'library') return `Library track ${carrier.trackId}`;
  if (carrier?.type !== 'synth') return 'Spoken';
  return carrier.notes.includes(':')
    ? `${capitalize(carrier.waveform)} sequence ${carrier.notes} at ${carrier.bpm} bpm`
    : `${capitalize(carrier.waveform)} chord ${carrier.notes}`;
};

export const formatSeconds = seconds => {
  if (typeof seconds !== 'number') return '';
  if (seconds < 60) return `${Math.round(seconds * 10) / 10} s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

// The form's state -> the body of POST /takes (spoken takes only use the peak level)
export const buildTakeRequest = form => {
  const base = { text: form.text.trim(), engine: form.engine, voice: form.voice };
  if (form.mode === 'spoken') return { ...base, carrier: { type: 'none' }, vocoder: { peakDb: Number(form.peakDb) } };
  const carrier =
    form.mode === 'library'
      ? { type: 'library', trackId: form.trackId }
      : { type: 'synth', notes: form.notes.trim(), waveform: form.waveform, bpm: Number(form.bpm) };
  const vocoder = {
    bands: Number(form.bands),
    formantShift: Number(form.formantShift),
    mix: Number(form.mix),
    peakDb: Number(form.peakDb),
  };
  return { ...base, carrier, vocoder };
};

// The voice to select after a voice list loads: the current one if still listed, else an English one
export const pickVoice = (voices, current) => {
  if (voices.some(v => v.id === current)) return current;
  return (voices.find(v => /^en[-_]/i.test(v.language || '')) || voices[0])?.id || '';
};
