import { useEffect, useRef } from 'react';

// Shared behaviour for Modal and MobileDrawer while they are open: focus moves into the panel and
// is trapped there (Tab / Shift+Tab cycle), Escape closes the topmost overlay only (unless
// closeOnEscape is false), page scroll is locked, and focus returns to the element that had it when
// the overlay closes.

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(',');

export const getFocusable = container =>
  [...container.querySelectorAll(FOCUSABLE)].filter(
    el => !el.closest('[inert]') && el.getClientRects().length > 0
  );

// Open overlays, innermost last. Escape and the focus trap act for the innermost one only.
const layers = [];
let savedOverflow = '';

export const useOverlay = (
  open,
  { containerRef, onClose, initialFocusRef, closeOnEscape = true }
) => {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return undefined;
    const container = containerRef.current;
    if (!container) return undefined;
    const previous = document.activeElement;
    const layer = {};
    layers.push(layer);
    if (layers.length === 1) {
      savedOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }

    const target = initialFocusRef?.current || getFocusable(container)[0] || container;
    target.focus({ preventScroll: true });

    const onKeyDown = event => {
      if (layers[layers.length - 1] !== layer) return;
      if (event.key === 'Escape') {
        if (!closeOnEscape) return;
        event.stopPropagation();
        onCloseRef.current?.();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = getFocusable(container);
      if (!items.length) {
        event.preventDefault();
        container.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const inside = container.contains(document.activeElement);
      if (event.shiftKey && (!inside || document.activeElement === first)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (!inside || document.activeElement === last)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      layers.splice(layers.indexOf(layer), 1);
      if (!layers.length) document.body.style.overflow = savedOverflow;
      if (previous?.focus && document.contains(previous)) previous.focus({ preventScroll: true });
    };
  }, [open, containerRef, initialFocusRef, closeOnEscape]);
};
