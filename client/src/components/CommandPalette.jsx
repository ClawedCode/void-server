import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, CornerDownLeft } from 'lucide-react';
import { Modal } from './ui';
import { nextOptionIndex } from './ui/keyNav';
import NavIcon from './NavIcon';
import { NAV_ITEMS } from '../config/navManifest';
import { paletteEntries } from '../lib/nav';
import { paletteResults, runEntry } from '../lib/palette';
import { readRecents, pushRecent } from '../lib/recents';
import { isFeatureOn } from '../lib/featureStore';
import { useFeatures } from '../hooks/useFeatures';

// Consecutive rows that share a group heading (no headings while searching)
const groupRows = rows =>
  rows.reduce((groups, row, index) => {
    const last = groups[groups.length - 1];
    if (last && last.name === row.group) last.rows.push({ ...row, index });
    else groups.push({ name: row.group, rows: [{ ...row, index }] });
    return groups;
  }, []);

/**
 * Command palette: jump to any page, sub-page or plugin action. Opens with Cmd/Ctrl+K (Layout) or
 * the sidebar's search button. Built on the kit's Modal (focus trap, Escape, focus restore) with a
 * combobox input that owns an ARIA listbox: Up/Down move, Enter opens, Escape closes. Entries come
 * from the nav manifest and plugins (lib/nav.js); items of features that are off are left out.
 * Recently opened entries are kept by id in localStorage and listed first.
 */
function CommandPalette({ open, onClose, plugins = [] }) {
  const navigate = useNavigate();
  const features = useFeatures();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [recentIds, setRecentIds] = useState([]);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const baseId = useId();
  const listId = `${baseId}-list`;
  const optionId = index => `${baseId}-option-${index}`;

  const entries = useMemo(
    () => paletteEntries({ items: NAV_ITEMS, plugins, isEnabled: id => isFeatureOn(features, id) }),
    [plugins, features]
  );
  const rows = useMemo(
    () => paletteResults({ query, entries, recentIds }),
    [query, entries, recentIds]
  );
  const groups = useMemo(() => groupRows(rows), [rows]);

  // Fresh state each time it opens
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActive(0);
    setRecentIds(readRecents(window.localStorage));
  }, [open]);

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${active}"]`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [active, rows]);

  const changeQuery = value => {
    setQuery(value);
    setActive(0);
  };

  const choose = index => {
    const row = rows[index];
    if (!row) return;
    setRecentIds(pushRecent(window.localStorage, row.entry.id));
    onClose();
    runEntry(row.entry, {
      navigate,
      dispatch: (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail })),
    });
  };

  const onKeyDown = event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = nextOptionIndex(event.key, active, rows.length);
      if (next !== null) setActive(next);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(active);
    }
  };

  const activeRow = rows[active];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Go to"
      description="Pages, settings and plugin actions. Up and down to move, Enter to open, Escape to close."
      size="lg"
      initialFocusRef={inputRef}
      testId="command-palette"
    >
      <div className="relative mb-3">
        <Search
          size={16}
          className="absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary pointer-events-none"
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeRow ? optionId(active) : undefined}
          aria-label="Search pages and actions"
          className="form-input w-full !pl-9"
          placeholder="Search pages, settings, plugin actions…"
          value={query}
          onChange={e => changeQuery(e.target.value)}
          onKeyDown={onKeyDown}
          autoComplete="off"
          spellCheck="false"
          data-testid="command-palette-input"
        />
      </div>

      <div role="status" aria-live="polite" className="sr-only">
        {query.trim()
          ? `${rows.length} result${rows.length === 1 ? '' : 's'}`
          : `${rows.length} pages and actions`}
      </div>

      {rows.length === 0 ? (
        <p
          className="text-sm text-text-secondary py-6 text-center"
          data-testid="command-palette-empty"
        >
          No pages or actions match “{query.trim()}”.
        </p>
      ) : (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label="Results"
          className="max-h-[50vh] overflow-y-auto -mx-1"
          data-testid="command-palette-list"
        >
          {groups.map(group => {
            const options = group.rows.map(({ entry, index }) => {
              const selected = index === active;
              return (
                <li
                  key={`${group.name || 'results'}-${entry.id}`}
                  id={optionId(index)}
                  role="option"
                  aria-selected={selected}
                  data-index={index}
                  data-testid={`command-palette-option-${entry.id}`}
                  onMouseMove={() => !selected && setActive(index)}
                  onClick={() => choose(index)}
                  className={`flex items-center gap-3 px-3 py-2 mx-1 rounded-lg cursor-pointer text-sm ${
                    selected ? 'bg-primary/15 text-primary' : 'text-text-primary'
                  }`}
                >
                  <NavIcon
                    name={entry.icon}
                    size={16}
                    className="flex-shrink-0"
                    aria-hidden="true"
                  />
                  <span className="truncate">{entry.label}</span>
                  {entry.parent && (
                    <span className="text-xs text-text-tertiary truncate">{entry.parent}</span>
                  )}
                  {entry.kind === 'action' && (
                    <span className="text-xs px-1.5 py-0.5 rounded bg-accent/15 text-accent">
                      Action
                    </span>
                  )}
                  {selected && (
                    <CornerDownLeft
                      size={14}
                      className="ml-auto text-text-tertiary"
                      aria-hidden="true"
                    />
                  )}
                </li>
              );
            });
            if (!group.name) return options;
            const headingId = `${baseId}-group-${group.name}`;
            return (
              <li key={group.name} role="presentation">
                <div
                  id={headingId}
                  className="px-3 pt-2 pb-1 text-xs uppercase tracking-wide text-text-tertiary"
                >
                  {group.name}
                </div>
                <ul role="group" aria-labelledby={headingId}>
                  {options}
                </ul>
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}

export default CommandPalette;
