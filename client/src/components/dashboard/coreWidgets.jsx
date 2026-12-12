import { Link } from 'react-router-dom';
import {
  Terminal,
  Database,
  Cpu,
  HardDrive,
  MessageCircle,
  Settings,
  Check,
  Circle,
  X,
  Loader,
} from 'lucide-react';
import { fixLabel } from '../ai/presetFilters';
import { splashStateView } from '../ai/splashState';
import { useVisibleRefetch } from '../../hooks/useVisibleRefetch';
import { apiJson } from '../../utils/api';
import { buildFirstSteps, chatAiView, firstStepsProgress } from '../../lib/firstSteps';

// The core dashboard widgets (ids listed in config/dashboardWidgets.js; mapped to these in WidgetBody.jsx). Each fetches what it shows, so any of
// them can be hidden or moved on its own.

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

const CHECKING = { status: 'loading', label: 'Checking...' };
const UNAVAILABLE = { status: 'disconnected', label: 'Unavailable' };

// A view of one status route: `checking` until it answers, `failed` when it fails
const useStatus = (url, view, { checking = CHECKING, failed = UNAVAILABLE } = {}) => {
  const { data, error } = useVisibleRefetch(signal => apiJson(url, { signal }));
  if (data !== undefined) return view(data);
  return error ? failed : checking;
};

const neo4jView = data =>
  data.neo4j?.connected
    ? { status: 'connected', label: 'Connected' }
    : { status: 'disconnected', label: data.neo4j?.error?.code || 'Disconnected' };

// Local AI: Splash (chat) and Ollama (embeddings), both from the runtimes status
const localAiView = data => {
  const unavailable = { status: 'disconnected', label: 'Not available here' };
  // In Docker the runtimes are not managed here, but Ollama status is still reported
  const splash =
    data.available === false || !data.splash?.state
      ? unavailable
      : (view => ({ status: view.badge, label: view.label }))(splashStateView(data.splash.state));
  const ollama = !data.ollama
    ? unavailable
    : data.ollama.state === 'running'
      ? { status: 'connected', label: 'Running' }
      : { status: 'disconnected', label: 'Not running' };
  return { splash, ollama };
};

const ipfsView = data =>
  data.online
    ? { status: 'connected', label: data.peers > 0 ? `${data.peers} peers` : 'Online' }
    : { status: 'disconnected', label: 'Offline' };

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

export const HeroWidget = () => (
  <div className="card text-center py-8">
    <pre className="text-neon-gradient font-mono text-xs sm:text-sm leading-tight inline-block">
      {ASCII_VOID}
    </pre>
    <h1 className="text-2xl sm:text-3xl font-bold text-text-primary mt-4">Welcome to the Void</h1>
    <p className="text-text-secondary mt-2 max-w-md mx-auto">
      Your sovereign void server in the Clawed Code egregore
    </p>
  </div>
);

export const ServiceStatusWidget = () => {
  const neo4j = useStatus('/api/memories/status', neo4jView);
  const { splash, ollama } = useStatus('/api/ai/runtimes', localAiView, {
    checking: { splash: CHECKING, ollama: CHECKING },
    failed: { splash: UNAVAILABLE, ollama: UNAVAILABLE },
  });
  const ipfs = useStatus('/api/ipfs/daemon/check', ipfsView);

  return (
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
          <StatusBadge status={neo4j.status} label={neo4j.label} />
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
            <StatusBadge status={splash.status} label={splash.label} />
          </div>
          <div className="flex items-center justify-between" data-testid="local-ai-ollama">
            <span className="text-xs text-text-secondary">Ollama (embeddings)</span>
            <StatusBadge status={ollama.status} label={ollama.label} />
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
          <StatusBadge status={ipfs.status} label={ipfs.label} />
        </div>
      </div>
    </div>
  );
};

export const ReadyWidget = () => {
  const neo4j = useStatus('/api/memories/status', neo4jView);
  const chatAi = useStatus('/api/ai/presets', chatAiView, {
    failed: {
      status: 'blocked',
      reason: 'The AI presets could not be read.',
      fix: { kind: 'openSettings' },
    },
  });

  return (
    <div className="card">
      <div className="flex flex-col sm:flex-row items-center gap-6">
        <pre className="text-accent/70 font-mono text-xs leading-tight">{ASCII_CAT}</pre>
        <div className="text-center sm:text-left">
          <h2 className="text-lg font-semibold text-text-primary">Ready to explore?</h2>
          <div className="mt-3 space-y-3">
            {neo4j.status === 'disconnected' && (
              <p className="text-text-secondary text-sm" data-testid="neo4j-down-message">
                Neo4j is not connected. Check your Docker services or native installation.
              </p>
            )}
            {chatAi.status === 'ready' && (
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
  );
};

// The path from a fresh install to a first chat and a first memory (lib/firstSteps.js). Each route is read
// when the card mounts and again when the browser tab is shown again, so coming back updates the list.
const STEP_VIEW = {
  done: { icon: Check, className: 'text-success', label: 'done' },
  todo: { icon: Circle, className: 'text-text-tertiary', label: 'to do' },
  checking: { icon: Loader, className: 'text-warning animate-spin', label: 'checking' },
};

const useRoute = url => {
  const { data, error } = useVisibleRefetch(signal => apiJson(url, { signal }));
  return { data, error };
};

export const FirstStepsWidget = () => {
  const steps = buildFirstSteps({
    neo4j: useRoute('/api/memories/status'),
    presets: useRoute('/api/ai/presets'),
    embedding: useRoute('/api/memories/embedding/status'),
    chats: useRoute('/api/chat'),
    memories: useRoute('/api/memories/stats'),
  });
  const { done, total, checking } = firstStepsProgress(steps);

  return (
    <div className="card" data-testid="first-steps">
      <h3 className="text-sm font-semibold text-text-primary mb-3 flex flex-wrap items-center gap-2">
        <Terminal className="w-4 h-4 text-accent" />
        Getting Started
        {!checking && (
          <span className="ml-auto text-xs font-normal text-text-secondary">
            {done} of {total} done
          </span>
        )}
      </h3>
      <ol className="space-y-3">
        {steps.map(({ id, title, state, detail, link }) => {
          const { icon: Icon, className, label } = STEP_VIEW[state];
          return (
            <li
              key={id}
              className="flex items-start gap-2"
              data-testid={`first-step-${id}`}
              data-state={state}
            >
              <Icon className={`w-4 h-4 mt-0.5 flex-shrink-0 ${className}`} aria-hidden="true" />
              <div className="min-w-0 text-sm">
                <p className={state === 'done' ? 'text-text-secondary' : 'text-text-primary'}>
                  {title}
                  <span className="sr-only"> ({label})</span>
                </p>
                <p className="text-xs text-text-secondary break-words">{detail}</p>
                {link && (
                  <Link to={link.to} className="text-xs text-accent underline">
                    {link.label}
                  </Link>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {!checking && done === total && (
        <p className="mt-3 text-xs text-text-secondary">
          All set. You can hide this card with Edit layout.
        </p>
      )}
    </div>
  );
};
