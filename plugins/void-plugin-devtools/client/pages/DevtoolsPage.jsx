import React, { useEffect, useState } from 'react';
import { Activity, Bot, GitBranch, Terminal } from 'lucide-react';
import { PageHeader, Tabs } from '@void/components/ui';
import { usePluginApi } from '@void/contexts/PluginContext';
import ProcessesTab from '../components/ProcessesTab';
import GitTab from '../components/GitTab';
import AgentTab from '../components/AgentTab';

const TABS = [
  { id: 'processes', label: 'Processes', icon: Activity },
  { id: 'git', label: 'Git', icon: GitBranch },
  { id: 'agent', label: 'Agent', icon: Bot },
];

const PANELS = { processes: ProcessesTab, git: GitTab, agent: AgentTab };

export default function DevtoolsPage() {
  const { request } = usePluginApi();
  const [status, setStatus] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    request('/status', { signal: controller.signal, failure: 'Could not load devtools' }).then(
      body => body && setStatus(body)
    );
    return () => controller.abort();
  }, [request]);

  return (
    <div className="space-y-4 min-w-0">
      <PageHeader
        icon={Terminal}
        title="Devtools"
        description="Processes of the server's user, git for the void-server checkout, and CLI agents in it. Owner only; every action is audited."
      />
      {status?.checkout?.isTestCheckout && (
        <div className="banner-warning rounded-lg p-3 text-sm" role="status" data-testid="devtools-test-checkout">
          <strong>Test checkout</strong>: git and the agent console use{' '}
          <span className="font-mono break-all">{status.checkout.root}</span>{' '}
          (VOID_TEST_CHECKOUT_DIR), not this server&apos;s checkout.
        </div>
      )}
      <Tabs tabs={TABS} urlParam="tab" label="Devtools sections">
        {active => {
          const Panel = PANELS[active];
          return <Panel status={status} />;
        }}
      </Tabs>
    </div>
  );
}
