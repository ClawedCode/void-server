import React from 'react';
import { useSearchParams } from 'react-router-dom';
import { Wand2, Layers, Server, Package, BarChart3, Gauge } from 'lucide-react';
import { Tabs } from '../ui';
import SetupTab from './SetupTab';
import PresetsTab from './PresetsTab';
import RuntimesTab from './RuntimesTab';
import SoftwareTab from './SoftwareTab';
import UsageTab from './UsageTab';
import QualityTab from './QualityTab';

const AI_VIEWS = [
  { id: 'setup', label: 'Setup', icon: Wand2, testId: 'ai-view-setup' },
  { id: 'presets', label: 'Presets', icon: Layers, testId: 'ai-view-presets' },
  { id: 'runtimes', label: 'Runtimes', icon: Server, testId: 'ai-view-runtimes' },
  { id: 'software', label: 'Software', icon: Package, testId: 'ai-view-software' },
  { id: 'usage', label: 'Usage', icon: BarChart3, testId: 'ai-view-usage' },
  { id: 'quality', label: 'Quality', icon: Gauge, testId: 'ai-view-quality' },
];

// ?view=<id> picks the sub-tab; an unknown or missing value shows Setup.
const AiSettings = () => {
  const [params, setParams] = useSearchParams();
  const requested = params.get('view');
  const view = AI_VIEWS.some(v => v.id === requested) ? requested : 'setup';

  const setView = id => setParams(id === 'setup' ? {} : { view: id });

  return (
    <div data-testid="ai-settings">
      <Tabs tabs={AI_VIEWS} value={view} onChange={setView} label="AI settings" testId="ai-views">
        {view === 'setup' && <SetupTab onNavigate={setView} />}
        {view === 'presets' && <PresetsTab />}
        {view === 'runtimes' && <RuntimesTab />}
        {view === 'software' && <SoftwareTab />}
        {view === 'usage' && <UsageTab />}
        {view === 'quality' && <QualityTab />}
      </Tabs>
    </div>
  );
};

export default AiSettings;
