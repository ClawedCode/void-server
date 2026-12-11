import { useEffect, useRef, useState } from 'react';
import { nextOptionIndex, typeaheadIndex } from './keyNav';

// Keyboard and open/close state shared by CustomSelect and MultiSelect (select-only combobox
// pattern: focus stays on the trigger, the active option is announced via aria-activedescendant).
//   closed: ArrowDown/ArrowUp/Enter/Space open; typing opens at the first matching option
//   open:   ArrowUp/Down, Home/End move; Enter/Space choose; Escape/Tab close; typing jumps
export const useListbox = ({ options, selectedIndex, onChoose, closeOnChoose, disabled }) => {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const rootRef = useRef(null);
  const listRef = useRef(null);
  const typed = useRef({ text: '', at: 0 });
  const isDisabled = i => Boolean(options[i]?.disabled);

  const openAt = index => {
    const start =
      index >= 0 && !isDisabled(index)
        ? index
        : nextOptionIndex('Home', -1, options.length, { isDisabled });
    setActive(start ?? -1);
    setOpen(true);
  };
  const close = () => setOpen(false);
  const toggle = () => (open ? close() : openAt(selectedIndex));
  const choose = index => {
    if (index < 0 || index >= options.length || isDisabled(index)) return;
    onChoose(index);
    if (closeOnChoose) close();
  };

  const typeahead = key => {
    const now = Date.now();
    const text = now - typed.current.at < 600 ? typed.current.text + key : key;
    typed.current = { text, at: now };
    const from = text.length > 1 ? active - 1 : active;
    return typeaheadIndex(
      options.map(o => o.label),
      text,
      from
    );
  };

  const onKeyDown = event => {
    if (disabled) return;
    const { key } = event;
    if (!open) {
      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ') {
        event.preventDefault();
        openAt(selectedIndex);
      } else if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const match = typeahead(key);
        if (match !== null) openAt(match);
      }
      return;
    }
    const next = nextOptionIndex(key, active, options.length, { isDisabled });
    if (next !== null) {
      event.preventDefault();
      setActive(next);
    } else if (key === 'Enter' || (key === ' ' && !typed.current.text.trim())) {
      event.preventDefault();
      choose(active);
    } else if (key === 'Escape') {
      event.preventDefault();
      event.stopPropagation(); // don't also close an enclosing Modal
      close();
    } else if (key === 'Tab') {
      close();
    } else if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const match = typeahead(key);
      if (match !== null) setActive(match);
    }
  };

  // Close on outside pointer; keep the active option scrolled into view
  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = event => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  useEffect(() => {
    if (open && active >= 0) {
      listRef.current
        ?.querySelector(`[data-index="${active}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    }
  }, [open, active]);

  return { open, active, setActive, rootRef, listRef, toggle, choose, onKeyDown };
};
