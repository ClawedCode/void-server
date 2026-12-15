import { Mic, MicOff, Send } from 'lucide-react';
import toast from 'react-hot-toast';
import PresetNotReadyBanner from '../ai/PresetNotReadyBanner';
import { Spinner } from '../ui';
import { appendDictation } from '../../lib/voice';

const DICTATION_ERRORS = {
  'not-allowed': 'The browser was not allowed to use the microphone',
  'service-not-allowed': 'The browser refused speech recognition',
  network: 'Speech recognition could not reach its service',
  'audio-capture': 'No microphone was found',
  'language-not-supported': 'Speech recognition does not support this language',
};

// What the mic button does, by dictation engine (and the browser's mode)
const MIC_TITLES = {
  server: 'Dictate (whisper.cpp on your server)',
  local: 'Dictate (on this device)',
  cloud: 'Dictate (cloud recognition by the browser vendor)',
  'local-install': 'Dictate (cloud recognition by the browser vendor)',
  off: 'Dictation is off: open Voice settings',
};

// Message box and send button, with the preset-not-ready fix above it after a failed send. With `dictation`
// (useVoice.js) a mic button dictates into the box; until dictation is allowed it opens the voice settings.
function ChatComposer({
  inputRef,
  value,
  onChange,
  onSend,
  isLoading,
  notReady,
  onNotReadyFixed,
  onNotReadyRetry = onSend,
  dictation,
  onOpenVoiceSettings,
}) {
  // Enter sends; Shift+Enter inserts a newline
  const handleKeyDown = e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      onSend();
    }
  };

  const showMic =
    dictation &&
    (dictation.server?.state === 'ready' ||
      (dictation.mode !== 'none' && dictation.mode !== 'checking'));
  const toggleDictation = () => {
    if (dictation.listening) return dictation.stop();
    if (dictation.transcribing) return undefined;
    if (!dictation.allowed) return onOpenVoiceSettings?.();
    // The box's latest text is read when each phrase arrives, so typing while dictating is kept
    dictation.start(
      spoken => onChange(prev => appendDictation(prev, spoken)),
      code => toast.error(DICTATION_ERRORS[code] || `Dictation stopped: ${code}`)
    );
    inputRef.current?.focus();
  };

  return (
    <div className="p-3 border-t border-border">
      {notReady && (
        <div className="mb-3">
          <PresetNotReadyBanner {...notReady} onFixed={onNotReadyFixed} onRetry={onNotReadyRetry} />
        </div>
      )}
      <div className="flex gap-2">
        <textarea
          ref={inputRef}
          value={value}
          onChange={e => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={
            dictation?.listening
              ? 'Listening...'
              : dictation?.transcribing
                ? 'Transcribing on your server...'
                : 'Type a message...'
          }
          aria-label="Message"
          rows={1}
          className="form-input flex-1 min-w-0 resize-none"
          disabled={isLoading}
          data-testid="message-input"
        />
        {showMic && (
          <button
            type="button"
            onClick={toggleDictation}
            disabled={isLoading || dictation.transcribing}
            aria-pressed={dictation.listening}
            aria-label={dictation.listening ? 'Stop dictation' : 'Dictate'}
            title={
              dictation.listening
                ? 'Stop dictation'
                : dictation.transcribing
                  ? 'Transcribing on your server'
                  : MIC_TITLES[
                      dictation.engine === 'browser' ? dictation.mode : dictation.engine
                    ] || MIC_TITLES.off
            }
            className={`btn px-3 ${dictation.listening ? 'btn-primary animate-pulse' : 'btn-secondary'}`}
            data-testid="chat-dictate"
          >
            {dictation.transcribing ? (
              <Spinner size={18} inline />
            ) : dictation.allowed || dictation.listening ? (
              <Mic size={18} />
            ) : (
              <MicOff size={18} />
            )}
          </button>
        )}
        <button
          onClick={onSend}
          disabled={!value.trim() || isLoading}
          className="btn btn-primary px-4"
          aria-label="Send"
          data-testid="send-button"
        >
          <Send size={18} />
        </button>
      </div>
    </div>
  );
}

export default ChatComposer;
