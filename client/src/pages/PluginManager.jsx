import { useState, useEffect, useCallback } from 'react';
import { useOutletContext } from 'react-router-dom';
import { PackagePlus, Settings } from 'lucide-react';
import toast from 'react-hot-toast';
import { useWebSocket } from '../contexts/WebSocketContext';
import { apiJson } from '../utils/api';
import { useSessionState } from '../hooks/useSessionState';
import { SECTION_PRESETS } from '../components/plugins/sectionPresets';
import PluginStatusBanners from '../components/plugins/PluginStatusBanners';
import PluginTabs from '../components/plugins/PluginTabs';
import InstalledPluginsTab from '../components/plugins/InstalledPluginsTab';
import DiscoverPluginsTab from '../components/plugins/DiscoverPluginsTab';
import ConnectionsTab from '../components/plugins/ConnectionsTab';
import InstallUrlModal from '../components/plugins/InstallUrlModal';
import PluginConfigModal from '../components/plugins/PluginConfigModal';
import { confirm, PageHeader, Spinner } from '../components/ui';

// Install and update run a hidden-content scan of the plugin code; anything it flagged short of
// refusing the install (binaries, invisible characters, encoded blobs) is worth a look.
const showScanWarnings = result => {
  if (!result.warnings?.length) return;
  const shown = result.warnings.slice(0, 5).join('\n');
  const more =
    result.warnings.length > 5 ? `\n…and ${result.warnings.length - 5} more (see server log)` : '';
  toast(`Plugin scan warnings:\n${shown}${more}`, { icon: '⚠️', duration: 12000 });
};

// A plugin action's reply; a failed request resolves to its error body (scan warnings included) with
// success false and the server's message, so the handlers below treat both the same way.
const pluginAction = (path, opts) =>
  apiJson(path, opts).catch(err => ({ ...err.data, success: false, error: err.message }));

const PluginManager = () => {
  const { plugins: _plugins, setPlugins } = useOutletContext() || {
    plugins: [],
    setPlugins: () => {},
  };
  void _plugins; // Used by parent context
  const { on, off } = useWebSocket();

  // Plugin data state
  const [installedPlugins, setInstalledPlugins] = useState([]);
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

    // The server may go down before it answers; the polling below tells whether it came back.
    await apiJson('/api/server/restart', { method: 'POST' }).catch(() => null);

    // Wait for server to come back up
    let attempts = 0;
    const maxAttempts = 30;
    const checkServer = async () => {
      attempts++;
      const up = await apiJson('/api/plugins').then(
        () => true,
        () => false
      );
      if (up) {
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
    const data = await apiJson('/api/plugins').catch(() => null);
    if (data) {
      setInstalledPlugins(data.installed || []);
    }
    setLoading(false);
  }, []);

  // Fetch plugin updates
  const fetchPluginUpdates = useCallback(async () => {
    const data = await apiJson('/api/plugins/updates').catch(() => null);
    if (data) {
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

    const result = await pluginAction(`/api/plugins/${plugin.name}/update`, { method: 'POST' });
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

    const result = await pluginAction(`/api/plugins/${plugin.name}/enable`, {
      method: 'PUT',
      body: { enabled: newEnabled },
    });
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

    const result = await pluginAction('/api/plugins/install', {
      method: 'POST',
      body: { plugin: plugin.name },
    });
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

  // A plugin installed from a signed listing on the Discover tab
  const handleListingInstalled = result => {
    if (result.rebuilding) {
      setRebuilding(result.plugin);
      toast.loading('Rebuilding client bundle...', { id: 'rebuild', duration: 60000 });
    } else {
      setPendingChanges(prev => [...prev, { type: 'install', plugin: result.plugin }]);
      toast.success(result.message, { duration: 5000 });
    }
    fetchPlugins();
  };

  // Handle install from URL
  const handleInstallFromUrl = async () => {
    if (!installUrl.trim()) return;

    setInstalling('url');

    const result = await pluginAction('/api/plugins/install', {
      method: 'POST',
      body: { gitUrl: installUrl.trim() },
    });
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
    const ok = await confirm({
      title: `Uninstall ${plugin.navConfig?.navTitle || plugin.name}?`,
      body: 'This will remove the plugin and require a server restart.',
      confirmLabel: 'Uninstall',
      danger: true,
    });
    if (!ok) return;

    const result = await pluginAction(`/api/plugins/${plugin.name}`, { method: 'DELETE' });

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

    const result = await pluginAction(`/api/plugins/${editingPlugin.name}/config`, {
      method: 'PUT',
      body: {
        mountPath: formData.mountPath,
        navSection: navSection === '' ? null : navSection,
        navTitle: formData.navTitle,
        navIcon: formData.navIcon,
      },
    });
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
      <PageHeader
        icon={Settings}
        title="Plugin Manager"
        description="Install, configure, and manage plugins"
        actions={
          <button
            onClick={() => setShowInstallUrl(true)}
            className="btn btn-primary flex items-center gap-2"
          >
            <PackagePlus className="w-4 h-4" />
            Install from URL
          </button>
        }
      />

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
      />

      {/* Loading State */}
      {loading && (
        <div className="card text-center py-12">
          <Spinner size={32} inline className="mb-4 text-[var(--color-text-secondary)]" />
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
          handleUninstall={handleUninstall}
        />
      )}

      {!loading && activeTab === 'available' && (
        <DiscoverPluginsTab
          installing={installing}
          handleCatalogInstall={handleInstall}
          onInstalled={handleListingInstalled}
          onScanWarnings={showScanWarnings}
        />
      )}

      {!loading && activeTab === 'connections' && <ConnectionsTab />}

      {showInstallUrl && (
        <InstallUrlModal
          installUrl={installUrl}
          setInstallUrl={setInstallUrl}
          installing={installing}
          onClose={() => setShowInstallUrl(false)}
          handleInstallFromUrl={handleInstallFromUrl}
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
