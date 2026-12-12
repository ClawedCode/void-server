import { useCallback, useEffect, useState } from 'react';
import { Play, Scale, ShieldCheck, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { EmptyState, StatsCard, confirm } from '@void/components/ui';
import NumberInput from '../../components/NumberInput';
import ValidatorReport from './ValidatorReport';
import { usePluginApi } from '@void/contexts/PluginContext';
import { formatDelta, toggleCompare, OUTCOME_BADGE, POLICIES } from '../../lib/worldLab';

const worldKey = world => `${world.source}:${world.id}`;
const splitKey = key => {
  const at = key.indexOf(':');
  return { source: key.slice(0, at), id: key.slice(at + 1) };
};
const roomList = ids => (ids.length ? ids.join(', ') : 'none');

function RunForm({ worlds, busy, onRun, onCheck }) {
  const [form, setForm] = useState({ world: '', policy: 'explorer', seed: 1, maxSteps: 500 });
  const set = (key, value) => setForm(prev => ({ ...prev, [key]: value }));
  const world = form.world || (worlds[0] ? worldKey(worlds[0]) : '');
  const submit = e => {
    e.preventDefault();
    onRun({ ...splitKey(world), policy: form.policy, seed: form.seed, maxSteps: form.maxSteps });
  };
  return (
    <form onSubmit={submit} className="card space-y-3" data-testid="balance-run-form">
      <h2 className="text-lg font-bold text-text-primary">Play-through run</h2>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <div className="col-span-2">
          <label htmlFor="balance-world" className="form-label">World</label>
          <select id="balance-world" value={world} onChange={e => set('world', e.target.value)} className="form-input" data-testid="balance-world-select">
            {worlds.map(entry => (
              <option key={worldKey(entry)} value={worldKey(entry)}>
                {entry.source === 'staging' ? 'Staged · ' : ''}{entry.name}
              </option>
            ))}
          </select>
        </div>
        <div className="col-span-2">
          <label htmlFor="balance-policy" className="form-label">Policy</label>
          <select id="balance-policy" value={form.policy} onChange={e => set('policy', e.target.value)} className="form-input" data-testid="balance-policy-select">
            {POLICIES.map(policy => <option key={policy.value} value={policy.value}>{policy.label}: {policy.description}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="balance-seed" className="form-label">Seed</label>
          <NumberInput id="balance-seed" value={form.seed} min={0} max={2147483647} integer onChange={value => set('seed', value)} className="form-input" data-testid="balance-seed-input" />
        </div>
        <div>
          <label htmlFor="balance-steps" className="form-label">Max steps</label>
          <NumberInput id="balance-steps" value={form.maxSteps} min={1} max={2000} integer onChange={value => set('maxSteps', value)} className="form-input" data-testid="balance-steps-input" />
        </div>
      </div>
      <p className="text-xs text-text-tertiary">The same world, policy and seed always give the same run.</p>
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy || !world} className="btn btn-primary flex items-center gap-2" data-testid="balance-run-button">
          <Play className="w-4 h-4" /> {busy ? 'Running...' : 'Run'}
        </button>
        <button type="button" disabled={!world} onClick={() => onCheck(splitKey(world))} className="btn btn-secondary flex items-center gap-2" data-testid="balance-check-button">
          <ShieldCheck className="w-4 h-4" /> Validate world
        </button>
      </div>
    </form>
  );
}

function RunDetail({ run, onDelete }) {
  const { rooms, economy, loops } = run;
  return (
    <div className="card space-y-4" data-testid="balance-run-detail">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <span className={`badge ${OUTCOME_BADGE[run.outcome]}`} data-testid="balance-run-outcome">{run.outcome}</span>
            <span className="text-text-primary font-medium">{run.world.name}</span>
          </div>
          <p className="text-sm text-text-secondary">{run.policy} · seed {run.seed} · {run.endReason}</p>
        </div>
        <button type="button" onClick={onDelete} className="btn btn-danger btn-sm flex items-center gap-1" data-testid="balance-delete-button">
          <Trash2 className="w-4 h-4" /> Delete
        </button>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatsCard label="Steps to completion" value={run.stepsToCompletion ?? '—'} hint={`${run.steps} steps run`} />
        <StatsCard label="Rooms reached" value={`${rooms.reached}/${rooms.total}`} tone={rooms.unreachable.length ? 'warning' : 'primary'} />
        <StatsCard label="Softlocks" value={run.softlocks.length} tone={run.softlocks.length ? 'error' : 'success'} />
        <StatsCard label="Repeated states" value={loops.repeatedStates} hint={loops.mostVisitedRoom ? `${loops.mostVisitedRoom} entered ${loops.maxRoomVisits}x` : undefined} />
        <StatsCard label="XP gained" value={economy.xpGained} hint={`level ${economy.finalLevel}`} />
        <StatsCard label="Currency" value={economy.currency} />
        <StatsCard label="Items" value={`${economy.itemsCollected} found`} hint={`${economy.itemsPlaced} placed · ${economy.itemsUsed} used`} />
        <StatsCard label="Combat" value={`${economy.encountersDefeated}/${economy.encountersTotal} NPCs`} hint={`${economy.damageTaken} damage taken · ${economy.healing} healed · HP ${economy.hpEnd}/${economy.hpMax}`} />
      </div>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm md:grid-cols-2">
        <dt className="text-text-tertiary">Unreachable rooms</dt><dd className="text-text-secondary">{roomList(rooms.unreachable)}</dd>
        <dt className="text-text-tertiary">Rooms past a goal</dt><dd className="text-text-secondary">{roomList(rooms.beyondGoal)}</dd>
        <dt className="text-text-tertiary">Not visited</dt><dd className="text-text-secondary">{roomList(rooms.unvisited)}</dd>
        <dt className="text-text-tertiary">Softlock rooms (static)</dt><dd className="text-text-secondary">{roomList(run.staticSoftlockRooms)}</dd>
        <dt className="text-text-tertiary">Softlocks in this run</dt>
        <dd className="text-text-secondary">{run.softlocks.length ? run.softlocks.map(s => `step ${s.step} in ${s.room} (${s.reason})`).join('; ') : 'none'}</dd>
        <dt className="text-text-tertiary">Dead-end requirements</dt>
        <dd className="text-text-secondary">
          {run.deadEndRequirements.length
            ? run.deadEndRequirements.map(d => `${d.encounter} in ${d.room} needs ${d.requirement} (${d.sources.length ? `only in ${d.sources.join(', ')}` : 'none in the world'})`).join('; ')
            : 'none'}
        </dd>
      </dl>
      <section>
        <h3 className="font-bold text-text-primary mb-1">
          Move log {run.moveLogTruncated > 0 && <span className="text-sm font-normal text-text-tertiary">(first {run.moveLog.length}; {run.moveLogTruncated} more not kept)</span>}
        </h3>
        <div className="max-h-80 overflow-auto rounded border border-border">
          <table className="w-full text-xs font-mono" data-testid="balance-move-log">
            <thead className="sticky top-0 bg-surface-raised text-text-tertiary">
              <tr><th className="p-1 text-left">#</th><th className="p-1 text-left">Room</th><th className="p-1 text-left">Action</th><th className="p-1 text-left">Result</th><th className="p-1 text-right">HP</th></tr>
            </thead>
            <tbody>
              {run.moveLog.map(entry => (
                <tr key={entry.step} className="border-t border-border text-text-secondary">
                  <td className="p-1">{entry.step}</td>
                  <td className="p-1">{entry.room}{entry.to ? ` → ${entry.to}` : ''}</td>
                  <td className="p-1">{entry.action}</td>
                  <td className="p-1">{entry.event}</td>
                  <td className="p-1 text-right">{entry.hp}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function Comparison({ comparison }) {
  return (
    <div className="card space-y-2" data-testid="balance-comparison">
      <h2 className="font-bold text-text-primary">Comparison</h2>
      <p className="text-xs text-text-tertiary">
        A: {comparison.a.world.name} · {comparison.a.policy} · seed {comparison.a.seed} — B: {comparison.b.world.name} · {comparison.b.policy} · seed {comparison.b.seed}
      </p>
      <table className="w-full text-sm">
        <thead className="text-text-tertiary">
          <tr><th className="p-1 text-left">Metric</th><th className="p-1 text-right">A</th><th className="p-1 text-right">B</th><th className="p-1 text-right">B − A</th></tr>
        </thead>
        <tbody>
          {comparison.rows.map(row => (
            <tr key={row.key} className="border-t border-border text-text-secondary">
              <td className="p-1">{row.label}</td>
              <td className="p-1 text-right">{row.a ?? '—'}</td>
              <td className="p-1 text-right">{row.b ?? '—'}</td>
              <td className="p-1 text-right font-mono">{formatDelta(row.delta)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function BalanceTab() {
  const { request } = usePluginApi();
  const [worlds, setWorlds] = useState([]);
  const [runs, setRuns] = useState([]);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState(null);
  const [run, setRun] = useState(null);
  const [compare, setCompare] = useState([]);
  const [comparison, setComparison] = useState(null);
  const [report, setReport] = useState(null);

  const loadRuns = useCallback(() => request('/balance/runs').then(data => data && setRuns(data.runs)), [request]);

  useEffect(() => {
    request('/balance/worlds').then(data => data && setWorlds(data.worlds));
    loadRuns();
  }, [request, loadRuns]);

  useEffect(() => {
    if (!selected) return undefined;
    let live = true;
    request(`/balance/runs/${selected}`).then(data => {
      if (live && data) setRun(data.run);
    });
    return () => {
      live = false;
    };
  }, [request, selected]);

  const [a, b] = compare;
  useEffect(() => {
    if (!a || !b) return undefined;
    let live = true;
    request(`/balance/compare?a=${a}&b=${b}`).then(data => {
      if (live && data) setComparison(data);
    });
    return () => {
      live = false;
    };
  }, [request, a, b]);

  const startRun = async body => {
    setBusy(true);
    const data = await request('/balance/runs', { method: 'POST', body });
    setBusy(false);
    if (!data) return;
    toast.success(`Run finished: ${data.run.outcome} after ${data.run.steps} steps`);
    await loadRuns();
    setSelected(data.run.id);
  };

  const check = async ({ source, id }) => {
    const data = await request(`/balance/report?source=${source}&id=${encodeURIComponent(id)}`);
    if (data) setReport({ ...data.report, worldId: id });
  };

  const remove = async () => {
    const ok = await confirm({ title: 'Delete this run?', confirmLabel: 'Delete', danger: true });
    if (!ok || !(await request(`/balance/runs/${run.id}`, { method: 'DELETE' }))) return;
    toast.success('Run deleted');
    setCompare(prev => prev.filter(id => id !== run.id));
    setSelected(null);
    setRun(null);
    loadRuns();
  };

  return (
    <div className="space-y-4" data-testid="balance-tab">
      <RunForm worlds={worlds} busy={busy} onRun={startRun} onCheck={check} />
      {report && (
        <div className="card space-y-2">
          <h2 className="font-bold text-text-primary">Validator report · {report.worldId}</h2>
          <ValidatorReport report={report} testId="balance-report" />
        </div>
      )}
      <div className="card space-y-2">
        <h2 className="font-bold text-text-primary">Runs <span className="text-xs font-normal text-text-tertiary">tick two to compare</span></h2>
        {runs.length === 0 ? (
          <EmptyState compact icon={Scale} title="No runs yet" hint="Pick a world and a policy above and run it." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="balance-run-list">
              <thead className="text-text-tertiary">
                <tr>
                  <th className="p-1 text-left">Compare</th><th className="p-1 text-left">World</th><th className="p-1 text-left">Policy</th>
                  <th className="p-1 text-right">Seed</th><th className="p-1 text-left">Outcome</th><th className="p-1 text-right">Steps</th>
                  <th className="p-1 text-right">Rooms</th><th className="p-1 text-right">Softlocks</th><th className="p-1 text-right">Loops</th>
                </tr>
              </thead>
              <tbody>
                {runs.map(entry => (
                  <tr
                    key={entry.id}
                    onClick={() => setSelected(entry.id)}
                    className={`border-t border-border cursor-pointer text-text-secondary ${entry.id === selected ? 'bg-surface-raised' : 'hover:bg-surface-raised'}`}
                    data-testid={`balance-run-${entry.id}`}
                  >
                    <td className="p-1" onClick={e => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label={`Compare run ${entry.id}`}
                        checked={compare.includes(entry.id)}
                        onChange={() => setCompare(prev => toggleCompare(prev, entry.id))}
                        data-testid={`balance-compare-${entry.id}`}
                      />
                    </td>
                    <td className="p-1 text-text-primary">{entry.world.source === 'staging' ? 'Staged · ' : ''}{entry.world.name}</td>
                    <td className="p-1">{entry.policy}</td>
                    <td className="p-1 text-right font-mono">{entry.seed}</td>
                    <td className="p-1"><span className={`badge ${OUTCOME_BADGE[entry.outcome]}`}>{entry.outcome}</span></td>
                    <td className="p-1 text-right">{entry.steps}</td>
                    <td className="p-1 text-right">{entry.rooms.reached}/{entry.rooms.total}</td>
                    <td className="p-1 text-right">{entry.softlocks.length}</td>
                    <td className="p-1 text-right">{entry.loops.repeatedStates}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {compare.length === 2 && comparison && <Comparison comparison={comparison} />}
      {run && run.id === selected && <RunDetail run={run} onDelete={remove} />}
    </div>
  );
}
