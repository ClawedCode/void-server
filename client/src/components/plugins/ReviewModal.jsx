import { useId, useRef, useState } from 'react';
import { PenLine, Star } from 'lucide-react';
import { Modal, Spinner } from '../ui';
import { pluginTitle } from '../../lib/pluginDirectory.js';

const MAX_TEXT = 2000;

// Write (or replace) the owner's review of a plugin. It is signed with the owner's wallet and served to
// peers, so it says who wrote it; a new review replaces the earlier one everywhere.
const ReviewModal = ({ plugin, previous, defaultVersion, saving, onClose, onSubmit }) => {
  const [rating, setRating] = useState(previous?.rating || 0);
  const [version, setVersion] = useState(previous?.version || defaultVersion || '');
  const [text, setText] = useState(previous?.text || '');
  const versionId = useId();
  const textId = useId();
  const textRef = useRef(null);
  const ready = rating >= 1 && version.trim() && text.trim();

  return (
    <Modal
      open
      onClose={onClose}
      title={`${previous ? 'Replace your review of' : 'Review'} ${pluginTitle(plugin)}`}
      description="Signed with your wallet and shared with peers that pull from you. A later review replaces this one; a retraction withdraws it."
      icon={<PenLine className="w-5 h-5" />}
      initialFocusRef={textRef}
      testId="review-modal"
      footer={
        <>
          <button onClick={onClose} className="btn btn-secondary touch-target">
            Cancel
          </button>
          <button
            onClick={() => onSubmit({ rating, version: version.trim(), text: text.trim() })}
            disabled={!ready || saving}
            className="btn btn-primary flex items-center gap-2 touch-target disabled:opacity-50"
          >
            {saving && <Spinner size={16} inline />}
            Sign review
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <fieldset>
          <legend className="form-label">Rating</legend>
          <div className="flex gap-1" role="radiogroup" aria-label="Rating">
            {[1, 2, 3, 4, 5].map(n => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={rating === n}
                aria-label={`${n} of 5`}
                onClick={() => setRating(n)}
                className="touch-target flex items-center justify-center rounded hover:bg-surface"
              >
                <Star
                  className={`w-6 h-6 ${n <= rating ? 'text-warning fill-current' : 'text-text-tertiary'}`}
                />
              </button>
            ))}
          </div>
        </fieldset>
        <div className="form-group">
          <label htmlFor={versionId} className="form-label">
            Version you used
          </label>
          <input
            id={versionId}
            value={version}
            onChange={e => setVersion(e.target.value)}
            placeholder="1.0.0"
            className="form-input"
          />
        </div>
        <div className="form-group">
          <label htmlFor={textId} className="form-label">
            What you used it for and how it went
          </label>
          <textarea
            id={textId}
            ref={textRef}
            value={text}
            maxLength={MAX_TEXT}
            onChange={e => setText(e.target.value)}
            rows={5}
            className="form-input"
          />
          <p className="text-xs text-text-tertiary mt-1">
            {text.length}/{MAX_TEXT}
          </p>
        </div>
      </div>
    </Modal>
  );
};

export default ReviewModal;
