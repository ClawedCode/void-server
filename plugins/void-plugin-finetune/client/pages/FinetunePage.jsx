import React, { useCallback, useEffect, useState } from 'react';
import { GraduationCap } from 'lucide-react';
import { useVisibleRefetch } from '@void/hooks/useVisibleRefetch';
import { PageHeader, Tabs, Spinner } from '@void/components/ui';
import { usePluginApi } from '@void/contexts/PluginContext';
import DatasetsTab from '../components/DatasetsTab.jsx';
import TrainingTab from '../components/TrainingTab.jsx';
import JobsTab from '../components/JobsTab.jsx';

const TABS = [
  { id: 'datasets', label: 'Datasets' },
  { id: 'training', label: 'Training' },
  { id: 'jobs', label: 'Jobs' },
];

const EnvironmentBanner = ({ status }) => {
  const { environment, worker } = status;
  const local = environment.local;
  return (
    <div className="space-y-2">
      <div
        className={`${local.ready ? 'banner-success' : 'banner-info'} rounded-lg p-4 space-y-1`}
        role="status"
        data-testid="finetune-environment-banner"
      >
        <div className="flex flex-wrap items-center gap-2">
          <strong data-testid="finetune-local-state">
            {local.ready ? 'Local training available' : 'Export only on this machine'}
          </strong>
          {local.fake && (
            <span className="badge badge-warning" data-testid="finetune-fake-badge">
              Test trainer
            </span>
          )}
        </div>
        {local.fake && (
          <p className="text-sm">
            VOID_FINETUNE_FAKE_TRAINER is set: local jobs run a stand-in that prints fake progress, not Axolotl.
          </p>
        )}
        {!local.ready && <p className="text-sm">{local.reason}</p>}
      </div>
      {worker?.state !== 'running' && (
        <div className="banner-warning rounded-lg p-4 text-sm" role="status" data-testid="finetune-worker-banner">
          The plugin worker is {worker?.state || 'stopped'}: jobs stay queued until it runs. Check Settings › Features
          (Plugin workers).
        </div>
      )}
    </div>
  );
};

export default function FinetunePage() {
  const { request } = usePluginApi();
  const [status, setStatus] = useState(null);
  const [datasets, setDatasets] = useState([]);
  const [tab, setTab] = useState('datasets');

  const { refetch: refreshStatus } = useVisibleRefetch(
    () =>
      request('/status').then(data => {
        if (data) setStatus(data);
      }),
    { intervalMs: 15_000 }
  );

  const refreshDatasets = useCallback(
    () =>
      request('/datasets').then(data => {
        if (data) setDatasets(data.datasets);
      }),
    [request]
  );

  useEffect(() => {
    refreshDatasets();
  }, [refreshDatasets]);

  return (
    <div className="space-y-6" data-testid="finetune-page">
      <PageHeader
        icon={GraduationCap}
        title="Fine-tune"
        description="Turn your own chats and memories into a curated training dataset, then train a QLoRA adapter with Axolotl here or on a runner you configure."
      />

      {!status ? (
        <Spinner center label="Checking the training environment" showLabel />
      ) : (
        <>
          <EnvironmentBanner status={status} />
          <Tabs tabs={TABS} value={tab} onChange={setTab} label="Fine-tune sections" testId="finetune-tabs" />
          {tab === 'datasets' && <DatasetsTab datasets={datasets} refreshDatasets={refreshDatasets} />}
          {tab === 'training' && (
            <TrainingTab
              status={status}
              datasets={datasets}
              refreshStatus={refreshStatus}
              onLaunched={() => setTab('jobs')}
            />
          )}
          {tab === 'jobs' && <JobsTab ollamaCli={status.environment.ollama?.cli} />}
        </>
      )}
    </div>
  );
}
