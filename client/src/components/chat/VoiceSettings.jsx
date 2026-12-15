import { useId } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { RATE_RANGE } from '../../lib/voice';

// What dictation can do here, in words (modes from lib/voice.js recognitionMode)
const DICTATION_STATE = {
  checking: 'Checking what this browser can do...',
  none: 'This browser has no speech recognition, so the mic is hidden.',
  local: 'On this device: your voice never leaves the machine.',
  'local-install':
    'This browser can recognise speech on the device once it has downloaded the language model (a one-time download by the browser, no audio is sent).',
  'local-installing': 'The browser is downloading its on-device language model...',
  cloud:
    'This browser recognises speech on its vendor’s servers (Chrome sends your audio to Google). Dictation stays off until you allow that on this device.',
};

// One dictation engine to choose, with what it does here
const EngineOption = ({ name, value, checked, onChange, label, testId, children }) => (
  <label
    className={`flex items-start gap-2 p-2 rounded border cursor-pointer touch-target ${
      checked ? 'border-primary bg-primary/10' : 'border-border'
    }`}
  >
    <input
      type="radio"
      name={name}
      value={value}
      checked={checked}
      onChange={onChange}
      className="mt-1"
      data-testid={testId}
    />
    <span className="text-sm text-text-primary min-w-0">
      {label}
      <span className="block text-xs text-text-secondary">{children}</span>
    </span>
  </label>
);

/**
 * Voice settings for this device: the on-device voice and speed used to read replies aloud, whether network voices
 * may be used, and dictation: whisper.cpp on the owner's server, or the browser (on the device when it can, cloud
 * recognition only when allowed). Stored in this browser only.
 */
function VoiceSettings({ settings, onChange, speech, dictation }) {
  const id = useId();
  const network = speech.allVoices.filter(v => !v.localService).length;

  const install = async () => {
    const ok = await dictation.install();
    if (ok) toast.success('On-device speech recognition is ready');
    else toast.error('The browser could not install on-device speech recognition');
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4" data-testid="chat-voice-settings">
      <section className="space-y-2 min-w-0">
        <h3 className="text-sm font-medium text-text-primary">Read aloud</h3>
        {!speech.supported ? (
          <p className="text-xs text-text-tertiary">This browser cannot speak text.</p>
        ) : (
          <>
            <div>
              <label htmlFor={`${id}-voice`} className="block text-xs text-text-secondary mb-1">
                Voice
              </label>
              <select
                id={`${id}-voice`}
                value={speech.voice?.voiceURI || ''}
                onChange={e => onChange({ voiceURI: e.target.value || null })}
                className="form-input text-sm w-full"
                disabled={!speech.voices.length}
                data-testid="chat-voice-select"
              >
                {!speech.voices.length && <option value="">No on-device voice</option>}
                {speech.voices.map(v => (
                  <option key={v.voiceURI} value={v.voiceURI}>
                    {v.name} ({v.lang}){v.localService ? '' : ' · network'}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={`${id}-rate`} className="block text-xs text-text-secondary mb-1">
                Speed {settings.rate.toFixed(1)}×
              </label>
              <input
                id={`${id}-rate`}
                type="range"
                min={RATE_RANGE.min}
                max={RATE_RANGE.max}
                step={RATE_RANGE.step}
                value={settings.rate}
                onChange={e => onChange({ rate: Number(e.target.value) })}
                className="w-full"
                data-testid="chat-voice-rate"
              />
            </div>
            <label className="flex items-start gap-2 text-sm text-text-primary">
              <input
                type="checkbox"
                className="mt-1"
                checked={settings.allowNetworkVoices}
                onChange={e => onChange({ allowNetworkVoices: e.target.checked })}
                data-testid="chat-voice-network-toggle"
              />
              <span>
                Allow network voices{network ? ` (${network} here)` : ''}
                <span className="block text-xs text-text-tertiary">
                  They send the reply text to the browser vendor to be spoken. On-device voices
                  never do.
                </span>
              </span>
            </label>
          </>
        )}
      </section>

      <section className="space-y-2 min-w-0">
        <h3 className="text-sm font-medium text-text-primary">Dictation</h3>
        <fieldset className="space-y-2">
          <legend className="sr-only">Dictation engine</legend>
          <EngineOption
            name={`${id}-engine`}
            value="server"
            checked={settings.dictationEngine === 'server'}
            onChange={() => onChange({ dictationEngine: 'server' })}
            label="On your server (whisper.cpp)"
            testId="chat-dictation-engine-server"
          >
            <span data-testid="chat-dictation-server-state">
              {dictation.server.state === 'ready'
                ? `Ready (${dictation.server.model} model). The recording goes to your void-server, becomes text there and is not kept.`
                : dictation.server.state === 'checking'
                  ? 'Checking your server...'
                  : `Not set up: ${dictation.server.reason || 'unavailable'}`}
            </span>
            {dictation.server.state === 'unavailable' && (
              <Link to="/settings/ai?view=software" className="block underline mt-1">
                Set up in Settings › AI › Software
              </Link>
            )}
          </EngineOption>
          <EngineOption
            name={`${id}-engine`}
            value="browser"
            checked={settings.dictationEngine === 'browser'}
            onChange={() => onChange({ dictationEngine: 'browser' })}
            label="In the browser"
            testId="chat-dictation-engine-browser"
          >
            <span data-testid="chat-dictation-state">
              {DICTATION_STATE[dictation.mode] || DICTATION_STATE.none}
            </span>
          </EngineOption>
        </fieldset>
        {dictation.mode === 'local-install' && (
          <button
            type="button"
            className="btn btn-secondary text-sm"
            onClick={install}
            data-testid="chat-dictation-install"
          >
            Install on-device recognition
          </button>
        )}
        {(dictation.mode === 'cloud' || dictation.mode === 'local-install') && (
          <label className="flex items-start gap-2 text-sm text-text-primary">
            <input
              type="checkbox"
              className="mt-1"
              checked={settings.allowCloudRecognition}
              onChange={e => onChange({ allowCloudRecognition: e.target.checked })}
              data-testid="chat-dictation-cloud-toggle"
            />
            <span>
              Allow cloud speech recognition on this device
              <span className="block text-xs text-text-tertiary">
                While you dictate in the browser, your audio goes to the browser vendor&apos;s
                servers. void-server never receives or keeps it.
              </span>
            </span>
          </label>
        )}
        <p className="text-xs text-text-tertiary" data-testid="chat-dictation-using">
          {dictation.engine === 'server'
            ? 'The mic uses your server.'
            : dictation.engine === 'browser'
              ? `The mic uses the browser${dictation.mode === 'local' ? ', on this device' : '’s cloud recognition'}.`
              : 'The mic is off until one of these is ready.'}
        </p>
      </section>
      <p className="text-xs text-text-tertiary md:col-span-2">
        These settings are kept in this browser only.
      </p>
    </div>
  );
}

export default VoiceSettings;
