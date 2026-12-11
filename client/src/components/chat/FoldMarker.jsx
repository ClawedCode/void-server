import React, { useState } from 'react';
import { FoldVertical, ChevronDown, ChevronRight } from 'lucide-react';

// Subtle divider shown after the last folded message: the messages above it reach the model only as
// the recollection, which can be opened here.
const FoldMarker = ({ fold }) => {
  const [open, setOpen] = useState(false);
  if (!fold) return null;

  return (
    <div className="my-2" data-testid="chat-fold-marker">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center gap-2 text-xs text-text-tertiary hover:text-text-secondary"
        data-testid="chat-fold-toggle"
        aria-expanded={open}
      >
        <span className="flex-1 border-t border-dashed border-border" />
        <FoldVertical size={12} />
        <span>Earlier messages summarised ({fold.foldedCount})</span>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span className="flex-1 border-t border-dashed border-border" />
      </button>
      {open && (
        <div
          className="mt-2 p-3 rounded-lg border border-border bg-background/50 text-sm text-text-secondary"
          data-testid="chat-fold-recollection"
        >
          <p className="text-xs text-text-tertiary mb-1">
            Recollection sent to the model in place of the {fold.foldedCount} messages above
          </p>
          <p className="whitespace-pre-wrap">{fold.recollection}</p>
        </div>
      )}
    </div>
  );
};

export default FoldMarker;
