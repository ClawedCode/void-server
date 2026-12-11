import { useState, useEffect } from 'react';
import { Brain, Save, RefreshCw, Database, Check, Info, Eye, EyeOff } from 'lucide-react';
import toast from 'react-hot-toast';
import ToggleSwitch from '../ui/ToggleSwitch';

// ============================================
// SETTINGS TAB COMPONENT
// ============================================
function SettingsTab({ neo4jStatus, fetchStatus }) {
  const [config, setConfig] = useState({
    uri: '',
    user: '',
    password: '',
    database: '',
  });
  const [memoryEnabled, setMemoryEnabled] = useState(true);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [passwordIsPlaceholder, setPasswordIsPlaceholder] = useState(false);
  const [togglingMemory, setTogglingMemory] = useState(false);

  const loadConfig = async () => {
    setLoading(true);
    const response = await fetch('/api/memories/config');
    const data = await response.json();
    if (data.success) {
      setConfig({
        uri: data.config.uri || '',
        user: data.config.user || '',
        password: data.config.hasPassword ? '••••••••' : '',
        database: data.config.database || '',
      });
      setPasswordIsPlaceholder(data.config.hasPassword);
      setMemoryEnabled(data.config.memoryEnabled !== false);
    }
    setLoading(false);
  };

  const handleToggleMemory = async newState => {
    setTogglingMemory(true);
    const response = await fetch('/api/memories/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: newState }),
    });
    const data = await response.json();
    setTogglingMemory(false);

    if (data.success) {
      setMemoryEnabled(data.memoryEnabled);
      toast.success(data.message);
    } else {
      toast.error('Failed to toggle memory system');
    }
  };

  useEffect(() => {
    loadConfig();
  }, []);

  const handlePasswordFocus = () => {
    if (passwordIsPlaceholder) {
      setConfig({ ...config, password: '' });
      setPasswordIsPlaceholder(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    const response = await fetch('/api/memories/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    });
    const data = await response.json();
    setSaving(false);

    if (data.success) {
      toast.success('Configuration saved and connected');
      fetchStatus();
    } else {
      toast.error(data.message || 'Failed to connect with new settings');
    }
  };

  const handleTest = async () => {
    setTesting(true);
    const response = await fetch('/api/memories/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    });
    const data = await response.json();
    setTesting(false);

    if (data.success) {
      toast.success('Connection successful!');
      fetchStatus();
    } else {
      toast.error(data.message || 'Connection failed');
    }
  };

  if (loading) {
    return (
      <div className="card text-center py-8">
        <RefreshCw size={24} className="mx-auto mb-2 animate-spin text-primary" />
        <p className="text-text-secondary">Loading configuration...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Memory System Toggle */}
      <div className="card">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Brain size={20} className="text-primary" />
            <div>
              <h2 className="text-lg font-semibold text-text-primary">Memory System</h2>
              <p className="text-sm text-text-secondary">
                {memoryEnabled
                  ? 'Memories are retrieved and created during chat'
                  : 'Memory system is disabled - chats will not use or create memories'}
              </p>
            </div>
          </div>
          <ToggleSwitch
            enabled={memoryEnabled}
            onChange={handleToggleMemory}
            disabled={togglingMemory}
            label={memoryEnabled ? 'On' : 'Off'}
          />
        </div>
      </div>

      {/* Neo4j Connection Settings */}
      <div className="card">
        <div className="flex items-center gap-3 mb-4">
          <Database size={20} className="text-primary" />
          <div>
            <h2 className="text-lg font-semibold text-text-primary">Neo4j Connection</h2>
            <p className="text-sm text-text-secondary">Configure your Neo4j database connection</p>
          </div>
        </div>

        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-text-secondary mb-1">
              Connection URI
            </label>
            <input
              type="text"
              value={config.uri}
              onChange={e => setConfig({ ...config, uri: e.target.value })}
              className="form-input w-full font-mono text-sm"
              placeholder="bolt://localhost:7687"
            />
            <p className="text-xs text-text-tertiary mt-1">
              Use <code className="bg-border/50 px-1 rounded">bolt://neo4j:7687</code> for Docker,
              <code className="bg-border/50 px-1 rounded ml-1">bolt://localhost:7687</code> for
              local
            </p>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-text-secondary mb-1">Username</label>
              <input
                type="text"
                value={config.user}
                onChange={e => setConfig({ ...config, user: e.target.value })}
                className="form-input w-full"
                placeholder="neo4j"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-text-secondary mb-1">Password</label>
              <div className="relative">
                <input
                  type={showPassword && !passwordIsPlaceholder ? 'text' : 'password'}
                  value={config.password}
                  onChange={e => setConfig({ ...config, password: e.target.value })}
                  onFocus={handlePasswordFocus}
                  className="form-input w-full pr-10"
                  placeholder="Enter password"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  disabled={passwordIsPlaceholder}
                  className={`absolute right-2 top-1/2 -translate-y-1/2 p-1 transition-colors ${
                    passwordIsPlaceholder
                      ? 'text-text-tertiary/50 cursor-not-allowed'
                      : 'text-text-tertiary hover:text-text-secondary cursor-pointer'
                  }`}
                  title={
                    passwordIsPlaceholder
                      ? 'Click password field to enter new password'
                      : showPassword
                        ? 'Hide password'
                        : 'Show password'
                  }
                >
                  {showPassword && !passwordIsPlaceholder ? (
                    <EyeOff size={18} />
                  ) : (
                    <Eye size={18} />
                  )}
                </button>
              </div>
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-text-secondary mb-1">
              Database Name
            </label>
            <input
              type="text"
              value={config.database}
              onChange={e => setConfig({ ...config, database: e.target.value })}
              className="form-input w-full"
              placeholder="neo4j"
            />
          </div>

          <div className="flex items-center justify-between pt-4 border-t border-border">
            <div className="flex items-center gap-2">
              <div
                className={`w-2 h-2 rounded-full ${neo4jStatus.connected ? 'bg-success' : 'bg-error'}`}
              />
              <span className="text-sm text-text-secondary">
                {neo4jStatus.connected ? 'Connected' : 'Disconnected'}
              </span>
            </div>
            <div className="flex gap-2">
              <button
                onClick={handleTest}
                disabled={testing || saving}
                className="btn btn-secondary flex items-center gap-2"
              >
                {testing ? (
                  <>
                    <RefreshCw size={16} className="animate-spin" />
                    Testing...
                  </>
                ) : (
                  <>
                    <Check size={16} />
                    Test Connection
                  </>
                )}
              </button>
              <button
                onClick={handleSave}
                disabled={saving || testing}
                className="btn btn-primary flex items-center gap-2"
              >
                {saving ? (
                  <>
                    <RefreshCw size={16} className="animate-spin" />
                    Saving...
                  </>
                ) : (
                  <>
                    <Save size={16} />
                    Save
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Environment Variable Info */}
      <div className="card bg-info/10 border-info/20">
        <div className="flex items-start gap-3">
          <Info size={20} className="text-info flex-shrink-0 mt-0.5" />
          <div>
            <p className="font-medium text-text-primary mb-1">Environment Variable Override</p>
            <p className="text-sm text-text-secondary">
              If the environment variable{' '}
              <code className="bg-border/50 px-1 rounded">NEO4J_URI</code> is set, it will override
              the saved configuration. This is useful for Docker deployments where the connection
              details are injected via environment.
            </p>
            <div className="mt-2 text-xs font-mono text-text-tertiary">
              <p>NEO4J_URI=bolt://neo4j:7687</p>
              <p>NEO4J_USER=neo4j</p>
              <p>NEO4J_PASSWORD=yourpassword</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default SettingsTab;
