import React, { useState, useEffect, useCallback, Suspense } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import Navigation from './Navigation';
import MobileHeader from './MobileHeader';
import ServerLogsViewer from './ServerLogsViewer';
import OwnerGate from './OwnerGate';
import NotificationBell from './notifications/NotificationBell';
import { WebSocketProvider } from '../contexts/WebSocketContext';
import { ErrorBoundary, Spinner } from './ui';

const Layout = () => {
  const { pathname } = useLocation();
  const [plugins, setPlugins] = useState([]);
  const [isMobile, setIsMobile] = useState(window.innerWidth < 768);

  // Sidebar open state - persisted in localStorage
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    if (window.innerWidth < 768) return false; // Always collapsed on mobile
    const savedState = localStorage.getItem('sidebarOpen');
    return savedState === null ? true : savedState === 'true'; // Default to open on desktop
  });

  useEffect(() => {
    fetch('/api/plugins')
      .then(res => res.json())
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

  // Persist sidebar state to localStorage (desktop only)
  useEffect(() => {
    if (!isMobile) {
      localStorage.setItem('sidebarOpen', sidebarOpen.toString());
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
        <MobileHeader sidebarOpen={sidebarOpen} toggleSidebar={toggleSidebar} />

        {/* Navigation Sidebar */}
        <Navigation sidebarOpen={sidebarOpen} toggleSidebar={toggleSidebar} plugins={plugins} />

        {/* Main Content Area */}
        <div
          className="flex-1 flex flex-col overflow-hidden transition-all duration-300"
          style={{
            marginLeft: isMobile ? '0' : sidebarOpen ? '250px' : '60px',
            marginTop: isMobile ? '56px' : '0',
            paddingBottom: '48px', // Space for ServerLogsViewer footer
          }}
        >
          <header
            className="flex items-center justify-end px-2 pt-1 md:px-6 md:pt-2"
            data-testid="layout-header"
          >
            <NotificationBell />
          </header>
          <main className="flex-1 overflow-y-auto p-2 md:p-6">
            {/* A page that fails to render or download shows a fallback here; the sidebar keeps
                working and navigating to another path clears the error. */}
            <ErrorBoundary resetKeys={[pathname]}>
              <Suspense fallback={<Spinner center label="Loading page" />}>
                <Outlet context={{ plugins, setPlugins }} />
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
