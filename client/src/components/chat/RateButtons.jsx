import React from 'react';
import { ThumbsUp, ThumbsDown } from 'lucide-react';

const OPTIONS = [
  { value: 'up', icon: ThumbsUp, label: 'Useful reply', active: 'text-success' },
  { value: 'down', icon: ThumbsDown, label: 'Missed the point', active: 'text-error' },
];

/**
 * Rate an AI reply: useful or a miss; clicking the active rating takes it back. Ratings are counted per model in
 * Settings > AI > Quality.
 */
function RateButtons({ messageId, rating, onRate, disabled }) {
  return (
    <div className="flex items-center gap-1 mt-1" data-testid={`chat-rate-${messageId}`}>
      {OPTIONS.map(({ value, icon, label, active }) => {
        const on = rating === value;
        const Icon = icon;
        return (
          <button
            key={value}
            type="button"
            onClick={() => onRate(messageId, on ? 'none' : value)}
            disabled={disabled}
            aria-pressed={on}
            aria-label={label}
            title={on ? `${label} (click to take back)` : label}
            data-testid={`chat-rate-${value}`}
            className={`touch-target p-1 rounded transition-colors disabled:opacity-30 ${
              on
                ? active
                : 'text-text-tertiary opacity-60 hover:opacity-100 hover:text-text-primary'
            }`}
          >
            <Icon size={14} />
          </button>
        );
      })}
    </div>
  );
}

export default RateButtons;
