import React from 'react';
import { useSearchParams } from 'react-router-dom';
import { Wand2, Layers, Server, Package, BarChart3 } from 'lucide-react';
import SetupTab from './SetupTab';
import PresetsTab from './PresetsTab';
import RuntimesTab from './RuntimesTab';
import SoftwareTab from './SoftwareTab';
import UsageTab from './UsageTab';

const AI_VIEWS = [
  { id: 'setup', label: 'Setup', icon: Wand2 },
  { id: 'presets', label: 'Presets', icon: Layers },
  { id: 'runtimes', label: 'Runtimes', icon: Server },
  { id: 'software', label: 'Software', icon: Package },
  { id: 'usage', label: 'Usage', icon: BarChart3 },
];

const AiSettings = () => {
  const [params, setParams] = useSearchParams();
  const requested = params.get('view');
  const view = AI_VIEWS.some(v => v.id === requested) ? requested : 'setup';

  const setView = id => setParams(id === 'setup' ? {} : { view: id });

  return (
    <div className="space-y-4" data-testid="ai-settings">
      <div className="flex gap-1 flex-wrap" role="tablist">
        {AI_VIEWS.map(({ id, label, icon }) => (
          <button
            key={id}
            role="tab"
            aria-selected={view === id}
            data-testid={`ai-view-${id}`}
            onClick={() => setView(id)}
            className={`px-3 py-1.5 rounded-lg text-sm flex items-center gap-2 transition-colors ${
              view === id
                ? 'bg-[var(--color-primary)]/15 text-[var(--color-primary)]'
                : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
            }`}
          >
            {React.createElement(icon, { className: 'w-4 h-4' })}
            {label}
          </button>
        ))}
      </div>

      {view === 'setup' && <SetupTab onNavigate={setView} />}
      {view === 'presets' && <PresetsTab />}
      {view === 'runtimes' && <RuntimesTab />}
      {view === 'software' && <SoftwareTab />}
      {view === 'usage' && <UsageTab />}
    </div>
  );
};

export default AiSettings;
