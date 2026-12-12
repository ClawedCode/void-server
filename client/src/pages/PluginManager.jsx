import { useState, useEffect, useCallback } from 'react';
import { useOutletContext } from 'react-router-dom';
import { PackagePlus, RotateCw, Settings } from 'lucide-react';
import toast from 'react-hot-toast';
import { useWebSocket } from '../contexts/WebSocketContext';
import { apiFetch } from '../utils/api';
import { useSessionState } from '../hooks/useSessionState';
import { SECTION_PRESETS } from '../components/plugins/sectionPresets';
import PluginStatusBanners from '../components/plugins/PluginStatusBanners';
import PluginTabs from '../components/plugins/PluginTabs';
import InstalledPluginsTab from '../components/plugins/InstalledPluginsTab';
import AvailablePluginsTab from '../components/plugins/AvailablePluginsTab';
import InstallUrlModal from '../components/plugins/InstallUrlModal';
import UninstallPluginModal from '../components/plugins/UninstallPluginModal';
import PluginConfigModal from '../components/plugins/PluginConfigModal';

// Install and update run a hidden-content scan of the plugin code; anything it flagged short of
// refusing the install (binaries, invisible characters, encoded blobs) is worth a look.
const showScanWarnings = result => {
  if (!result.warnings?.length) return;
  const shown = result.warnings.slice(0, 5).join('\n');
  const more =
    result.warnings.length > 5 ? `\n…and ${result.warnings.length - 5} more (see server log)` : '';
  toast(`Plugin scan warnings:\n${shown}${more}`, { icon: '⚠️', duration: 12000 });
};

const PluginManager = () => {
  const { plugins: _plugins, setPlugins } = useOutletContext() || {
    plugins: [],
    setPlugins: () => {},
  };
  void _plugins; // Used by parent context
  const { on, off } = useWebSocket();

  // Plugin data state
  const [installedPlugins, setInstalledPlugins] = useState([]);
  const [availablePlugins, setAvailablePlugins] = useState([]);
  const [loading, setLoading] = useState(true);

  // UI state
  const [activeTab, setActiveTab] = useSessionState('plugins:tab', 'installed');
  const [pendingChanges, setPendingChanges] = useState([]);
  const [rebuilding, setRebuilding] = useState(null); // Plugin name being rebuilt

  // Modal states
  const [editingPlugin, setEditingPlugin] = useState(null);
  const [formData, setFormData] = useState({});
  const [saving, setSaving] = useState(false);
  const [customSection, setCustomSection] = useState('');

  const [showInstallUrl, setShowInstallUrl] = useState(false);
  const [installUrl, setInstallUrl] = useState('');
  const [installing, setInstalling] = useState(null);

  const [uninstallingPlugin, setUninstallingPlugin] = useState(null);
  const [togglingPlugin, setTogglingPlugin] = useState(null);
  const [restarting, setRestarting] = useState(false);
  const [pluginUpdates, setPluginUpdates] = useState({});
  const [updatingPlugin, setUpdatingPlugin] = useState(null);

  // Listen for rebuild WebSocket events
  useEffect(() => {
    const handleRebuildComplete = ({ plugin }) => {
      setRebuilding(null);
      setPendingChanges(prev => prev.filter(c => c.plugin !== plugin));
      toast.dismiss('rebuild');
      toast.success(`Plugin "${plugin}" is ready! Reloading...`, { duration: 3000 });
      setTimeout(() => window.location.reload(), 1500);
    };

    const handleRebuildFailed = ({ plugin, error }) => {
      setRebuilding(null);
      toast.dismiss('rebuild');
      toast.error(`Client rebuild failed: ${error}. Restart required.`, { duration: 8000 });
      // Add to pending changes so user can manually restart
      setPendingChanges(prev => [...prev, { type: 'install', plugin }]);
    };

    on('plugin:rebuild:complete', handleRebuildComplete);
    on('plugin:rebuild:failed', handleRebuildFailed);

    return () => {
      off('plugin:rebuild:complete', handleRebuildComplete);
      off('plugin:rebuild:failed', handleRebuildFailed);
    };
  }, [on, off]);

  // Handle server restart
  const handleRestart = async () => {
    setRestarting(true);
    toast.loading('Restarting server...', { id: 'restart' });

    await apiFetch('/api/server/restart', { method: 'POST' });

    // Wait for server to come back up
    let attempts = 0;
    const maxAttempts = 30;
    const checkServer = async () => {
      attempts++;
      const response = await apiFetch('/api/plugins').catch(() => null);
      if (response?.ok) {
        toast.success('Server restarted. Reloading...', { id: 'restart' });
        // Full page reload to reinitialize plugins and navigation
        setTimeout(() => window.location.reload(), 500);
      } else if (attempts < maxAttempts) {
        setTimeout(checkServer, 1000);
      } else {
        toast.error('Server restart timed out. Please refresh the page.', { id: 'restart' });
        setRestarting(false);
      }
    };

    // Start checking after a short delay
    setTimeout(checkServer, 2000);
  };

  // Fetch plugins data
  const fetchPlugins = useCallback(async () => {
    setLoading(true);
    const response = await apiFetch('/api/plugins');
    if (response.ok) {
      const data = await response.json();
      setInstalledPlugins(data.installed || []);
      setAvailablePlugins(data.available || []);
    }
    setLoading(false);
  }, []);

  // Fetch plugin updates
  const fetchPluginUpdates = useCallback(async () => {
    const response = await apiFetch('/api/plugins/updates');
    if (response.ok) {
      const data = await response.json();
      const updates = {};
      (data.plugins || []).forEach(p => {
        if (p.hasUpdate) {
          updates[p.name] = p;
        }
      });
      setPluginUpdates(updates);
    }
  }, []);

  // Handle plugin update
  const handlePluginUpdate = async plugin => {
    setUpdatingPlugin(plugin.name);
    toast.loading(`Updating ${plugin.name}...`, { id: `update-${plugin.name}` });

    const response = await apiFetch(`/api/plugins/${plugin.name}/update`, {
      method: 'POST',
    });

    const result = await response.json();
    showScanWarnings(result);
    setUpdatingPlugin(null);

    if (result.success) {
      toast.success(`${plugin.name} updated to v${result.newVersion}`, {
        id: `update-${plugin.name}`,
      });
      setPendingChanges(prev => [...prev, { type: 'update', plugin: plugin.name }]);
      fetchPlugins();
      fetchPluginUpdates();
    } else {
      toast.error(result.error || 'Update failed', { id: `update-${plugin.name}` });
    }
  };

  useEffect(() => {
    fetchPlugins();
    fetchPluginUpdates();
  }, [fetchPlugins, fetchPluginUpdates]);

  // Handle enable/disable toggle
  const handleToggle = async plugin => {
    setTogglingPlugin(plugin.name);
    const newEnabled = !plugin.enabled;

    const response = await apiFetch(`/api/plugins/${plugin.name}/enable`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: newEnabled }),
    });

    const result = await response.json();
    setTogglingPlugin(null);

    if (result.success) {
      setInstalledPlugins(prev =>
        prev.map(p => (p.name === plugin.name ? { ...p, enabled: newEnabled } : p))
      );

      // In Docker, client rebuilds automatically
      if (result.rebuilding) {
        setRebuilding(plugin.name);
        toast.loading('Rebuilding client bundle...', { id: 'rebuild', duration: 60000 });
      } else if (result.requiresRestart) {
        setPendingChanges(prev => [
          ...prev,
          { type: 'toggle', plugin: plugin.name, action: newEnabled ? 'enable' : 'disable' },
        ]);
        toast.success(result.message, { duration: 4000 });
      } else {
        toast.success(result.message, { duration: 4000 });
      }
    } else {
      toast.error(result.error || 'Failed to toggle plugin');
    }
  };

  // Handle install from manifest
  const handleInstall = async plugin => {
    setInstalling(plugin.name);

    const response = await apiFetch('/api/plugins/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plugin: plugin.name }),
    });

    const result = await response.json();
    showScanWarnings(result);
    setInstalling(null);

    if (result.success) {
      // In Docker, client rebuilds automatically
      if (result.rebuilding) {
        setRebuilding(plugin.name);
        toast.loading('Rebuilding client bundle...', { id: 'rebuild', duration: 60000 });
      } else {
        setPendingChanges(prev => [...prev, { type: 'install', plugin: plugin.name }]);
        toast.success(result.message, { duration: 5000 });
      }
      fetchPlugins();
    } else {
      toast.error(result.error || 'Failed to install plugin');
    }
  };

  // Handle install from URL
  const handleInstallFromUrl = async () => {
    if (!installUrl.trim()) return;

    setInstalling('url');

    const response = await apiFetch('/api/plugins/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gitUrl: installUrl.trim() }),
    });

    const result = await response.json();
    showScanWarnings(result);
    setInstalling(null);

    if (result.success) {
      setShowInstallUrl(false);
      setInstallUrl('');
      // In Docker, client rebuilds automatically
      if (result.rebuilding) {
        setRebuilding(result.plugin);
        toast.loading('Rebuilding client bundle...', { id: 'rebuild', duration: 60000 });
      } else {
        setPendingChanges(prev => [...prev, { type: 'install', plugin: result.plugin }]);
        toast.success(result.message, { duration: 5000 });
      }
      fetchPlugins();
    } else {
      toast.error(result.error || 'Failed to install plugin');
    }
  };

  // Handle uninstall
  const handleUninstall = async plugin => {
    const response = await apiFetch(`/api/plugins/${plugin.name}`, {
      method: 'DELETE',
    });

    const result = await response.json();
    setUninstallingPlugin(null);

    if (result.success) {
      setInstalledPlugins(prev => prev.filter(p => p.name !== plugin.name));
      setPendingChanges(prev => [...prev, { type: 'uninstall', plugin: plugin.name }]);
      toast.success(result.message, { duration: 5000 });
      fetchPlugins();
    } else {
      toast.error(result.error || 'Failed to uninstall plugin');
    }
  };

  // Configuration modal handlers
  const openEditModal = plugin => {
    setEditingPlugin(plugin);
    setFormData({
      mountPath: plugin.mountPath,
      navSection: plugin.navConfig?.navSection || '',
      navTitle: plugin.navConfig?.navTitle || '',
      navIcon: plugin.navConfig?.navIcon || 'box',
    });
    const isPreset = SECTION_PRESETS.some(p => p.value === (plugin.navConfig?.navSection || ''));
    setCustomSection(isPreset ? '' : plugin.navConfig?.navSection || '');
  };

  const closeEditModal = () => {
    setEditingPlugin(null);
    setFormData({});
    setCustomSection('');
  };

  const handleSave = async () => {
    setSaving(true);
    const navSection = customSection || formData.navSection;

    const response = await apiFetch(`/api/plugins/${editingPlugin.name}/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mountPath: formData.mountPath,
        navSection: navSection === '' ? null : navSection,
        navTitle: formData.navTitle,
        navIcon: formData.navIcon,
      }),
    });

    const result = await response.json();
    setSaving(false);

    if (result.success) {
      setPlugins(prev =>
        prev.map(p =>
          p.name === editingPlugin.name
            ? {
                ...p,
                navSection: navSection === '' ? null : navSection,
                navTitle: formData.navTitle,
                navIcon: formData.navIcon,
              }
            : p
        )
      );

      if (result.requiresRestart) {
        setPendingChanges(prev => [...prev, { type: 'config', plugin: editingPlugin.name }]);
        toast.success(result.message, { duration: 5000 });
      } else {
        toast.success('Plugin configuration saved');
      }
      closeEditModal();
      fetchPlugins();
    } else {
      toast.error(result.error || 'Failed to save configuration');
    }
  };

  const handleSectionChange = e => {
    const value = e.target.value;
    if (value === '__custom__') {
      setCustomSection('');
      setFormData(prev => ({ ...prev, navSection: '' }));
    } else {
      setCustomSection('');
      setFormData(prev => ({ ...prev, navSection: value }));
    }
  };

  return (
    <div className="max-w-4xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <Settings className="w-8 h-8 text-[var(--color-primary)]" />
          <div>
            <h1 className="text-2xl font-bold text-[var(--color-text-primary)]">Plugin Manager</h1>
            <p className="text-sm text-[var(--color-text-secondary)]">
              Install, configure, and manage plugins
            </p>
          </div>
        </div>
        <button
          onClick={() => setShowInstallUrl(true)}
          className="btn btn-primary flex items-center gap-2"
        >
          <PackagePlus className="w-4 h-4" />
          Install from URL
        </button>
      </div>

      <PluginStatusBanners
        rebuilding={rebuilding}
        pendingChanges={pendingChanges}
        restarting={restarting}
        handleRestart={handleRestart}
      />

      <PluginTabs
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        installedCount={installedPlugins.length}
        availableCount={availablePlugins.length}
      />

      {/* Loading State */}
      {loading && (
        <div className="card text-center py-12">
          <RotateCw className="w-8 h-8 mx-auto mb-4 text-[var(--color-text-secondary)] animate-spin" />
          <p className="text-[var(--color-text-secondary)]">Loading plugins...</p>
        </div>
      )}

      {!loading && activeTab === 'installed' && (
        <InstalledPluginsTab
          installedPlugins={installedPlugins}
          pluginUpdates={pluginUpdates}
          togglingPlugin={togglingPlugin}
          updatingPlugin={updatingPlugin}
          setActiveTab={setActiveTab}
          handleToggle={handleToggle}
          handlePluginUpdate={handlePluginUpdate}
          openEditModal={openEditModal}
          setUninstallingPlugin={setUninstallingPlugin}
        />
      )}

      {!loading && activeTab === 'available' && (
        <AvailablePluginsTab
          availablePlugins={availablePlugins}
          installing={installing}
          handleInstall={handleInstall}
        />
      )}

      {showInstallUrl && (
        <InstallUrlModal
          installUrl={installUrl}
          setInstallUrl={setInstallUrl}
          installing={installing}
          onClose={() => setShowInstallUrl(false)}
          handleInstallFromUrl={handleInstallFromUrl}
        />
      )}

      {uninstallingPlugin && (
        <UninstallPluginModal
          plugin={uninstallingPlugin}
          onClose={() => setUninstallingPlugin(null)}
          handleUninstall={handleUninstall}
        />
      )}

      {editingPlugin && (
        <PluginConfigModal
          plugin={editingPlugin}
          formData={formData}
          setFormData={setFormData}
          customSection={customSection}
          setCustomSection={setCustomSection}
          handleSectionChange={handleSectionChange}
          saving={saving}
          handleSave={handleSave}
          closeEditModal={closeEditModal}
        />
      )}
    </div>
  );
};

export default PluginManager;
