import { FlaskConical, Layers, Scale } from 'lucide-react';
import { PageHeader, Tabs } from '@void/components/ui';
import StagingTab from './StagingTab';
import BalanceTab from './BalanceTab';

const TABS = [
  { id: 'staging', label: 'Staging', icon: Layers },
  { id: 'balance', label: 'Balance', icon: Scale }
];

// World lab: batch generation into staging (review, promote, discard) and balance play-throughs
export default function WorldLabPage() {
  return (
    <div className="space-y-4" data-testid="world-lab-page">
      <PageHeader
        icon={FlaskConical}
        title="World Lab"
        description="Generate worlds in batches and review them before they reach the library; balance-test any world with headless play-throughs."
      />
      <Tabs tabs={TABS} urlParam="tab" label="World lab sections">
        {tab => (tab === 'balance' ? <BalanceTab /> : <StagingTab />)}
      </Tabs>
    </div>
  );
}
