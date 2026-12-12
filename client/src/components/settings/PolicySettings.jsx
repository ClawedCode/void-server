import React, { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import {
  ShieldCheck,
  Plus,
  Pencil,
  Trash2,
  FlaskConical,
  BarChart3,
  RefreshCw,
} from 'lucide-react';
import { apiJson } from '../../utils/api';
import { Modal, CustomSelect, ToggleSwitch, StatsCard, EmptyState, Spinner, confirm } from '../ui';
import {
  FLAG_OPTIONS,
  emptyForm,
  formFromRule,
  ruleFromForm,
  highlightSegments,
} from '../policy/policyView';

const ACTION_OPTIONS = [
  { value: 'flag', label: 'Flag', description: 'Let the reply through and record the violation' },
  {
    value: 'revise',
    label: 'Revise',
    description: 'Ask the model to rewrite the reply, up to 2 times',
  },
  { value: 'block', label: 'Block', description: 'Replace the reply with a neutral refusal' },
];
const ACTION_BADGES = { flag: 'badge-info', revise: 'badge-warning', block: 'badge-danger' };
const SURFACE_LABELS = {
  chat: 'Chat replies',
  plugins: 'Plugin AI calls',
  discord: 'Discord presence drafts',
};
const SEGMENT_CLASSES = {
  match: 'bg-error/20 text-error rounded-sm',
  excepted: 'bg-success/10 text-success rounded-sm line-through',
  disabled: 'bg-surface-raised text-text-tertiary rounded-sm underline',
};

const CheckboxGroup = ({ legend, options, value, onChange, testId }) => (
  <fieldset data-testid={testId}>
    <legend className="form-label">{legend}</legend>
    <div className="flex flex-wrap gap-x-4 gap-y-1">
      {options.map(option => (
        <label
          key={option.value}
          className="inline-flex items-center gap-1.5 text-sm text-text-secondary"
        >
          <input
            type="checkbox"
            checked={value.includes(option.value)}
            onChange={e =>
              onChange(
                e.target.checked ? [...value, option.value] : value.filter(v => v !== option.value)
              )
            }
            data-testid={`${testId}-${option.value}`}
          />
          {option.label}
        </label>
      ))}
    </div>
  </fieldset>
);

// Add or edit one rule; onSave resolves true when the server accepted the whole list.
const RuleModal = ({ open, rule, onClose, onSave }) => {
  const [form, setForm] = useState(emptyForm());
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setForm(rule ? formFromRule(rule) : emptyForm());
  }, [open, rule]);

  const set = patch => setForm(current => ({ ...current, ...patch }));
  const invalid = !form.name.trim() || !form.pattern || !form.appliesTo.length;

  const submit = async e => {
    e.preventDefault();
    setSaving(true);
    const ok = await onSave(ruleFromForm(form, rule?.id));
    setSaving(false);
    if (ok) onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={rule ? `Edit rule: ${rule.name}` : 'Add rule'}
      description="A regular expression checked against model output. Patterns are tested on save: ones that could backtrack catastrophically are refused."
      size="lg"
      testId="modal-policy-rule"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="policy-rule-form"
            className="btn btn-primary"
            disabled={invalid || saving}
            data-testid="policy-rule-save"
          >
            {saving ? 'Saving…' : 'Save rule'}
          </button>
        </>
      }
    >
      <form id="policy-rule-form" onSubmit={submit} className="space-y-4">
        <div>
          <label className="form-label" htmlFor="policy-rule-name">
            Name
          </label>
          <input
            id="policy-rule-name"
            className="form-input w-full"
            value={form.name}
            maxLength={80}
            onChange={e => set({ name: e.target.value })}
            placeholder="No phone numbers"
            data-testid="policy-rule-name-input"
          />
        </div>
        <div>
          <label className="form-label" htmlFor="policy-rule-pattern">
            Pattern
          </label>
          <input
            id="policy-rule-pattern"
            className="form-input w-full font-mono"
            value={form.pattern}
            maxLength={500}
            onChange={e => set({ pattern: e.target.value })}
            placeholder="\b\d{3}-\d{4}\b"
            data-testid="policy-rule-pattern-input"
          />
        </div>
        <CheckboxGroup
          legend="Flags"
          options={FLAG_OPTIONS}
          value={form.flags}
          onChange={flags => set({ flags })}
          testId="policy-rule-flags"
        />
        <div>
          <label className="form-label" htmlFor="policy-rule-exceptions">
            Exceptions (one pattern per line)
          </label>
          <textarea
            id="policy-rule-exceptions"
            className="form-input w-full font-mono text-sm"
            rows={3}
            value={form.exceptionsText}
            onChange={e => set({ exceptionsText: e.target.value })}
            placeholder="office line 555-0100"
            data-testid="policy-rule-exceptions-input"
          />
          <p className="text-xs text-text-tertiary mt-1">
            A match that lies inside a match of an exception is allowed.
          </p>
        </div>
        <CheckboxGroup
          legend="Applies to"
          options={Object.entries(SURFACE_LABELS).map(([value, label]) => ({ value, label }))}
          value={form.appliesTo}
          onChange={appliesTo => set({ appliesTo })}
          testId="policy-rule-surfaces"
        />
        <div>
          <span className="form-label">Action</span>
          <CustomSelect
            options={ACTION_OPTIONS}
            value={form.action}
            onChange={action => set({ action })}
            label="Action"
            testId="policy-rule-action"
          />
        </div>
        <ToggleSwitch
          label="Enabled"
          enabled={form.enabled}
          onChange={enabled => set({ enabled })}
          testId="policy-rule-enabled"
        />
      </form>
    </Modal>
  );
};

const RuleRow = ({ rule, onToggle, onEdit, onDelete }) => (
  <li
    className="p-3 rounded-lg bg-surface-raised flex flex-col sm:flex-row sm:items-start gap-3"
    data-testid={`policy-rule-${rule.id}`}
  >
    <div className="flex-1 min-w-0 space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-text-primary">{rule.name}</span>
        <span className={`badge ${ACTION_BADGES[rule.action]}`}>{rule.action}</span>
        {rule.appliesTo.map(s => (
          <span key={s} className="badge badge-secondary">
            {s}
          </span>
        ))}
      </div>
      <code className="block text-xs text-text-secondary break-all">
        /{rule.pattern}/{rule.flags}
      </code>
      {rule.exceptions.length > 0 && (
        <p className="text-xs text-text-tertiary">
          {rule.exceptions.length} exception{rule.exceptions.length === 1 ? '' : 's'}
        </p>
      )}
    </div>
    <div className="flex items-center gap-2 shrink-0">
      <ToggleSwitch
        label="Enabled"
        enabled={rule.enabled}
        onChange={onToggle}
        testId={`policy-rule-toggle-${rule.id}`}
      />
      <button
        type="button"
        className="btn btn-secondary text-xs inline-flex items-center gap-1"
        onClick={onEdit}
        data-testid={`policy-rule-edit-${rule.id}`}
      >
        <Pencil className="w-3.5 h-3.5" />
        Edit
      </button>
      <button
        type="button"
        className="btn btn-danger text-xs inline-flex items-center gap-1"
        onClick={onDelete}
        data-testid={`policy-rule-delete-${rule.id}`}
      >
        <Trash2 className="w-3.5 h-3.5" />
        Delete
      </button>
    </div>
  </li>
);

const TestBox = ({ rules }) => {
  const [text, setText] = useState('');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const names = Object.fromEntries(rules.map(r => [r.id, r.name]));

  const run = async () => {
    setBusy(true);
    const data = await apiJson('/api/policy/test', { method: 'POST', body: { text } }).catch(
      err => {
        toast.error(`Test failed: ${err.message}`);
        return null;
      }
    );
    setBusy(false);
    if (data) setResult({ text, ...data });
  };

  return (
    <div className="card space-y-3" data-testid="policy-test">
      <h3 className="text-lg font-medium text-text-primary flex items-center gap-2">
        <FlaskConical className="w-5 h-5" />
        Test
      </h3>
      <p className="text-sm text-text-secondary">
        Run sample text through every rule, enabled or not. Nothing is logged.
      </p>
      <textarea
        className="form-input w-full text-sm"
        rows={4}
        value={text}
        maxLength={20000}
        onChange={e => setText(e.target.value)}
        placeholder="Paste a reply to check"
        data-testid="policy-test-input"
      />
      <button
        type="button"
        className="btn btn-primary text-sm"
        onClick={run}
        disabled={busy || !text}
        data-testid="policy-test-run"
      >
        {busy ? 'Testing…' : 'Test'}
      </button>
      {result && (
        <div className="space-y-2" data-testid="policy-test-result">
          <p
            className="whitespace-pre-wrap text-sm rounded border border-border p-3 bg-surface"
            data-testid="policy-test-highlight"
          >
            {highlightSegments(result.text, result.matches).map((segment, i) =>
              segment.kind === 'plain' ? (
                <span key={i}>{segment.text}</span>
              ) : (
                <mark
                  key={i}
                  className={SEGMENT_CLASSES[segment.kind]}
                  title={`${segment.ruleIds.map(id => names[id] || id).join(', ')} (${segment.kind})`}
                  data-testid={`policy-test-${segment.kind}`}
                >
                  {segment.text}
                </mark>
              )
            )}
          </p>
          <p className="text-sm text-text-secondary" data-testid="policy-test-summary">
            {result.violations.length === 0
              ? 'No enabled rule is broken.'
              : result.violations.map(v => `${v.name}: ${v.count} (${v.action})`).join(' · ')}
          </p>
        </div>
      )}
    </div>
  );
};

const StatsSection = ({ stats, violations, rules, onRefresh }) => {
  const names = Object.fromEntries(rules.map(r => [r.id, r.name]));
  const month = stats?.windows.find(w => w.id === '30d');
  return (
    <div className="card space-y-4" data-testid="policy-stats">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-lg font-medium text-text-primary flex items-center gap-2">
          <BarChart3 className="w-5 h-5" />
          Violations
        </h3>
        <button
          type="button"
          className="btn btn-secondary text-xs inline-flex items-center gap-1.5"
          onClick={onRefresh}
          data-testid="policy-stats-refresh"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </button>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {(stats?.windows || []).map(w => (
          <StatsCard
            key={w.id}
            label={`Last ${w.id}`}
            value={w.total}
            tone={w.total ? 'warning' : 'success'}
            hint={Object.entries(w.byAction)
              .map(([action, n]) => `${n} ${action}`)
              .join(' · ')}
            testId={`policy-stats-${w.id}`}
          />
        ))}
      </div>
      {month && Object.keys(month.byRule).length > 0 && (
        <ul className="text-sm space-y-1" data-testid="policy-stats-by-rule">
          {Object.entries(month.byRule).map(([id, n]) => (
            <li key={id} className="flex justify-between gap-2">
              <span className="text-text-secondary">{names[id] || `${id} (deleted)`}</span>
              <span className="text-text-primary">{n}</span>
            </li>
          ))}
        </ul>
      )}
      <div>
        <h4 className="text-sm font-medium text-text-primary mb-2">Recent</h4>
        {violations.length === 0 ? (
          <p className="text-sm text-text-tertiary">No violations recorded.</p>
        ) : (
          <ul className="text-xs space-y-1" data-testid="policy-violations">
            {violations.map((v, i) => (
              <li key={`${v.ts}-${i}`} className="flex flex-wrap gap-x-3 text-text-secondary">
                <span>{new Date(v.ts).toLocaleString()}</span>
                <span className="text-text-primary">{names[v.ruleId] || v.ruleId}</span>
                <span>{v.surface}</span>
                <span className={`badge ${ACTION_BADGES[v.action] || 'badge-secondary'}`}>
                  {v.action}
                </span>
                {v.attempt > 0 && (
                  <span>
                    after {v.attempt} revision{v.attempt === 1 ? '' : 's'}
                  </span>
                )}
                <span>{v.length} chars</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};

/**
 * Settings › Policy: output rules checked against chat replies and plugin AI calls
 * (GET/PUT /api/policy/rules), a Test box, and violation counts and recent violations.
 */
const PolicySettings = () => {
  const [rules, setRules] = useState(null);
  const [stats, setStats] = useState(null);
  const [violations, setViolations] = useState([]);
  const [editing, setEditing] = useState(null); // { rule } (rule null for a new one)

  const loadStats = useCallback(async () => {
    const [s, v] = await Promise.all([
      apiJson('/api/policy/stats'),
      apiJson('/api/policy/violations?limit=20'),
    ]).catch(err => {
      toast.error(`Could not load violations: ${err.message}`);
      return [null, null];
    });
    if (s) setStats(s);
    if (v) setViolations(v.violations);
  }, []);

  useEffect(() => {
    apiJson('/api/policy/rules')
      .then(data => setRules(data.rules))
      .catch(err => toast.error(`Could not load policy rules: ${err.message}`));
    loadStats();
  }, [loadStats]);

  const save = async next => {
    const data = await apiJson('/api/policy/rules', { method: 'PUT', body: { rules: next } }).catch(
      err => {
        toast.error(err.message);
        return null;
      }
    );
    if (!data) return false;
    setRules(data.rules);
    toast.success('Policy rules saved');
    return true;
  };

  const saveRule = rule =>
    save(rule.id ? rules.map(r => (r.id === rule.id ? rule : r)) : [...rules, rule]);

  const remove = async rule => {
    const ok = await confirm({
      title: `Delete rule "${rule.name}"?`,
      body: 'Its recorded violations stay in the log.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (ok) await save(rules.filter(r => r.id !== rule.id));
  };

  return (
    <div className="space-y-6" data-testid="policy-settings">
      <div className="card space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-medium text-text-primary flex items-center gap-2">
              <ShieldCheck className="w-5 h-5" />
              Output policy
            </h3>
            <p className="text-sm text-text-secondary mt-1">
              Rules checked against chat replies and plugin AI calls before you or the plugin see
              them. With no enabled rule for a surface nothing runs. Violations are logged as rule,
              time and length only, never the text. Rule changes are recorded in Logs › Audit.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-primary text-sm inline-flex items-center gap-1.5 shrink-0"
            onClick={() => setEditing({ rule: null })}
            disabled={!rules}
            data-testid="policy-add-rule"
          >
            <Plus className="w-4 h-4" />
            Add rule
          </button>
        </div>

        {!rules && <Spinner center label="Loading rules" />}
        {rules && rules.length === 0 && (
          <EmptyState
            icon={ShieldCheck}
            title="No rules"
            hint="Replies pass through unchanged until you add one."
            compact
          />
        )}
        {rules && rules.length > 0 && (
          <ul className="space-y-2" data-testid="policy-rule-list">
            {rules.map(rule => (
              <RuleRow
                key={rule.id}
                rule={rule}
                onToggle={enabled => saveRule({ ...rule, enabled })}
                onEdit={() => setEditing({ rule })}
                onDelete={() => remove(rule)}
              />
            ))}
          </ul>
        )}
      </div>

      <TestBox rules={rules || []} />

      <StatsSection
        stats={stats}
        violations={violations}
        rules={rules || []}
        onRefresh={loadStats}
      />

      <RuleModal
        open={Boolean(editing)}
        rule={editing?.rule || null}
        onClose={() => setEditing(null)}
        onSave={saveRule}
      />
    </div>
  );
};

export default PolicySettings;
