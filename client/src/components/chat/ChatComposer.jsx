import { Send } from 'lucide-react';
import PresetNotReadyBanner from '../ai/PresetNotReadyBanner';

// Message box and send button, with the preset-not-ready fix above it after a failed send.
function ChatComposer({ inputRef, value, onChange, onSend, isLoading, notReady, onNotReadyFixed }) {
  // Enter sends; Shift+Enter inserts a newline
  const handleKeyDown = e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      onSend();
    }
  };

  return (
    <div className="p-3 border-t border-border">
      {notReady && (
        <div className="mb-3">
          <PresetNotReadyBanner {...notReady} onFixed={onNotReadyFixed} onRetry={onSend} />
        </div>
      )}
      <div className="flex gap-2">
        <textarea
          ref={inputRef}
          value={value}
          onChange={e => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Type a message..."
          aria-label="Message"
          rows={1}
          className="form-input flex-1 resize-none"
          disabled={isLoading}
          data-testid="message-input"
        />
        <button
          onClick={onSend}
          disabled={!value.trim() || isLoading}
          className="btn btn-primary px-4"
          data-testid="send-button"
        >
          <Send size={18} />
        </button>
      </div>
    </div>
  );
}

export default ChatComposer;
