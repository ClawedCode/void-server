import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  ArrowUpCircle,
  RefreshCw,
  Copy,
  X,
  Terminal,
  Check,
  Search,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useWebSocket } from '../contexts/WebSocketContext';
import { waitForServer } from '../utils/wait-for-server';
import { startInterval } from '../utils/interval.js';
import { apiFetch } from '../utils/api.js';
import { getOwnerKey } from '../utils/owner.js';
import UpdateProgress from './UpdateProgress';
import { NAV_ITEMS } from '../config/navManifest';
import { buildSidebar } from '../lib/nav';
import { isFeatureOn } from '../lib/featureStore';
import { paletteShortcutLabel } from '../lib/palette';
import { useFeatures } from '../hooks/useFeatures';
import { useNavBadges } from '../hooks/useNavBadges';
import NavIcon from './NavIcon';

// Count or short word beside a nav item (lib/navBadges.js). Collapsed, it shrinks to a dot on the icon.
const NavBadge = ({ value, testId }) => (
  <span
    className="ml-auto min-w-[1.25rem] px-1.5 py-0.5 rounded-full text-xs leading-none text-center bg-accent/20 text-accent"
    data-testid={testId}
  >
    {value}
  </span>
);

const NavBadgeDot = ({ testId, label }) => (
  <span
    className="absolute top-1 right-1 w-2 h-2 rounded-full bg-accent"
    data-testid={testId}
    role="img"
    aria-label={label}
  />
);

// Sidebar icons cycle through the theme's accent colors (see .nav-accent-* in index.css)
const NAV_ACCENT_COUNT = 5;
const navAccent = index => `nav-accent-${index % NAV_ACCENT_COUNT}`;

function Navigation({ sidebarOpen, toggleSidebar, plugins = [], onOpenPalette }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { appInfo, setLogsExpanded } = useWebSocket();
  const [expandedSections, setExpandedSections] = useState({});
  const [isMobile, setIsMobile] = useState(window.innerWidth < 768);
  const [updateInfo, setUpdateInfo] = useState(null);
  const [isUpdating, setIsUpdating] = useState(false);
  const [dockerModal, setDockerModal] = useState({ show: false, command: '' });
  // The self-update run whose progress panel is open: { id } (id null: whichever run is current)
  const [updateRun, setUpdateRun] = useState(null);
  const [copied, setCopied] = useState(false);

  // Handle update action (auto-detects Docker vs native)
  const handleUpdate = useCallback(async () => {
    if (isUpdating) return;
    setIsUpdating(true);
    setLogsExpanded(true); // Expand logs to show update progress

    // Dismiss update available toast first
    toast.dismiss('update-available');
    toast.loading('Updating...', { id: 'update-progress' });

    // Docker: asks Watchtower. Native: starts the safe updater and answers with its run id.
    const res = await apiFetch('/api/version/update', { method: 'POST' }).catch(err => ({
      status: 0,
      json: async () => ({ success: false, error: err.message }),
    }));
    const data = await res.json().catch(() => ({}));

    if (data.success && data.mode === 'native') {
      toast.dismiss('update-progress');
      setUpdateRun({ id: data.id });
      return;
    }

    if (data.success) {
      toast.success('Update started! Server will restart shortly.', {
        id: 'update-progress',
      });
      // Poll /health and reload once the restarted server answers
      waitForServer({ fromVersion: appInfo.version, onReady: () => window.location.reload() });
      return;
    }

    if (res.status === 409) {
      // Another update is already running: show its progress
      toast.dismiss('update-progress');
      toast.error(data.error || 'An update is already running');
      setUpdateRun({ id: data.status?.id ?? null });
      return;
    }

    // Update failed - check if it's a Docker issue
    toast.dismiss('update-progress');

    if (data.error && data.error.includes('Watchtower')) {
      // Docker mode but Watchtower unavailable - show manual command modal
      const command = 'docker compose down && docker compose pull && docker compose up -d';
      setDockerModal({
        show: true,
        command,
        watchtowerError: data.error,
      });
    } else {
      // Other error
      toast.error(`Update failed: ${data.error || 'Unknown error'}`);
    }
    setIsUpdating(false);
  }, [isUpdating, setLogsExpanded, appInfo.version]);

  // An update started elsewhere (another tab, update.sh) or before a reload: show its progress.
  // Checked once the owner is known (the key may arrive after mount, e.g. loopback auto-unlock).
  useEffect(() => {
    const check = () => {
      if (!getOwnerKey()) return;
      apiFetch('/api/version/update/status')
        .then(res => (res.ok ? res.json() : null))
        .then(data => {
          if (!data?.running) return;
          setIsUpdating(true);
          setUpdateRun(current => current ?? { id: data.status?.id ?? null });
        })
        .catch(() => {});
    };
    check();
    window.addEventListener('void:owner-changed', check);
    return () => window.removeEventListener('void:owner-changed', check);
  }, []);

  const closeUpdateProgress = useCallback(() => {
    setUpdateRun(null);
    setIsUpdating(false);
  }, []);

  // Check for updates periodically
  useEffect(() => {
    const checkForUpdate = async () => {
      // Skip if already updating
      if (isUpdating) return;

      const res = await fetch('/api/version/check');
      const data = await res.json();
      if (data.success && data.updateAvailable) {
        setUpdateInfo(data);
        // Show persistent toast notification (only if not already shown)
        toast(
          t => (
            <div className="flex items-center gap-3">
              <ArrowUpCircle className="text-primary flex-shrink-0" size={20} />
              <div className="flex-1">
                <div className="font-medium">Update Available</div>
                <div className="text-sm text-secondary">
                  v{data.currentVersion} → v{data.latestVersion}
                </div>
              </div>
              <button
                onClick={() => {
                  toast.dismiss(t.id);
                  handleUpdate();
                }}
                className="px-3 py-1 bg-[var(--color-primary)] text-background rounded text-sm hover:bg-[var(--color-primary)]/80"
              >
                Update
              </button>
              <button
                onClick={() => toast.dismiss(t.id)}
                className="text-secondary hover:text-text-primary"
              >
                ✕
              </button>
            </div>
          ),
          { duration: Infinity, id: 'update-available' }
        );
      }
    };

    // Check on mount (unless already updating)
    if (!isUpdating) {
      checkForUpdate();
    }

    // Check every 30 minutes
    return startInterval(checkForUpdate, 30 * 60 * 1000);
  }, [handleUpdate, isUpdating]);

  // Copy Docker command to clipboard
  const copyDockerCommand = async () => {
    await navigator.clipboard.writeText(dockerModal.command);
    setCopied(true);
    toast.success('Command copied to clipboard');
    setTimeout(() => setCopied(false), 2000);
  };

  // Core items come from config/navManifest.js; plugin entries merge in, and items of features the
  // owner turned off (Settings › Features) drop out. lib/nav.js builds the model, tested under Node.
  const features = useFeatures();
  const badges = useNavBadges();
  const { entries, footer } = useMemo(
    () =>
      buildSidebar({
        items: NAV_ITEMS,
        plugins,
        isEnabled: id => isFeatureOn(features, id),
        badges,
      }),
    [plugins, features, badges]
  );

  useEffect(() => {
    const handleResize = () => {
      setIsMobile(window.innerWidth < 768);
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Auto-expand sections when on a sub-page
  useEffect(() => {
    const newExpandedSections = {};

    entries.forEach(entry => {
      if (entry.kind !== 'section') return;
      const isChildActive = entry.children.some(
        child => location.pathname === child.path || location.pathname.startsWith(child.path + '/')
      );
      if (isChildActive) {
        newExpandedSections[entry.id] = true;
      }
    });

    setExpandedSections(prev => ({ ...prev, ...newExpandedSections }));
  }, [location.pathname, entries]);

  const toggleSection = id => {
    setExpandedSections(prev => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  const isActive = path => {
    return location.pathname === path;
  };

  const isSectionActive = section =>
    section.children.some(child => location.pathname === child.path);

  const handleNavigation = path => {
    navigate(path);
    // On mobile, close sidebar after navigation
    if (window.innerWidth < 768) {
      toggleSidebar();
    }
  };

  return (
    <>
      {/* Sidebar */}
      <div
        data-testid="nav-sidebar"
        className={`fixed left-0 transition-all duration-300 border-r border-border ${
          isMobile
            ? sidebarOpen
              ? 'translate-x-0 z-50'
              : '-translate-x-full z-40'
            : sidebarOpen
              ? 'translate-x-0'
              : 'translate-x-0'
        }`}
        style={{
          top: isMobile ? '56px' : '0', // Start below header on mobile
          height: isMobile ? 'calc(100% - 56px)' : '100%', // Adjust height on mobile
          width: sidebarOpen ? '250px' : isMobile ? '250px' : '60px',
          backgroundColor: 'var(--color-surface-solid)', // Solid opaque background for sidebar
          borderImage: 'linear-gradient(180deg, var(--fx-gradient)) 1',
        }}
      >
        <div className="flex flex-col h-full">
          {/* Header */}
          <div
            className="p-4 border-b border-border flex items-center justify-between"
            style={{
              display: isMobile ? 'none' : 'flex', // Hide on mobile since we have mobile header
            }}
          >
            <h1
              className={`font-bold flex items-center gap-2 text-primary ${sidebarOpen ? 'text-xl' : 'text-sm'}`}
              style={{
                display: sidebarOpen ? 'flex' : 'none',
              }}
            >
              <span style={{ textShadow: 'none' }}>🐈‍⬛</span>
              <span className="text-neon-gradient">@void:~</span>
              <span className="text-accent animate-terminal-blink">_</span>
            </h1>
            {!sidebarOpen && !isMobile && (
              <button
                onClick={toggleSidebar}
                className="text-primary text-2xl hover:scale-110 transition-transform cursor-pointer"
                style={{ textShadow: 'none' }}
                title="Expand sidebar"
              >
                🐈‍⬛
              </button>
            )}
            {/* Desktop toggle button */}
            {!isMobile && sidebarOpen && (
              <button
                data-testid="nav-sidebar-toggle"
                onClick={toggleSidebar}
                className="p-2 rounded hover:bg-opacity-10 transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center text-text-primary"
              >
                <ChevronLeft size={20} />
              </button>
            )}
          </div>

          {/* Command palette (also Cmd/Ctrl+K) */}
          {onOpenPalette && (
            <div className={`px-4 pt-3 ${isMobile ? 'hidden' : ''}`}>
              <button
                type="button"
                data-testid="nav-command-palette-button"
                onClick={onOpenPalette}
                className="w-full flex items-center gap-2 px-3 py-2 rounded-lg border border-border text-sm text-text-secondary hover:text-text-primary hover:border-primary/50 transition-colors min-h-[40px]"
                style={{ justifyContent: sidebarOpen ? 'flex-start' : 'center' }}
                title={sidebarOpen ? undefined : `Search (${paletteShortcutLabel()})`}
                aria-label="Search pages and actions"
                aria-keyshortcuts="Meta+K Control+K"
              >
                <Search size={16} className="flex-shrink-0" aria-hidden="true" />
                {sidebarOpen && (
                  <>
                    <span>Search…</span>
                    <kbd className="ml-auto text-xs font-mono text-text-tertiary">
                      {paletteShortcutLabel()}
                    </kbd>
                  </>
                )}
              </button>
            </div>
          )}

          {/* Navigation sections */}
          <nav className="flex-1 overflow-y-auto p-4">
            {entries.map(entry =>
              entry.kind === 'divider' ? (
                <div key={entry.id} className="my-3 border-t border-border" />
              ) : (
                <div key={entry.id} className="mb-2">
                  {entry.kind === 'link' ? (
                    // Single item navigation
                    <button
                      data-testid={entry.testId}
                      onClick={() => handleNavigation(entry.path)}
                      className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg transition-colors min-h-[44px] ${
                        isActive(entry.path)
                          ? 'nav-item-active text-primary'
                          : 'nav-item text-text-primary'
                      }${entry.badge !== null && !sidebarOpen ? ' relative' : ''}`}
                      style={{
                        justifyContent: sidebarOpen ? 'flex-start' : 'center',
                      }}
                      title={!sidebarOpen ? entry.label : undefined}
                    >
                      <NavIcon
                        name={entry.icon}
                        size={20}
                        className={`flex-shrink-0 ${navAccent(entry.accent)}`}
                      />
                      {sidebarOpen && <span>{entry.label}</span>}
                      {entry.badge !== null &&
                        (sidebarOpen ? (
                          <NavBadge value={entry.badge} testId={`nav-badge-${entry.id}`} />
                        ) : (
                          <NavBadgeDot
                            testId={`nav-badge-${entry.id}`}
                            label={`${entry.label}: ${entry.badge}`}
                          />
                        ))}
                    </button>
                  ) : (
                    // Collapsible section
                    <>
                      <button
                        data-testid={entry.testId}
                        onClick={() => {
                          if (sidebarOpen) {
                            toggleSection(entry.id);
                          } else if (entry.children.length > 0) {
                            // When collapsed, navigate to first child
                            handleNavigation(entry.children[0].path);
                          }
                        }}
                        className={`w-full flex items-center justify-between px-3 py-2 rounded-lg transition-colors min-h-[44px] ${
                          isSectionActive(entry)
                            ? 'nav-item-active text-primary'
                            : 'nav-item text-text-primary'
                        }${entry.badge !== null && !sidebarOpen ? ' relative' : ''}`}
                        style={{
                          justifyContent: sidebarOpen ? 'space-between' : 'center',
                        }}
                        title={!sidebarOpen ? entry.label : undefined}
                        aria-expanded={
                          sidebarOpen ? Boolean(expandedSections[entry.id]) : undefined
                        }
                      >
                        <div className={`flex items-center ${sidebarOpen ? 'gap-3' : ''}`}>
                          <NavIcon
                            name={entry.icon}
                            size={20}
                            className={`flex-shrink-0 ${navAccent(entry.accent)}`}
                          />
                          {sidebarOpen && <span>{entry.label}</span>}
                        </div>
                        {sidebarOpen && entry.badge !== null && !expandedSections[entry.id] && (
                          <NavBadge value={entry.badge} testId={`nav-badge-${entry.id}`} />
                        )}
                        {!sidebarOpen && entry.badge !== null && (
                          <NavBadgeDot
                            testId={`nav-badge-${entry.id}`}
                            label={`${entry.label}: ${entry.badge}`}
                          />
                        )}
                        {sidebarOpen &&
                          (expandedSections[entry.id] ? (
                            <ChevronDown size={16} />
                          ) : (
                            <ChevronRight size={16} />
                          ))}
                      </button>

                      {/* Children items */}
                      {expandedSections[entry.id] && sidebarOpen && (
                        <div className="ml-4 mt-1">
                          {entry.children.map(child => (
                            <button
                              key={child.id}
                              data-testid={child.testId}
                              onClick={() => handleNavigation(child.path)}
                              className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg transition-colors text-sm min-h-[44px] ${
                                isActive(child.path)
                                  ? 'nav-item-active text-primary'
                                  : 'nav-item text-secondary'
                              }`}
                            >
                              <NavIcon name={child.icon} size={16} />
                              <span>{child.label}</span>
                              {child.badge !== null && (
                                <NavBadge value={child.badge} testId={`nav-badge-${child.id}`} />
                              )}
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )
            )}
          </nav>

          {/* Footer */}
          <div className="p-4 border-t border-border text-sm text-secondary">
            <div
              className={`flex items-center ${sidebarOpen ? 'justify-between' : 'justify-center'}`}
            >
              {sidebarOpen && (
                <div className="flex items-center gap-2">
                  <span>v{appInfo.version || '...'}</span>
                  {updateInfo && (
                    <button
                      onClick={handleUpdate}
                      className="flex items-center gap-1 text-xs px-2 py-1 rounded bg-primary/20 text-primary hover:bg-primary/30 transition-colors"
                      title={`Update to v${updateInfo.latestVersion}`}
                      disabled={isUpdating}
                    >
                      {isUpdating ? (
                        <RefreshCw size={12} className="animate-spin" />
                      ) : (
                        <ArrowUpCircle size={12} />
                      )}
                      <span>v{updateInfo.latestVersion}</span>
                    </button>
                  )}
                </div>
              )}
              {footer.map(entry => (
                <button
                  key={entry.id}
                  data-testid={entry.testId}
                  onClick={() => handleNavigation(entry.path)}
                  className={`p-2 rounded-lg transition-colors hover:bg-opacity-10 min-w-[44px] min-h-[44px] flex items-center justify-center bg-transparent ${isActive(entry.path) ? 'text-primary' : 'text-text-primary'}${entry.badge !== null ? ' relative' : ''}`}
                  title={entry.label}
                >
                  <NavIcon name={entry.icon} size={18} />
                  {entry.badge !== null && (
                    <NavBadgeDot
                      testId={`nav-badge-${entry.id}`}
                      label={`${entry.label}: ${entry.badge}`}
                    />
                  )}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Overlay for mobile */}
      {sidebarOpen && isMobile && (
        <div
          data-testid="nav-mobile-overlay"
          className="fixed inset-0 bg-black/50 z-40 md:hidden"
          onClick={toggleSidebar}
          style={{
            top: '56px', // Start below mobile header
          }}
        />
      )}

      {updateRun && <UpdateProgress runId={updateRun.id} onClose={closeUpdateProgress} />}

      {/* Docker Update Modal */}
      {dockerModal.show && (
        <div
          className="fixed inset-0 bg-black/70 z-[100] flex items-center justify-center p-4"
          onClick={() => setDockerModal({ show: false, command: '' })}
        >
          <div
            className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-lg w-full max-w-lg shadow-2xl"
            onClick={e => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between p-4 border-b border-[var(--color-border)]">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-lg bg-info/10 text-info">
                  <Terminal size={20} />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-[var(--color-text-primary)]">
                    Docker Update Required
                  </h2>
                  <p className="text-xs text-[var(--color-text-secondary)]">
                    Run this command on your host machine
                  </p>
                </div>
              </div>
              <button
                onClick={() => setDockerModal({ show: false, command: '' })}
                className="p-2 text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] transition-colors"
              >
                <X size={20} />
              </button>
            </div>

            {/* Modal Content */}
            <div className="p-4 space-y-4">
              {dockerModal.watchtowerError && (
                <div className="p-3 bg-warning/10 border border-warning/30 rounded-lg">
                  <p className="text-sm text-warning">
                    <strong>Automatic update unavailable:</strong> {dockerModal.watchtowerError}
                  </p>
                  <p className="text-xs text-warning/70 mt-1">
                    Tip: Enable Watchtower in docker-compose.yml for automatic updates.
                  </p>
                </div>
              )}

              <p className="text-sm text-[var(--color-text-secondary)]">
                Run the following command on your host machine to update:
              </p>

              {/* Command Box */}
              <div className="relative">
                <pre className="bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg p-4 pr-12 font-mono text-sm text-[var(--color-text-primary)] overflow-x-auto whitespace-pre-wrap break-all">
                  {dockerModal.command}
                </pre>
                <button
                  onClick={copyDockerCommand}
                  className={`absolute top-2 right-2 p-2 rounded transition-colors ${
                    copied
                      ? 'bg-success/20 text-success'
                      : 'bg-[var(--color-surface)] hover:bg-[var(--color-border)] text-[var(--color-text-secondary)]'
                  }`}
                  title="Copy to clipboard"
                >
                  {copied ? <Check size={16} /> : <Copy size={16} />}
                </button>
              </div>

              <p className="text-xs text-[var(--color-text-tertiary)]">
                This will stop the container, pull the latest image, and restart with the new
                version.
              </p>
            </div>

            {/* Modal Footer */}
            <div className="p-4 border-t border-[var(--color-border)] flex justify-end gap-3">
              <button
                onClick={() => setDockerModal({ show: false, command: '' })}
                className="btn btn-secondary text-sm"
              >
                Close
              </button>
              <button
                onClick={copyDockerCommand}
                className="btn btn-primary text-sm flex items-center gap-2"
              >
                {copied ? <Check size={14} /> : <Copy size={14} />}
                {copied ? 'Copied!' : 'Copy Command'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default Navigation;
