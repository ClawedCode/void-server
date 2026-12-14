import { useState, useEffect } from 'react';
import { Brain, Save, Database, Check, Info, Eye, EyeOff } from 'lucide-react';
import toast from 'react-hot-toast';
import ToggleSwitch from '../ui/ToggleSwitch';
import { LoadError, Spinner } from '../ui';
import { apiJson } from '../../utils/api';
import RetrievalSettings from './RetrievalSettings';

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
  const [loadError, setLoadError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [passwordIsPlaceholder, setPasswordIsPlaceholder] = useState(false);
  const [togglingMemory, setTogglingMemory] = useState(false);

  const loadConfig = async () => {
    setLoading(true);
    const data = await apiJson('/api/memories/config').catch(err => {
      setLoadError(err);
      return null;
    });
    if (data) {
      setLoadError(null);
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
    const data = await apiJson('/api/memories/toggle', {
      method: 'POST',
      body: { enabled: newState },
    }).catch(err => {
      toast.error(`Failed to toggle memory system: ${err.message}`);
      return null;
    });
    setTogglingMemory(false);
    if (!data) return;
    setMemoryEnabled(data.memoryEnabled);
    toast.success(data.message);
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

  // Saving connects with the new settings; the route answers a failed connection with a 200
  // and { success: false, message }
  const saveConfig = () =>
    apiJson('/api/memories/config', { method: 'PUT', body: config, requireSuccess: true }).then(
      () => true,
      err => {
        toast.error(err.message);
        return false;
      }
    );

  const handleSave = async () => {
    setSaving(true);
    const ok = await saveConfig();
    setSaving(false);
    if (!ok) return;
    toast.success('Configuration saved and connected');
    fetchStatus();
  };

  const handleTest = async () => {
    setTesting(true);
    const ok = await saveConfig();
    setTesting(false);
    if (!ok) return;
    toast.success('Connection successful!');
    fetchStatus();
  };

  if (loadError) {
    return (
      <div className="card">
        <LoadError title="Could not load memory settings" error={loadError} onRetry={loadConfig} />
      </div>
    );
  }

  if (loading) {
    return (
      <div className="card text-center py-8">
        <Spinner size={24} className="mb-2" />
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

      {/* Recall tuning: graph, recency, context budget, citations */}
      <RetrievalSettings />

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
            <label
              htmlFor="neo4j-uri"
              className="block text-sm font-medium text-text-secondary mb-1"
            >
              Connection URI
            </label>
            <input
              id="neo4j-uri"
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
              <label
                htmlFor="neo4j-user"
                className="block text-sm font-medium text-text-secondary mb-1"
              >
                Username
              </label>
              <input
                id="neo4j-user"
                type="text"
                value={config.user}
                onChange={e => setConfig({ ...config, user: e.target.value })}
                className="form-input w-full"
                placeholder="neo4j"
              />
            </div>
            <div>
              <label
                htmlFor="neo4j-password"
                className="block text-sm font-medium text-text-secondary mb-1"
              >
                Password
              </label>
              <div className="relative">
                <input
                  id="neo4j-password"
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
            <label
              htmlFor="neo4j-database"
              className="block text-sm font-medium text-text-secondary mb-1"
            >
              Database Name
            </label>
            <input
              id="neo4j-database"
              type="text"
              value={config.database}
              onChange={e => setConfig({ ...config, database: e.target.value })}
              className="form-input w-full"
              placeholder="neo4j"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-border">
            <div className="flex items-center gap-2">
              <div
                className={`w-2 h-2 rounded-full ${neo4jStatus.connected ? 'bg-success' : 'bg-error'}`}
              />
              <span className="text-sm text-text-secondary">
                {neo4jStatus.connected ? 'Connected' : 'Disconnected'}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={handleTest}
                disabled={testing || saving}
                className="btn btn-secondary flex items-center gap-2"
              >
                {testing ? (
                  <>
                    <Spinner size={16} inline />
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
                    <Spinner size={16} inline />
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
