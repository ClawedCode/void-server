import React, { useState } from 'react';
import { Menu, X, RotateCw } from 'lucide-react';
import toast from 'react-hot-toast';
import { confirm } from './ui';

function MobileHeader({ sidebarOpen, toggleSidebar }) {
  const [restarting, setRestarting] = useState(false);

  const handleRestart = async () => {
    const ok = await confirm({
      title: 'Restart application?',
      body: 'This will restart the server and reload the page. It will take approximately 10 seconds.',
      confirmLabel: 'Restart',
    });
    if (!ok) return;
    setRestarting(true);
    toast.loading('Restarting application...');

    // Mock restart for now
    setTimeout(() => {
      window.location.reload();
    }, 2000);
  };

  return (
    <div className="fixed top-0 left-0 right-0 z-30 md:hidden flex items-center justify-between px-4 h-14 bg-[var(--color-surface-solid)] border-b border-[var(--color-border)]">
      {/* Menu toggle button */}
      <button
        onClick={toggleSidebar}
        className="p-2 rounded-lg transition-colors hover:bg-opacity-10 min-w-[44px] min-h-[44px] flex items-center justify-center text-[var(--color-text-primary)]"
      >
        {sidebarOpen ? <X size={24} /> : <Menu size={24} />}
      </button>

      {/* Title - always show to center the layout */}
      <div className="flex-1 text-center">
        {!sidebarOpen && (
          <span className="font-bold text-[var(--color-primary)]">
            <span style={{ textShadow: 'none' }}>🐈‍⬛</span>{' '}
            <span className="text-neon-gradient">@void:~</span>
          </span>
        )}
      </div>

      {/* Restart button */}
      <button
        onClick={handleRestart}
        disabled={restarting}
        className="p-2 rounded-lg transition-colors hover:bg-opacity-10 min-w-[44px] min-h-[44px] flex items-center justify-center text-[var(--color-text-primary)]"
        style={{
          opacity: restarting ? 0.5 : 1,
        }}
        title="Restart application"
      >
        <RotateCw size={20} className={restarting ? 'animate-spin' : ''} />
      </button>
    </div>
  );
}

export default MobileHeader;
