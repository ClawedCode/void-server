import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { fixLabel } from '../components/ai/presetFilters';
import { splashStateView } from '../components/ai/splashState';
import SystemHealthCard from '../components/health/SystemHealthCard';
import {
  Terminal,
  Database,
  Cpu,
  HardDrive,
  MessageCircle,
  Settings,
  Check,
  X,
  Loader,
} from 'lucide-react';

const ASCII_CAT = `
    /\\_____/\\
   /  o   o  \\
  ( ==  ^  == )
   )         (
  (           )
 ( (  )   (  ) )
(__(__)___(__)__)
`;

const ASCII_VOID = `
██╗   ██╗ ██████╗ ██╗██████╗
██║   ██║██╔═══██╗██║██╔══██╗
██║   ██║██║   ██║██║██║  ██║
╚██╗ ██╔╝██║   ██║██║██║  ██║
 ╚████╔╝ ╚██████╔╝██║██████╔╝
  ╚═══╝   ╚═════╝ ╚═╝╚═════╝
`;

const StatusBadge = ({ status, label }) => {
  const config = {
    connected: { icon: Check, color: 'text-success', bg: 'bg-success/10' },
    disconnected: { icon: X, color: 'text-error', bg: 'bg-error/10' },
    loading: { icon: Loader, color: 'text-warning', bg: 'bg-warning/10' },
  };
  const { icon: Icon, color, bg } = config[status] || config.loading;

  return (
    <div className={`flex items-center gap-2 px-3 py-1.5 rounded-lg ${bg}`}>
      <Icon className={`w-4 h-4 ${color} ${status === 'loading' ? 'animate-spin' : ''}`} />
      <span className={`text-sm font-medium ${color}`}>{label}</span>
    </div>
  );
};

const Dashboard = () => {
  const [neo4jStatus, setNeo4jStatus] = useState({ status: 'loading', label: 'Checking...' });
  // Local AI: Splash (chat) and Ollama (embeddings), both from the runtimes status.
  const [splashStatus, setSplashStatus] = useState({ status: 'loading', label: 'Checking...' });
  const [ollamaStatus, setOllamaStatus] = useState({ status: 'loading', label: 'Checking...' });
  // Chat readiness follows the chat assignment, not which local runtimes are up.
  const [chatAi, setChatAi] = useState({ status: 'loading' });
  const [ipfsStatus, setIpfsStatus] = useState({ status: 'loading', label: 'Checking...' });

  useEffect(() => {
    const checkNeo4j = async () => {
      const res = await fetch('/api/memories/status');
      const data = await res.json();
      if (data.neo4j?.connected) {
        setNeo4jStatus({ status: 'connected', label: 'Connected' });
      } else {
        setNeo4jStatus({
          status: 'disconnected',
          label: data.neo4j?.error?.code || 'Disconnected',
        });
      }
    };

    const checkLocalAi = async () => {
      const res = await fetch('/api/ai/runtimes');
      const data = await res.json();
      const unavailable = { status: 'disconnected', label: 'Not available here' };
      // In Docker the runtimes are not managed here, but Ollama status is still reported.
      if (data.available === false || !data.splash?.state) {
        setSplashStatus(unavailable);
      } else {
        const view = splashStateView(data.splash.state);
        setSplashStatus({ status: view.badge, label: view.label });
      }
      if (!data.ollama) {
        setOllamaStatus(unavailable);
        return;
      }
      setOllamaStatus(
        data.ollama?.state === 'running'
          ? { status: 'connected', label: 'Running' }
          : { status: 'disconnected', label: 'Not running' }
      );
    };

    const checkChatAi = async () => {
      const res = await fetch('/api/ai/presets');
      const data = await res.json();
      const presetId = data.assignments?.chat?.preset;
      if (!presetId) {
        setChatAi({
          status: 'blocked',
          reason: 'No AI preset is assigned to chat.',
          fix: { kind: 'openSettings' },
        });
        return;
      }
      const readiness = data.presets?.[presetId]?.readiness;
      if (readiness?.ready) {
        setChatAi({ status: 'ready' });
      } else {
        setChatAi({
          status: 'blocked',
          reason: readiness?.reason || `Preset "${presetId}" is not ready.`,
          fix: readiness?.fix || { kind: 'openSettings' },
        });
      }
    };

    const checkIpfs = async () => {
      const res = await fetch('/api/ipfs/daemon/check');
      const data = await res.json();
      if (data.online) {
        const peerCount = data.peers || 0;
        setIpfsStatus({
          status: 'connected',
          label: peerCount > 0 ? `${peerCount} peers` : 'Online',
        });
      } else {
        setIpfsStatus({ status: 'disconnected', label: 'Offline' });
      }
    };

    checkNeo4j();
    checkLocalAi();
    checkChatAi();
    checkIpfs();
  }, []);

  const aiReady = chatAi.status === 'ready';

  return (
    <div className="space-y-6">
      {/* Hero Section */}
      <div className="card text-center py-8">
        <pre className="text-neon-gradient font-mono text-xs sm:text-sm leading-tight inline-block">
          {ASCII_VOID}
        </pre>
        <h1 className="text-2xl sm:text-3xl font-bold text-text-primary mt-4">
          Welcome to the Void
        </h1>
        <p className="text-text-secondary mt-2 max-w-md mx-auto">
          Your sovereign void server in the Clawed Code egregore
        </p>
      </div>

      {/* Service Status */}
      <div className="card">
        <h3 className="text-sm font-semibold text-text-primary mb-4 flex items-center gap-2">
          <Terminal className="w-4 h-4 text-accent" />
          Service Status
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="flex items-center justify-between p-3 rounded-lg bg-surface-secondary">
            <div className="flex items-center gap-3">
              <Database className="w-5 h-5 text-primary" />
              <div>
                <p className="text-sm font-medium text-text-primary">Neo4j Memory</p>
                <p className="text-xs text-text-secondary">Graph database</p>
              </div>
            </div>
            <StatusBadge status={neo4jStatus.status} label={neo4jStatus.label} />
          </div>
          <div className="p-3 rounded-lg bg-surface-secondary space-y-2" data-testid="local-ai">
            <div className="flex items-center gap-3">
              <Cpu className="w-5 h-5 text-highlight" />
              <div>
                <p className="text-sm font-medium text-text-primary">Local AI</p>
                <p className="text-xs text-text-secondary">Splash and Ollama</p>
              </div>
            </div>
            <div className="flex items-center justify-between" data-testid="local-ai-splash">
              <span className="text-xs text-text-secondary">Splash (chat)</span>
              <StatusBadge status={splashStatus.status} label={splashStatus.label} />
            </div>
            <div className="flex items-center justify-between" data-testid="local-ai-ollama">
              <span className="text-xs text-text-secondary">Ollama (embeddings)</span>
              <StatusBadge status={ollamaStatus.status} label={ollamaStatus.label} />
            </div>
          </div>
          <div className="flex items-center justify-between p-3 rounded-lg bg-surface-secondary">
            <div className="flex items-center gap-3">
              <HardDrive className="w-5 h-5 text-info" />
              <div>
                <p className="text-sm font-medium text-text-primary">IPFS</p>
                <p className="text-xs text-text-secondary">Distributed storage</p>
              </div>
            </div>
            <StatusBadge status={ipfsStatus.status} label={ipfsStatus.label} />
          </div>
        </div>
      </div>

      {/* Aggregate health: every subsystem, dismissible warnings, version */}
      <SystemHealthCard />

      {/* ASCII Cat Section */}
      <div className="card">
        <div className="flex flex-col sm:flex-row items-center gap-6">
          <pre className="text-accent/70 font-mono text-xs leading-tight">{ASCII_CAT}</pre>
          <div className="text-center sm:text-left">
            <h2 className="text-lg font-semibold text-text-primary">Ready to explore?</h2>
            <div className="mt-3 space-y-3">
              {neo4jStatus.status === 'disconnected' && (
                <p className="text-text-secondary text-sm" data-testid="neo4j-down-message">
                  Neo4j is not connected. Check your Docker services or native installation.
                </p>
              )}
              {aiReady && (
                <>
                  <p className="text-text-secondary text-sm">
                    Your chat preset is ready. Start a conversation with your egregore.
                  </p>
                  <Link to="/chat" className="btn btn-primary inline-flex items-center gap-2">
                    <MessageCircle className="w-4 h-4" />
                    Open Chat
                  </Link>
                </>
              )}
              {chatAi.status === 'blocked' && (
                <div data-testid="ai-not-ready">
                  <p className="text-text-secondary text-sm mb-3">{chatAi.reason}</p>
                  <Link
                    to="/settings/ai?view=setup"
                    className="btn btn-secondary inline-flex items-center gap-2"
                  >
                    <Settings className="w-4 h-4" />
                    {fixLabel(chatAi.fix)}
                  </Link>
                </div>
              )}
              {chatAi.status === 'loading' && (
                <p className="text-text-secondary text-sm">Checking service status...</p>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Quick Tips */}
      <div className="card">
        <h3 className="text-sm font-semibold text-text-primary mb-3 flex items-center gap-2">
          <Terminal className="w-4 h-4 text-accent" />
          Getting Started
        </h3>
        <ul className="space-y-2 text-sm text-text-secondary">
          <li className="flex items-start gap-2">
            <span className="text-accent">→</span>
            <span>
              <strong>Chat</strong> — Talk with your configured AI persona
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="text-accent">→</span>
            <span>
              <strong>Memories</strong> — Store and visualize knowledge in the graph
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="text-accent">→</span>
            <span>
              <strong>Templates</strong> — Create reusable prompts with variables
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="text-accent">→</span>
            <span>
              <strong>Settings</strong> — Configure Neo4j, themes, and more
            </span>
          </li>
        </ul>
      </div>
    </div>
  );
};

export default Dashboard;
