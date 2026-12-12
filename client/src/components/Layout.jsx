import React, { useState, useEffect, useCallback, Suspense } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { PowerOff } from 'lucide-react';
import Navigation from './Navigation';
import MobileHeader from './MobileHeader';
import ServerLogsViewer from './ServerLogsViewer';
import OwnerGate from './OwnerGate';
import NotificationBell from './notifications/NotificationBell';
import CommandPalette from './CommandPalette';
import MemoryInboxNavBadge from './memories/MemoryInboxNavBadge';
import { WebSocketProvider } from '../contexts/WebSocketContext';
import { EmptyState, ErrorBoundary, Spinner } from './ui';
import { NAV_ITEMS } from '../config/navManifest';
import { featureForPath } from '../lib/nav';
import { featureStore, isFeatureOn } from '../lib/featureStore';
import { isPaletteShortcut } from '../lib/palette';
import { useFeatures } from '../hooks/useFeatures';
import { local } from '../utils/storage';
import { apiJson } from '../utils/api';
import ShortcutsLayer from '../shortcuts/ShortcutsLayer';

// Shown in place of a page whose optional feature is turned off (Settings › Features).
const FeatureOff = ({ feature }) => (
  <EmptyState
    icon={PowerOff}
    title={`${feature?.label || 'This feature'} is turned off`}
    hint="Its page, jobs and API are switched off; its data is kept. Turn it back on in Settings › Features."
    action={
      <Link
        to="/settings/features"
        className="btn btn-primary"
        data-testid="feature-off-settings-link"
      >
        Open Settings › Features
      </Link>
    }
    testId="feature-off"
  />
);

const Layout = () => {
  const { pathname } = useLocation();
  const [plugins, setPlugins] = useState([]);
  const [isMobile, setIsMobile] = useState(window.innerWidth < 768);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const features = useFeatures();

  // Optional-feature states for the sidebar, palette and page guard; reloaded after the owner signs in
  useEffect(() => {
    featureStore.load();
    const reload = () => featureStore.load();
    window.addEventListener('void:owner-changed', reload);
    return () => window.removeEventListener('void:owner-changed', reload);
  }, []);

  // Cmd/Ctrl+K toggles the command palette from anywhere
  useEffect(() => {
    const onKeyDown = event => {
      if (!isPaletteShortcut(event)) return;
      event.preventDefault();
      setPaletteOpen(open => !open);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const openPalette = useCallback(() => setPaletteOpen(true), []);
  const closePalette = useCallback(() => setPaletteOpen(false), []);

  // Controls for the mobile top bar (MobileHeader `headerActions`), e.g. a notification bell; on
  // desktop the same control keeps its own place in the content area.
  const mobileHeaderActions = isMobile ? <NotificationBell /> : null;

  const pageFeature = featureForPath(NAV_ITEMS, pathname);
  const pageFeatureOff = pageFeature && !isFeatureOn(features, pageFeature);

  // Sidebar open state - persisted in localStorage (its key predates utils/storage, hence raw)
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    if (window.innerWidth < 768) return false; // Always collapsed on mobile
    const savedState = local.raw.get('sidebarOpen');
    return savedState === null ? true : savedState === 'true'; // Default to open on desktop
  });

  useEffect(() => {
    apiJson('/api/plugins')
      .then(data => {
        // API returns { installed, available, loadedPlugins }
        // Navigation needs loadedPlugins (runtime state with mountPath/navConfig)
        const loadedPlugins = (data.loadedPlugins || []).filter(p => p.mountPath);
        setPlugins(loadedPlugins);
      })
      .catch(err => console.error('Failed to fetch plugins:', err));
  }, []);

  useEffect(() => {
    const handleResize = () => {
      setIsMobile(window.innerWidth < 768);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Persist sidebar state (desktop only)
  useEffect(() => {
    if (!isMobile) {
      local.raw.set('sidebarOpen', sidebarOpen.toString());
    }
  }, [sidebarOpen, isMobile]);

  const toggleSidebar = useCallback(() => {
    setSidebarOpen(prev => !prev);
  }, []);

  return (
    <WebSocketProvider>
      <div className="flex h-screen overflow-hidden text-[var(--color-text-primary)]">
        <Toaster
          position="top-right"
          containerStyle={{ top: 60 }} // below the header bell and the mobile header
          toastOptions={{
            style: {
              background: 'var(--color-surface-solid)',
              color: 'var(--color-text-primary)',
              border: '1px solid var(--color-border)',
              borderLeft: '3px solid var(--color-secondary)',
              borderRadius: '0.25rem',
              fontFamily: 'var(--font-mono)',
              boxShadow: '0 0 24px color-mix(in srgb, var(--color-highlight) 20%, transparent)',
            },
            success: {
              iconTheme: { primary: 'var(--color-success)', secondary: 'var(--color-on-primary)' },
            },
            error: {
              iconTheme: { primary: 'var(--color-error)', secondary: 'var(--color-background)' },
            },
          }}
        />
        <OwnerGate />

        {/* Mobile Header */}
        <MobileHeader
          sidebarOpen={sidebarOpen}
          toggleSidebar={toggleSidebar}
          onOpenPalette={openPalette}
          headerActions={mobileHeaderActions}
        />

        {/* Navigation Sidebar */}
        <Navigation
          sidebarOpen={sidebarOpen}
          toggleSidebar={toggleSidebar}
          plugins={plugins}
          onOpenPalette={openPalette}
        />

        <CommandPalette open={paletteOpen} onClose={closePalette} plugins={plugins} />
        <ShortcutsLayer />
        <MemoryInboxNavBadge />

        {/* Main Content Area */}
        <div
          className="flex-1 flex flex-col overflow-hidden transition-all duration-300"
          style={{
            marginLeft: isMobile ? '0' : sidebarOpen ? '250px' : '60px',
            marginTop: isMobile ? '56px' : '0',
            paddingBottom: '48px', // Space for ServerLogsViewer footer
          }}
        >
          {/* On mobile the bell sits in the top bar instead (mobileHeaderActions) */}
          {!isMobile && (
            <header className="flex items-center justify-end px-6 pt-2" data-testid="layout-header">
              <NotificationBell />
            </header>
          )}
          <main className="flex-1 overflow-y-auto p-2 md:p-6">
            {/* A page that fails to render or download shows a fallback here; the sidebar keeps
                working and navigating to another path clears the error. */}
            <ErrorBoundary resetKeys={[pathname]}>
              <Suspense fallback={<Spinner center label="Loading page" />}>
                {pageFeatureOff ? (
                  <FeatureOff feature={features.features.find(f => f.id === pageFeature)} />
                ) : (
                  <Outlet context={{ plugins, setPlugins }} />
                )}
              </Suspense>
            </ErrorBoundary>
          </main>
        </div>

        {/* Fixed Footer with Server Logs */}
        <ServerLogsViewer sidebarOpen={sidebarOpen} />
      </div>
    </WebSocketProvider>
  );
};

export default Layout;
