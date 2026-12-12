# void-plugin-vocals

Spoken and sung vocals for void-server. Type some text, pick a speech engine and a voice, and render a **take**:

- **Spoken**: the voice as the engine speaks it, normalised to a peak level.
- **Synth carrier**: sung. A channel vocoder plays the speech through a saw or pulse wave holding a chord or stepping through a note sequence.
- **Library carrier**: sung through a WAV track from your audio library (a pad, a drone, a rendered track).

Finished takes play on the page and can be saved into the audio library with **Save to library**. The page is at `/vocals` (Vocals in the sidebar).

Nothing runs until you ask for a take: the plugin never probes, downloads or installs anything on its own.

## Speech engines

The plugin finds the engines on `PATH` each time the page asks and says why one is not available. It never installs an engine.

| Engine | Where | Voices | Text goes in |
|--------|-------|--------|--------------|
| macOS `say` | macOS only | `say -v ?` | a temp file (`--input-file`) |
| eSpeak NG (`espeak-ng`, or `espeak`) | any platform, from your package manager | `espeak-ng --voices`, one voice per language; variants and mbrola voices are left out | a temp file (`-f`) |
| Piper (`piper`) | any platform, with a voice model you download | the model you configure | stdin |

For Piper, put the absolute path of a voice model (`.onnx`, with its `.onnx.json` next to it) in **Piper voice model** on the page. The path must point at an existing file.

How the engines are run (see `server/engines.js`):

- Always `execFile` with the program's absolute path (found by scanning `PATH`, no shell lookup), an argument array and `shell: false`. A command string or a `shell` option is refused by the wrapper.
- The text never appears on the command line. Arguments are fixed flags, temp paths the plugin made (absolute, so never option-like) and the voice. `say` gets the voice as a single `--voice=<name>` token, eSpeak as the argument after `-v`, and the voice must be one of the engine's own listed voices.
- Text is at most 1000 characters; control characters are replaced and line endings normalised. Listing voices times out after 10 s, speaking after 60 s. The temp directory (0600 text file, the engine's WAV) is removed afterwards, whether the engine succeeded or not.
- Engine output is capped at 50 MiB and a take's speech at 90 s.

## Vocoder

A channel vocoder in plain JS (`server/vocoder.js`, no dependencies, deterministic):

1. The speech (the modulator) and the carrier are split into the same bands: log-spaced from 100 Hz to 7 kHz (or 45% of the sample rate), two cascaded band-pass filters per band.
2. Each speech band's envelope is followed (4 ms attack, 30 ms release) and applied to the matching carrier band. Each carrier band is first levelled by its own envelope, so a carrier with a falling spectrum still drives the upper bands.
3. The bands are summed, matched to the speech's loudness, mixed with the dry speech and normalised so the peak sits at the chosen level. The output never clips.

| Setting | Range | Default | What it does |
|---------|-------|---------|--------------|
| Bands | 8-32 | 16 | More bands sound clearer, fewer sound more robotic |
| Formant shift | -12 to 12 semitones | 0 | Moves the carrier bands: up sounds smaller and brighter, down larger and darker |
| Mix | 0-1 | 1 | Share of vocoded sound; 0 is the plain speech |
| Peak level | -24 to -0.1 dB | -1 | Where the loudest sample ends up |

## Notes

The synth carrier takes note names (`C3`, `F#4`, `Bb2`) or MIDI numbers (24-96, that is C1-C7):

- A plain list is one chord held for the whole take: `C3 E3 G3`.
- Give any step a length in beats and the steps play in order at the tempo (40-240 bpm), looping until the speech ends: `C3+E3+G3:2 A2+C3+E3:2`. `+` joins notes into a chord; a step without a length lasts one beat.
- At most 64 steps, 8 notes a chord and 400 characters; lengths are 0.125 to 16 beats.

Saw and pulse (25% duty) oscillators are band-limited (PolyBLEP), so high notes do not alias.

A library carrier must be a WAV track (render a Tone.js track to WAV on the Audio page first). It is resampled to the speech's sample rate and looped to its length; files over 50 MiB are refused.

## API

Owner only, under `/api/vocals` (the mount path can be changed on the Plugins page):

| Route | What it does |
|-------|--------------|
| `GET /engines` | Each engine with `available` and a `reason`, plus the settings |
| `GET /engines/:id/voices` | The engine's voices `{ id, name, language }` (cached 10 minutes) |
| `PUT /settings` | `{ piperModel }`: an absolute path to an existing `.onnx` file, or `null` |
| `GET /carriers` | Library tracks with WAV audio |
| `GET /takes`, `GET /takes/:id` | Takes, newest first |
| `POST /takes` | `{ text, engine, voice, carrier, vocoder }` → 202 with the queued take |
| `GET /takes/:id/audio` | The finished take's WAV |
| `POST /takes/:id/save` | Adds the take to the audio library once (409 after that) |
| `DELETE /takes/:id` | Deletes a take (409 while it renders) |

`carrier` is `{ type: 'none' }`, `{ type: 'synth', notes, waveform: 'saw' | 'pulse', bpm }` or `{ type: 'library', trackId }`; `vocoder` is `{ bands, formantShift, mix, peakDb }`. Every field is checked and unknown ones are refused. One take renders at a time with at most 3 waiting (429 beyond), and at most 50 takes are kept (409 beyond). Status changes reach the page over the socket as `vocals:take` with `{ id, status }` only.

Creating, saving and deleting takes and changing settings are audited as `plugin.vocals.take.create` (engine, voice, carrier type, text length), `plugin.vocals.take.save` (library track id), `plugin.vocals.take.delete` and `plugin.vocals.settings.update` (changed keys); the text is never logged or audited.

## Data

`data/void-plugin-vocals/`:

| Path | Contents |
|------|----------|
| `takes/<id>.json` | A take: id, status (`queued`, `rendering`, `done`, `failed`), text, engine, voice, carrier, vocoder settings, times, duration, sample rate, size, error, and the library track id once saved. 0600. |
| `takes/<id>.wav` | The finished take: mono 16-bit PCM at the engine's sample rate. 0600. |
| `settings.json` | `{ piperModel }`. 0600. |

A take left queued or rendering by a restart is marked failed when the plugin loads. Deleting a take leaves its copy in the audio library. Deleting the directory forgets every take and the Piper setting.

Saved takes are audio-only library tracks (`data/audio/library/<id>.wav` and `<id>.json`, source `plugin:void-plugin-vocals`), added through the `audio` capability. They have no Tone.js code, so federation never exports them.

## Capabilities

`audio` (the audio library and WAV codec) and `broadcast` (take status on the owner's sockets).

## Tests

`plugins/void-plugin-vocals/tests/` runs with `npm run test:unit`. The engine layer, routes, vocoder and carrier tests use a fake runner and synthetic signals, so they need no engine. `engines-real.test.js` speaks one line with `say` or eSpeak when the machine has them and is skipped otherwise.
