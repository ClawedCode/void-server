import { Download, Package } from 'lucide-react';

// Installed / Available tab buttons
const PluginTabs = ({ activeTab, setActiveTab, installedCount, availableCount }) => (
  <div className="flex border-b border-[var(--color-border)] mb-4">
    <button
      onClick={() => setActiveTab('installed')}
      className={`px-4 py-2 font-medium transition-colors flex items-center gap-2 ${
        activeTab === 'installed'
          ? 'text-[var(--color-primary)] border-b-2 border-[var(--color-primary)]'
          : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
      }`}
    >
      <Package className="w-4 h-4" />
      Installed ({installedCount})
    </button>
    <button
      onClick={() => setActiveTab('available')}
      className={`px-4 py-2 font-medium transition-colors flex items-center gap-2 ${
        activeTab === 'available'
          ? 'text-[var(--color-primary)] border-b-2 border-[var(--color-primary)]'
          : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
      }`}
    >
      <Download className="w-4 h-4" />
      Available ({availableCount})
    </button>
  </div>
);

export default PluginTabs;
