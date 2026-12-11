import React, { Fragment, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Modal } from '../components/ui';
import { NAV_ITEMS } from '../config/navManifest';
import { navShortcuts } from '../lib/nav';
import { isFeatureOn } from '../lib/featureStore';
import { useFeatures } from '../hooks/useFeatures';
import { formatShortcut, groupByScope, shortcuts } from './registry';
import { useShortcutList } from './useShortcut';

const MAC = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform || '');

// Listed for reference; Layout and the kit's overlays handle these keys themselves.
const REFERENCE = [
  { keys: 'mod+k', description: 'Open the command palette' },
  { keys: 'Escape', description: 'Close the open dialog or panel' },
];

const Keys = ({ spec, mac }) =>
  formatShortcut(spec, { mac }).map((label, index) => (
    <Fragment key={index}>
      {index > 0 && <span className="text-xs text-text-tertiary mx-1">then</span>}
      <kbd className="px-1.5 py-0.5 rounded border border-border bg-surface text-xs font-mono text-text-primary">
        {label}
      </kbd>
    </Fragment>
  ));

/**
 * Global keyboard shortcuts: one keydown listener for the registry, `?` for the help overlay,
 * `g <letter>` to go to a page (letters from the nav manifest, features that are on only), and
 * reference entries for Cmd/Ctrl+K and Escape. Mounted once by Layout.
 */
function ShortcutsLayer() {
  const navigate = useNavigate();
  const features = useFeatures();
  const [helpOpen, setHelpOpen] = useState(false);
  const entries = useShortcutList();

  useEffect(() => {
    const onKeyDown = event => shortcuts.handleKeyDown(event);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    const offs = [
      shortcuts.register({
        keys: '?',
        description: 'Show keyboard shortcuts',
        handler: () => setHelpOpen(open => !open),
      }),
      ...REFERENCE.map(entry => shortcuts.register(entry)),
    ];
    return () => offs.forEach(off => off());
  }, []);

  const targets = useMemo(
    () => navShortcuts(NAV_ITEMS, id => isFeatureOn(features, id)),
    [features]
  );
  useEffect(() => {
    const offs = targets.map(target =>
      shortcuts.register({
        keys: target.keys,
        description: `Go to ${target.label}`,
        scope: 'Go to',
        handler: () => navigate(target.path),
      })
    );
    return () => offs.forEach(off => off());
  }, [targets, navigate]);

  const groups = groupByScope(entries);

  return (
    <Modal
      open={helpOpen}
      onClose={() => setHelpOpen(false)}
      title="Keyboard shortcuts"
      description="Shortcuts are off while you type in a text field."
      size="lg"
      testId="shortcuts-help"
    >
      <div className="grid gap-6 sm:grid-cols-2">
        {groups.map(group => (
          <section key={group.scope} aria-label={group.scope}>
            <h3 className="text-xs uppercase tracking-wide text-text-tertiary mb-2">
              {group.scope}
            </h3>
            <dl className="space-y-1.5">
              {group.shortcuts.map(entry => (
                <div
                  key={entry.keys}
                  className="flex items-center justify-between gap-3 text-sm"
                  data-testid={`shortcut-${entry.keys.replace(/\s+/g, '-')}`}
                >
                  <dt className="text-text-secondary">{entry.description}</dt>
                  <dd className="flex items-center flex-shrink-0">
                    <Keys spec={entry.keys} mac={MAC} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}

export default ShortcutsLayer;
