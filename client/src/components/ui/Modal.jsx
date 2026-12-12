import React, { useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useOverlay } from './useOverlay';

// Narrowest to widest: sm, narrow, md, lg, wide, xl.
const SIZES = {
  sm: 'max-w-sm',
  narrow: 'max-w-md',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
  wide: 'max-w-3xl',
  xl: 'max-w-4xl',
};

// Accessible dialog: focus trap, Escape and backdrop close, focus restore, scroll lock.
// closeOnEscape={false} leaves Escape to the content (e.g. a terminal).
function Modal({
  open,
  onClose,
  title,
  description,
  icon,
  children,
  footer,
  size = 'md',
  initialFocusRef,
  closeOnBackdrop = true,
  closeOnEscape = true,
  ariaLabel,
  closeLabel = 'Close',
  closeTestId,
  className = '',
  testId = 'modal',
}) {
  const panelRef = useRef(null);
  const titleId = useId();
  const descriptionId = useId();
  useOverlay(open, { containerRef: panelRef, onClose, initialFocusRef, closeOnEscape });

  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-background/75 backdrop-blur-sm"
        aria-hidden="true"
        onClick={closeOnBackdrop ? onClose : undefined}
        data-testid={`${testId}-backdrop`}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={title ? undefined : ariaLabel}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        className={`relative w-full ${SIZES[size] || SIZES.md} max-h-[90vh] flex flex-col rounded-lg border border-border bg-surface-solid shadow-xl outline-none ${className}`}
        data-testid={testId}
      >
        {(title || onClose) && (
          <div className="flex items-start justify-between gap-3 p-4 border-b border-border">
            <div className="flex items-center gap-3 min-w-0">
              {icon && <div className="flex-shrink-0">{icon}</div>}
              <div className="min-w-0">
                {title && (
                  <h2 id={titleId} className="text-lg font-semibold text-text-primary">
                    {title}
                  </h2>
                )}
                {description && (
                  <p id={descriptionId} className="text-sm text-text-secondary mt-1">
                    {description}
                  </p>
                )}
              </div>
            </div>
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded text-text-secondary hover:text-text-primary hover:bg-surface-raised"
                aria-label={closeLabel}
                title={closeLabel}
                data-testid={closeTestId ?? `${testId}-close`}
              >
                <X size={18} aria-hidden="true" />
              </button>
            )}
          </div>
        )}
        <div className="flex-1 overflow-y-auto p-4">{children}</div>
        {footer && (
          <div className="flex flex-wrap justify-end gap-2 p-4 border-t border-border">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}

export default Modal;
