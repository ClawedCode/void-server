import { useId } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Columns2, RotateCcw, Square, Volume2 } from 'lucide-react';
import RateButtons from './RateButtons';
import { replySiblings } from './branches';
import { speakableText } from '../../lib/voice';

const iconButton =
  'touch-target p-1 rounded transition-colors text-text-tertiary opacity-60 hover:opacity-100 hover:text-text-primary disabled:opacity-30';

/**
 * The actions under an AI reply: rate it, try again (with the chat's preset or another one), read it aloud with an
 * on-device voice, and step through or compare the other replies to the same question.
 */
function ReplyActions({
  msg,
  chat,
  spokenText,
  disabled,
  onRate,
  ratings = {},
  onRetry,
  providers = [],
  onSwitchBranch,
  speech,
}) {
  const id = useId();
  const siblings = replySiblings(chat, msg);
  const speaking = speech?.speakingId === msg.id;
  const canSpeak = Boolean(speech?.supported && speech.voice);

  const toggleSpeech = () => {
    if (speaking) speech.stop();
    else speech.speak(msg.id, speakableText(spokenText));
  };

  const step = delta => {
    const next = siblings.replies[siblings.index + delta];
    if (next) onSwitchBranch(next.branchId);
  };
  // Compare with the reply before this one (or after it, for the first)
  const other = siblings?.replies[siblings.index === 0 ? 1 : siblings.index - 1];

  return (
    <div
      className="flex flex-wrap items-center gap-x-1 gap-y-0 mt-1"
      data-testid={`chat-reply-actions-${msg.id}`}
    >
      {onRate && (
        <RateButtons
          messageId={msg.id}
          rating={ratings[msg.id] ?? msg.rating}
          onRate={onRate}
          disabled={disabled}
        />
      )}
      {onRetry && (
        <>
          <button
            type="button"
            onClick={() => onRetry(msg.id, null)}
            disabled={disabled}
            title="Try again: another reply to the same message, on a new branch"
            aria-label="Try again"
            className={iconButton}
            data-testid="chat-retry"
          >
            <RotateCcw size={14} />
          </button>
          {providers.length > 0 && (
            <>
              <label htmlFor={`${id}-preset`} className="sr-only">
                Try again with another preset
              </label>
              <select
                id={`${id}-preset`}
                value=""
                disabled={disabled}
                onChange={e => e.target.value && onRetry(msg.id, e.target.value)}
                className="h-8 w-auto max-w-[8rem] rounded border border-transparent bg-transparent px-1 text-xs text-text-tertiary opacity-60 transition-colors hover:border-border hover:opacity-100 focus:border-primary focus:opacity-100 disabled:opacity-30 [&>option]:bg-surface [&>option]:text-text-primary"
                data-testid="chat-retry-preset"
              >
                <option value="">with…</option>
                {providers.map(p => (
                  <option key={p.key} value={p.key}>
                    {p.name}
                  </option>
                ))}
              </select>
            </>
          )}
        </>
      )}
      {speech?.supported && (
        <button
          type="button"
          onClick={toggleSpeech}
          disabled={!canSpeak && !speaking}
          aria-pressed={speaking}
          aria-label={speaking ? 'Stop reading' : 'Read aloud'}
          title={
            speaking
              ? 'Stop reading'
              : canSpeak
                ? `Read aloud (${speech.voice.name})`
                : 'No on-device voice: see Voice settings'
          }
          className={`${iconButton} ${speaking ? 'text-primary opacity-100' : ''}`}
          data-testid="chat-read-aloud"
        >
          {speaking ? <Square size={14} /> : <Volume2 size={14} />}
        </button>
      )}
      {siblings && (
        <div
          className="flex items-center text-xs text-text-tertiary"
          data-testid="chat-reply-siblings"
        >
          <button
            type="button"
            onClick={() => step(-1)}
            disabled={disabled || siblings.index === 0}
            aria-label="Previous reply to this message"
            className={iconButton}
            data-testid="chat-sibling-prev"
          >
            <ChevronLeft size={14} />
          </button>
          <span title="Replies to the same message" className="tabular-nums">
            {siblings.index + 1}/{siblings.total}
          </span>
          <button
            type="button"
            onClick={() => step(1)}
            disabled={disabled || siblings.index === siblings.total - 1}
            aria-label="Next reply to this message"
            className={iconButton}
            data-testid="chat-sibling-next"
          >
            <ChevronRight size={14} />
          </button>
          {other && (
            <Link
              to={`/chat/${chat.id}/compare?a=${encodeURIComponent(chat.activeBranchId)}&b=${encodeURIComponent(other.branchId)}`}
              title="Compare these replies side by side"
              aria-label="Compare replies"
              className={iconButton}
              data-testid="chat-sibling-compare"
            >
              <Columns2 size={14} />
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

export default ReplyActions;
