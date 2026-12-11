import { useState, useEffect, useCallback, Suspense } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  Brain,
  RefreshCw,
  AlertTriangle,
  List,
  Wrench,
  Share2,
  Settings,
  Play,
  Sparkles,
  Inbox,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { Spinner } from '../components/ui';
import MemoriesTab from '../components/memories/MemoriesTab';
import MaintenanceTab from '../components/memories/MaintenanceTab';
import SettingsTab from '../components/memories/SettingsTab';
import MemoryHygienePanel from '../components/memories/MemoryHygienePanel';
import MemoryInboxPanel from '../components/memories/MemoryInboxPanel';
import { useWebSocket } from '../contexts/WebSocketContext';
import { apiFetch, apiJson } from '../utils/api';
import { lazyWithReload } from '../lib/lazyWithReload';

// The graph tab pulls in three/fiber/drei, so it loads on demand as its own chunk
const VisualizationTab = lazyWithReload(() => import('../components/memories/VisualizationTab'));

// Tabs configuration
const TABS = [
  { id: 'memories', label: 'Memories', icon: List },
  { id: 'inbox', label: 'Inbox', icon: Inbox },
  { id: 'maintenance', label: 'Maintenance', icon: Wrench },
  { id: 'hygiene', label: 'Hygiene', icon: Sparkles },
  { id: 'visualization', label: 'Visualization', icon: Share2 },
  { id: 'settings', label: 'Settings', icon: Settings },
];

// ============================================
// MAIN MEMORIES PAGE
// ============================================
function MemoriesPage() {
  const { tab } = useParams();
  const navigate = useNavigate();
  const activeTab = tab || 'memories';
  const [neo4jStatus, setNeo4jStatus] = useState({ connected: null });
  const [neo4jAction, setNeo4jAction] = useState(null); // 'starting' | 'retrying' | null
  const [startFailure, setStartFailure] = useState(null);
  const [inboxCount, setInboxCount] = useState(0);
  const { on, off } = useWebSocket();

  // Pending inbox count for the tab badge; the server pushes changes as memory:inbox
  useEffect(() => {
    apiJson('/api/memories/inbox')
      .then(data => setInboxCount(data.count || 0))
      .catch(() => setInboxCount(0));
    const update = payload => setInboxCount(payload?.count || 0);
    on('memory:inbox', update);
    return () => off('memory:inbox', update);
  }, [on, off]);

  // Handle tab change
  const setActiveTab = useCallback(
    newTab => {
      if (newTab === 'memories') {
        navigate('/memories');
      } else {
        navigate(`/memories/${newTab}`);
      }
    },
    [navigate]
  );

  // Fetch Neo4j status
  const fetchStatus = useCallback(async () => {
    const response = await fetch('/api/memories/status');
    const data = await response.json();
    if (data.success) {
      setNeo4jStatus(data.neo4j);
    }
  }, []);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  // One-click start: server starts Neo4j (Docker/Homebrew) and reconnects in-process
  const startNeo4j = async () => {
    setNeo4jAction('starting');
    setStartFailure(null);
    const toastId = toast.loading('Starting Neo4j... this can take up to a minute');
    const data = await apiFetch('/api/memories/neo4j/start', { method: 'POST' })
      .then(res => res.json())
      .catch(err => ({ success: false, error: err.message }));
    setNeo4jAction(null);

    if (data.status) setNeo4jStatus(data.status);
    if (data.success) {
      toast.success(data.message || 'Neo4j started', { id: toastId });
      fetchStatus();
      return;
    }
    toast.error(data.error || 'Failed to start Neo4j', { id: toastId });
    setStartFailure({ error: data.error, hint: data.hint });
  };

  const retryConnection = async () => {
    setNeo4jAction('retrying');
    await fetchStatus();
    setNeo4jAction(null);
  };

  return (
    <div className="space-y-6">
      {/* Header with Status */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Brain size={28} className="text-primary" />
          <div>
            <h1 className="text-2xl font-bold text-text-primary">Memories</h1>
            <p className="text-sm text-text-secondary">Neo4j-powered memory purrsistence</p>
          </div>
        </div>

        {/* Compact Neo4j Status */}
        {neo4jStatus.connected === true && (
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-success/10 border border-success/20">
            <div className="w-2 h-2 rounded-full bg-success" />
            <span className="text-sm text-success font-medium">Connected</span>
            <span className="text-xs text-text-tertiary hidden sm:inline">{neo4jStatus.uri}</span>
          </div>
        )}

        {neo4jStatus.connected === false && (
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-error/10 border border-error/20">
            <div className="w-2 h-2 rounded-full bg-error" />
            <span className="text-sm text-error font-medium">Disconnected</span>
          </div>
        )}

        {neo4jStatus.connected === null && (
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-border/50">
            <RefreshCw size={12} className="animate-spin text-text-tertiary" />
            <span className="text-sm text-text-tertiary">Connecting...</span>
          </div>
        )}
      </div>

      {/* Error Details Banner (only when disconnected) */}
      {neo4jStatus.connected === false && neo4jStatus.error && (
        <div className="card bg-error/10 border-error/20">
          <div className="flex items-start gap-3">
            <AlertTriangle size={20} className="text-error mt-0.5" />
            <div className="flex-1">
              <p className="font-medium text-error">
                {neo4jStatus.error?.message || 'Connection Failed'}
              </p>
              <p className="text-sm text-text-secondary">
                {neo4jStatus.error?.details ||
                  `Make sure Neo4j is running on ${neo4jStatus.uri || 'bolt://localhost:7687'}.`}
              </p>
              {neo4jStatus.error?.help && (
                <ul className="mt-2 text-xs text-text-tertiary space-y-1">
                  {neo4jStatus.error.help.map((tip, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <span className="text-text-tertiary">•</span>
                      <span>{tip}</span>
                    </li>
                  ))}
                </ul>
              )}
              {startFailure && (
                <div className="mt-3 p-3 rounded bg-error/10 border border-error/20 text-sm">
                  <p className="text-error">{startFailure.error}</p>
                  {startFailure.hint && (
                    <p className="mt-1 text-text-secondary">{startFailure.hint}</p>
                  )}
                </div>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                {neo4jStatus.errorCode !== 'AUTH_FAILED' && (
                  <button
                    onClick={startNeo4j}
                    disabled={neo4jAction !== null}
                    className="btn btn-primary flex items-center gap-2 text-sm"
                  >
                    {neo4jAction === 'starting' ? (
                      <RefreshCw size={14} className="animate-spin" />
                    ) : (
                      <Play size={14} />
                    )}
                    {neo4jAction === 'starting' ? 'Starting Neo4j...' : 'Start Neo4j'}
                  </button>
                )}
                <button
                  onClick={retryConnection}
                  disabled={neo4jAction !== null}
                  className="btn btn-secondary flex items-center gap-2 text-sm"
                >
                  <RefreshCw
                    size={14}
                    className={neo4jAction === 'retrying' ? 'animate-spin' : ''}
                  />
                  Retry Connection
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="border-b border-border">
        <div className="flex gap-1">
          {TABS.map(tab => (
            <button
              key={tab.id}
              data-testid={`tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-2 px-4 py-3 text-sm font-medium border-b-2 transition-colors ${
                activeTab === tab.id
                  ? 'border-primary text-primary'
                  : 'border-transparent text-text-secondary hover:text-text-primary hover:border-border'
              }`}
            >
              <tab.icon size={18} />
              {tab.label}
              {tab.id === 'inbox' && inboxCount > 0 && (
                <span
                  className="ml-1 px-1.5 min-w-5 text-center rounded-full text-xs bg-primary text-background"
                  data-testid="inbox-count-badge"
                >
                  {inboxCount}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* Tab Content */}
      {activeTab === 'memories' && (
        <MemoriesTab neo4jStatus={neo4jStatus} fetchStatus={fetchStatus} />
      )}
      {activeTab === 'inbox' && <MemoryInboxPanel onCount={setInboxCount} />}
      {activeTab === 'maintenance' && <MaintenanceTab />}
      {activeTab === 'hygiene' && <MemoryHygienePanel />}
      {activeTab === 'visualization' && (
        <Suspense fallback={<Spinner center label="Loading graph" />}>
          <VisualizationTab />
        </Suspense>
      )}
      {activeTab === 'settings' && (
        <SettingsTab neo4jStatus={neo4jStatus} fetchStatus={fetchStatus} />
      )}
    </div>
  );
}

export default MemoriesPage;
