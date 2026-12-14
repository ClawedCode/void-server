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
  History,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { PageHeader, Spinner, Tabs } from '../components/ui';
import MemoriesTab from '../components/memories/MemoriesTab';
import MaintenanceTab from '../components/memories/MaintenanceTab';
import SettingsTab from '../components/memories/SettingsTab';
import MemoryHygienePanel from '../components/memories/MemoryHygienePanel';
import MemoryInboxPanel from '../components/memories/MemoryInboxPanel';
import GraphReviewPanel from '../components/memories/GraphReviewPanel';
import TimelineTab from '../components/memories/TimelineTab';
import { useWebSocket } from '../contexts/WebSocketContext';
import { apiJson } from '../utils/api';
import { lazyWithReload } from '../lib/lazyWithReload';

// The graph tab pulls in three/fiber/drei, so it loads on demand as its own chunk
const VisualizationTab = lazyWithReload(() => import('../components/memories/VisualizationTab'));

// Tabs configuration
const TABS = [
  { id: 'memories', label: 'Memories', icon: List },
  { id: 'inbox', label: 'Inbox', icon: Inbox },
  { id: 'timeline', label: 'Timeline', icon: History },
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
  const [reviewCount, setReviewCount] = useState(0);
  const { on, off } = useWebSocket();

  // Pending inbox and graph review counts for the tab badge; the server pushes changes as memory:inbox and
  // memory:review
  useEffect(() => {
    apiJson('/api/memories/inbox')
      .then(data => setInboxCount(data.count || 0))
      .catch(() => setInboxCount(0));
    apiJson('/api/memories/review')
      .then(data => setReviewCount(data.count || 0))
      .catch(() => setReviewCount(0));
    const update = payload => setInboxCount(payload?.count || 0);
    const updateReview = payload => setReviewCount(payload?.count || 0);
    on('memory:inbox', update);
    on('memory:review', updateReview);
    return () => {
      off('memory:inbox', update);
      off('memory:review', updateReview);
    };
  }, [on, off]);
  const pending = inboxCount + reviewCount;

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
    // A status that cannot be read shows as disconnected, with the reason
    await apiJson('/api/memories/status').then(
      data => setNeo4jStatus(data.neo4j),
      err =>
        setNeo4jStatus({
          connected: false,
          error: { message: 'Could not check the Neo4j status', details: err.message },
        })
    );
  }, []);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  // One-click start: server starts Neo4j (Docker/Homebrew) and reconnects in-process
  const startNeo4j = async () => {
    setNeo4jAction('starting');
    setStartFailure(null);
    const toastId = toast.loading('Starting Neo4j... this can take up to a minute');
    // A failed start answers with its status and hint alongside the error.
    const data = await apiJson('/api/memories/neo4j/start', { method: 'POST' }).catch(err => ({
      ...err.data,
      success: false,
      error: err.message,
    }));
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
      <PageHeader
        icon={Brain}
        title="Memories"
        description="Neo4j-powered memory purrsistence"
        actions={
          <>
            {neo4jStatus.connected === true && (
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-success/10 border border-success/20">
                <div className="w-2 h-2 rounded-full bg-success" />
                <span className="text-sm text-success font-medium">Connected</span>
                <span className="text-xs text-text-tertiary hidden sm:inline">
                  {neo4jStatus.uri}
                </span>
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
                <Spinner size={12} inline className="text-text-tertiary" />
                <span className="text-sm text-text-tertiary">Connecting...</span>
              </div>
            )}
          </>
        }
      />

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
                    {neo4jAction === 'starting' ? <Spinner size={14} inline /> : <Play size={14} />}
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
      <Tabs
        tabs={TABS.map(t =>
          t.id === 'inbox' && pending > 0
            ? {
                ...t,
                label: (
                  <>
                    {t.label}
                    <span
                      className="ml-1 px-1.5 min-w-5 text-center rounded-full text-xs bg-primary text-background"
                      data-testid="inbox-count-badge"
                    >
                      {pending}
                    </span>
                  </>
                ),
              }
            : t
        )}
        value={activeTab}
        onChange={setActiveTab}
        label="Memory sections"
      />

      {/* Tab Content */}
      {activeTab === 'memories' && (
        <MemoriesTab neo4jStatus={neo4jStatus} fetchStatus={fetchStatus} />
      )}
      {activeTab === 'inbox' && (
        <div className="space-y-6">
          <MemoryInboxPanel onCount={setInboxCount} />
          <GraphReviewPanel onCount={setReviewCount} />
        </div>
      )}
      {activeTab === 'timeline' && <TimelineTab />}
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
