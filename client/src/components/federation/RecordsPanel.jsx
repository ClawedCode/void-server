import { useCallback, useState } from 'react';
import { useVisibleRefetch } from '../../hooks/useVisibleRefetch';
import { LoadError, Spinner } from '../ui';
import { apiJson } from '../../utils/api';
import { statusAfterError } from '../memories/recordState.js';
import OwnRecordsCard from './OwnRecordsCard';
import MirroredRecordsCard from './MirroredRecordsCard';
import MirrorSettingsCard from './MirrorSettingsCard';
import RemotePinsCard from './RemotePinsCard';

const MIRROR_JOB = 'federation-record-mirror';
const POLL_WHILE_RUNNING_MS = 3000;

// The Records tab: your published records, their remote pins, the ones mirrored from peers and the mirror settings
const RecordsPanel = () => {
  const [running, setRunning] = useState(false);
  const load = useCallback(async signal => {
    const get = path => apiJson(path, { signal });
    const [mirror, own, jobs, status] = await Promise.all([
      get('/api/federation/records/mirror'),
      get('/api/federation/records/own'),
      get('/api/jobs'),
      // Whether records can be published here; a failed check means not available, with the server's reason
      get('/api/federation/records/status').catch(statusAfterError),
    ]);
    const job = (jobs.jobs || []).find(j => j.id === MIRROR_JOB);
    setRunning(Boolean(job?.running));
    return { mirror, own, job, status };
  }, []);
  // Polls only while the mirror job runs, so the page shows when it finishes
  const { data, error, loading, refetch } = useVisibleRefetch(load, {
    intervalMs: running ? POLL_WHILE_RUNNING_MS : null,
  });

  if (!data) {
    if (error && !loading) {
      return <LoadError title="Could not load records" error={error} onRetry={refetch} />;
    }
    return (
      <div className="flex items-center justify-center h-64">
        <Spinner size={32} inline className="text-void-fg-muted" />
      </div>
    );
  }

  return (
    <div className="space-y-4" data-testid="records-panel">
      {error && !loading && (
        <p className="text-sm text-error" role="alert">
          Refresh failed: {error.message}
        </p>
      )}
      <OwnRecordsCard own={data.own} status={data.status} onChanged={refetch} />
      <RemotePinsCard />
      <MirroredRecordsCard mirror={data.mirror} job={data.job} refetch={refetch} />
      <MirrorSettingsCard
        key={JSON.stringify(data.mirror.settings)}
        settings={data.mirror.settings}
        onSaved={refetch}
      />
    </div>
  );
};

export default RecordsPanel;
