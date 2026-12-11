import React, { useCallback, useEffect, useState } from 'react';
import {
  Clock,
  Play,
  Pencil,
  RotateCw,
  ToggleLeft,
  ToggleRight,
  AlertTriangle,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { apiJson } from '../utils/api';
import { startInterval } from '../utils/interval';
import {
  describeSchedule,
  formatDuration,
  relativeTime,
  WEEKDAY_LABELS,
} from '../utils/schedule-text';

const IDLE_REFRESH_MS = 15000;
const BUSY_REFRESH_MS = 3000;
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

const RESULT_BADGES = {
  ok: ['badge-success', 'ok'],
  error: ['badge-danger', 'error'],
  interrupted: ['badge-warning', 'interrupted'],
};

const ownerLabel = owner => (owner === 'core' ? 'core' : owner.replace(/^void-plugin-/, ''));
const jobUrl = id => `/api/jobs/${encodeURIComponent(id)}`;
const localTime = iso => (iso ? new Date(iso).toLocaleString() : '');

// Inline editor: trigger text plus optional day-of-week and quiet-hour filters.
const ScheduleEditor = ({ job, onSave, onCancel, saving }) => {
  const [trigger, setTrigger] = useState(job.trigger);
  const [days, setDays] = useState(job.schedule.days || ALL_DAYS);
  const [quietOn, setQuietOn] = useState(Boolean(job.schedule.quietHours));
  const [quietStart, setQuietStart] = useState(job.schedule.quietHours?.start || '22:00');
  const [quietEnd, setQuietEnd] = useState(job.schedule.quietHours?.end || '07:00');

  const toggleDay = day =>
    setDays(current =>
      current.includes(day)
        ? current.filter(d => d !== day)
        : [...current, day].sort((a, b) => a - b)
    );

  const submit = e => {
    e.preventDefault();
    if (!days.length) return toast.error('Pick at least one day');
    onSave({
      trigger,
      ...(days.length < ALL_DAYS.length && { days }),
      ...(quietOn && { quietHours: { start: quietStart, end: quietEnd } }),
    });
  };

  return (
    <form
      onSubmit={submit}
      className="mt-3 space-y-3 rounded-lg border border-border bg-surface-raised p-3"
    >
      <div>
        <label className="form-label" htmlFor={`job-schedule-${job.id}`}>
          Schedule
        </label>
        <input
          id={`job-schedule-${job.id}`}
          data-testid={`job-schedule-input-${job.id}`}
          className="form-input w-full font-mono"
          value={trigger}
          onChange={e => setTrigger(e.target.value)}
          placeholder="0 2 * * *"
        />
        <p className="text-xs text-text-tertiary mt-1">
          A cron expression (minute hour day month weekday), <code>every 5m</code> /{' '}
          <code>every 2h</code> / <code>every 1d</code>, <code>daily 02:00-04:00</code> for a random
          time in a window, or <code>manual</code>.
        </p>
      </div>

      <div>
        <span className="form-label">Days</span>
        <div className="flex flex-wrap gap-1">
          {ALL_DAYS.map(day => (
            <button
              key={day}
              type="button"
              data-testid={`job-day-${job.id}-${day}`}
              aria-pressed={days.includes(day)}
              onClick={() => toggleDay(day)}
              className={`px-2 py-1 text-xs rounded border transition-colors ${
                days.includes(day)
                  ? 'border-primary text-primary bg-primary/10'
                  : 'border-border text-text-secondary hover:text-text-primary'
              }`}
            >
              {WEEKDAY_LABELS[day]}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="flex items-center gap-2 text-text-secondary">
          <input
            type="checkbox"
            data-testid={`job-quiet-toggle-${job.id}`}
            checked={quietOn}
            onChange={e => setQuietOn(e.target.checked)}
          />
          Quiet hours
        </label>
        {quietOn && (
          <>
            <input
              type="time"
              className="form-input"
              data-testid={`job-quiet-start-${job.id}`}
              value={quietStart}
              onChange={e => setQuietStart(e.target.value)}
            />
            <span className="text-text-tertiary">to</span>
            <input
              type="time"
              className="form-input"
              data-testid={`job-quiet-end-${job.id}`}
              value={quietEnd}
              onChange={e => setQuietEnd(e.target.value)}
            />
          </>
        )}
      </div>

      <div className="flex gap-2">
        <button
          type="submit"
          className="btn btn-primary"
          data-testid={`job-save-${job.id}`}
          disabled={saving}
        >
          Save schedule
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          data-testid={`job-cancel-${job.id}`}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </form>
  );
};

const LastRun = ({ job, now }) => {
  if (job.running) {
    return (
      <span className="flex items-center gap-1 text-info">
        <RotateCw className="w-3 h-3 animate-spin" />
        Running, started {relativeTime(job.runningSince, now)}
      </span>
    );
  }
  if (!job.lastRun) return <span className="text-text-tertiary">Never</span>;
  const [badgeClass, label] = RESULT_BADGES[job.lastResult] || ['badge-info', job.lastResult];
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span title={localTime(job.lastRun)}>{relativeTime(job.lastRun, now)}</span>
      <span className="text-text-tertiary">{formatDuration(job.lastDurationMs)}</span>
      <span className={`badge ${badgeClass}`}>{label}</span>
    </span>
  );
};

const NextRun = ({ job, now }) => {
  if (!job.enabled) return <span className="text-text-tertiary">Paused</span>;
  // Its optional feature is off (Settings › Features); it resumes when the feature is back on
  if (job.suspended) return <span className="text-text-tertiary">Suspended: {job.suspended}</span>;
  if (job.deferred) return <span className="text-warning">Deferred: {job.deferred}</span>;
  if (!job.nextRun) return <span className="text-text-tertiary">Not scheduled</span>;
  return <span title={localTime(job.nextRun)}>{relativeTime(job.nextRun, now)}</span>;
};

// Settings → Jobs: every scheduled job (core and plugin) with its schedule, last and next run,
// an enable toggle, Run now and a schedule editor.
const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

const JobsSettings = () => {
  const [jobs, setJobs] = useState(null);
  const [serverZone, setServerZone] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [busy, setBusy] = useState({});
  const [editing, setEditing] = useState(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(
    () =>
      apiJson('/api/jobs').then(
        data => {
          setJobs(data.jobs);
          setServerZone(data.timeZone || null);
          setLoadError(null);
          setNow(Date.now());
        },
        error => setLoadError(error.message)
      ),
    []
  );

  const anyRunning = Boolean(jobs?.some(job => job.running));

  useEffect(() => {
    load();
    window.addEventListener('void:owner-changed', load);
    return () => window.removeEventListener('void:owner-changed', load);
  }, [load]);

  useEffect(() => {
    return startInterval(load, anyRunning ? BUSY_REFRESH_MS : IDLE_REFRESH_MS);
  }, [load, anyRunning]);

  const act = async (id, action, request, success) => {
    setBusy(current => ({ ...current, [id]: action }));
    const result = await request().then(
      data => ({ data }),
      error => ({ error })
    );
    setBusy(current => {
      const next = { ...current };
      delete next[id];
      return next;
    });
    if (result.error) {
      toast.error(result.error.message);
      return false;
    }
    toast.success(success);
    await load();
    return true;
  };

  const toggle = job =>
    act(
      job.id,
      'toggle',
      () => apiJson(jobUrl(job.id), { method: 'PATCH', body: { enabled: !job.enabled } }),
      `${job.name} ${job.enabled ? 'paused' : 'enabled'}`
    );

  const runNow = job =>
    act(
      job.id,
      'run',
      () => apiJson(`${jobUrl(job.id)}/run`, { method: 'POST' }),
      `${job.name} started`
    );

  const saveSchedule = (job, schedule) =>
    act(
      job.id,
      'save',
      () => apiJson(jobUrl(job.id), { method: 'PATCH', body: { schedule } }),
      `${job.name} rescheduled`
    ).then(ok => ok && setEditing(null));

  return (
    <div className="card" data-testid="jobs-settings">
      <h3 className="text-lg font-medium text-text-primary mb-1 flex items-center gap-2">
        <Clock className="w-5 h-5" />
        Scheduled jobs
      </h3>
      <p className="text-sm text-text-secondary mb-4">
        Recurring work run by the server and by plugins. Schedules use the server&apos;s time zone
        {serverZone ? ` (${serverZone})` : ''}; a run missed while the server was down happens
        shortly after it starts again.
      </p>
      {serverZone && serverZone !== browserZone && (
        <p className="text-sm text-warning mb-4">
          The server runs in {serverZone} but this browser is in {browserZone}: a job set for 02:00
          runs at 02:00 {serverZone}. Next-run times below are shown in your local time.
        </p>
      )}

      {loadError && (
        <p className="text-sm text-error flex items-center gap-2 mb-3">
          <AlertTriangle className="w-4 h-4" />
          Could not load jobs: {loadError}
        </p>
      )}

      {jobs === null && !loadError && <p className="text-sm text-text-secondary">Loading…</p>}

      {jobs?.length === 0 && (
        <p className="text-sm text-text-secondary">
          No jobs yet. Jobs appear once their service starts (federation jobs, for example, start
          with federation).
        </p>
      )}

      {jobs?.length > 0 && (
        <ul className="divide-y divide-border" data-testid="job-list">
          {jobs.map(job => (
            <li key={job.id} className="py-3" data-testid={`job-item-${job.id}`}>
              <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-text-primary">{job.name}</span>
                    <span
                      className={`badge ${job.owner === 'core' ? 'badge-success' : 'badge-info'}`}
                    >
                      {ownerLabel(job.owner)}
                    </span>
                    <span className="text-xs font-mono text-text-tertiary">{job.id}</span>
                    {job.suspended && (
                      <span className="badge badge-warning" data-testid={`job-suspended-${job.id}`}>
                        feature off
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-text-secondary" title={job.trigger}>
                    {describeSchedule(job.schedule)}
                  </p>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                    <dt className="text-text-tertiary">Last run</dt>
                    <dd className="text-text-primary">
                      <LastRun job={job} now={now} />
                    </dd>
                    <dt className="text-text-tertiary">Next run</dt>
                    <dd className="text-text-primary">
                      <NextRun job={job} now={now} />
                    </dd>
                  </dl>
                  {job.lastResult === 'error' && job.lastError && !job.running && (
                    <p className="text-xs text-error break-words">{job.lastError}</p>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    data-testid={`job-toggle-${job.id}`}
                    role="switch"
                    aria-checked={job.enabled}
                    onClick={() => toggle(job)}
                    disabled={Boolean(busy[job.id])}
                    className={`p-2 rounded-lg transition-colors ${
                      job.enabled
                        ? 'text-success hover:text-text-secondary'
                        : 'text-text-secondary hover:text-success'
                    }`}
                    title={job.enabled ? 'Pause' : 'Enable'}
                  >
                    {busy[job.id] === 'toggle' ? (
                      <RotateCw className="w-5 h-5 animate-spin" />
                    ) : job.enabled ? (
                      <ToggleRight className="w-5 h-5" />
                    ) : (
                      <ToggleLeft className="w-5 h-5" />
                    )}
                  </button>
                  <button
                    data-testid={`job-run-${job.id}`}
                    className="btn btn-secondary flex items-center gap-1"
                    onClick={() => runNow(job)}
                    disabled={job.running || Boolean(busy[job.id])}
                  >
                    <Play className="w-4 h-4" />
                    Run now
                  </button>
                  <button
                    data-testid={`job-edit-${job.id}`}
                    className="p-2 rounded-lg text-text-secondary hover:text-primary transition-colors disabled:opacity-40"
                    onClick={() => setEditing(editing === job.id ? null : job.id)}
                    disabled={!job.scheduleEditable}
                    title={
                      job.scheduleEditable
                        ? 'Edit schedule'
                        : 'This job is scheduled from its own settings'
                    }
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {editing === job.id && (
                <ScheduleEditor
                  job={job}
                  saving={busy[job.id] === 'save'}
                  onSave={schedule => saveSchedule(job, schedule)}
                  onCancel={() => setEditing(null)}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

export default JobsSettings;
