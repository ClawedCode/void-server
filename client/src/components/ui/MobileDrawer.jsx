import React, { useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useOverlay } from './useOverlay';

// Slide-in panel for small screens. Stays mounted (inert while closed) so it can animate in and
// out; while open it behaves like a Modal (focus trap, Escape, focus restore, scroll lock).
function MobileDrawer({
  open,
  onClose,
  title,
  side = 'left',
  children,
  className = '',
  testId = 'mobile-drawer',
}) {
  const panelRef = useRef(null);
  const titleId = useId();
  useOverlay(open, { containerRef: panelRef, onClose });

  const right = side === 'right';
  const hidden = right ? 'translate-x-full' : '-translate-x-full';

  return createPortal(
    <div
      className={`fixed inset-0 z-[150] ${open ? '' : 'pointer-events-none'}`}
      inert={!open}
      data-testid={`${testId}-root`}
    >
      <div
        className={`absolute inset-0 bg-background/70 transition-opacity duration-200 ${open ? 'opacity-100' : 'opacity-0'}`}
        aria-hidden="true"
        onClick={onClose}
        data-testid={`${testId}-backdrop`}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        tabIndex={-1}
        className={`absolute top-0 bottom-0 ${right ? 'right-0 border-l' : 'left-0 border-r'} w-80 max-w-[85vw] flex flex-col bg-surface-solid border-border shadow-xl outline-none transition-transform duration-200 ${open ? 'translate-x-0' : hidden} ${className}`}
        data-testid={testId}
      >
        <div className="flex items-center justify-between gap-2 p-4 border-b border-border">
          <h2 id={titleId} className="font-semibold text-text-primary truncate">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded text-text-secondary hover:text-text-primary hover:bg-surface-raised min-w-[44px] min-h-[44px] flex items-center justify-center"
            aria-label="Close"
            data-testid={`${testId}-close`}
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-4">{children}</div>
      </div>
    </div>,
    document.body
  );
}

export default MobileDrawer;
