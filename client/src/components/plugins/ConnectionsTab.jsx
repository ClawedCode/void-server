import { useState } from 'react';
import { MessageSquareText, Network, Send } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiJson } from '../../utils/api';
import { useVisibleRefetch } from '../../hooks/useVisibleRefetch';
import { EmptyState, LoadError, Spinner, ToggleSwitch } from '../ui';
import {
  groupProviders,
  linkCounters,
  linkLabel,
  linkState,
  runSummary,
  shortName,
} from './connectionsView';

const POLL_MS = 15_000;

const SECTION_ICON = 'w-5 h-5 text-primary';

const Section = ({ icon, title, children, testId }) => (
  <section className="card space-y-4" data-testid={testId}>
    <h2 className="text-lg font-semibold text-text-primary flex items-center gap-2">
      {icon}
      {title}
    </h2>
    {children}
  </section>
);

// Budget and time limit for all plugin context together
const ContextLimits = ({ settings, save, saving }) => {
  const [budget, setBudget] = useState(String(settings.budgetTokens));
  const [timeout, setTimeoutMs] = useState(String(settings.timeoutMs));
  const changed =
    budget !== String(settings.budgetTokens) || timeout !== String(settings.timeoutMs);
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={e => {
        e.preventDefault();
        save({ budgetTokens: Number(budget), timeoutMs: Number(timeout) });
      }}
    >
      <label className="block">
        <span className="form-label">Budget (tokens, 50-4000)</span>
        <input
          type="number"
          min={50}
          max={4000}
          step={50}
          className="form-input w-36"
          value={budget}
          onChange={e => setBudget(e.target.value)}
          data-testid="plugin-context-budget"
        />
      </label>
      <label className="block">
        <span className="form-label">Time limit (ms, 100-10000)</span>
        <input
          type="number"
          min={100}
          max={10000}
          step={100}
          className="form-input w-36"
          value={timeout}
          onChange={e => setTimeoutMs(e.target.value)}
          data-testid="plugin-context-timeout"
        />
      </label>
      <button
        type="submit"
        className="btn btn-secondary"
        disabled={saving || !changed}
        data-testid="plugin-context-limits-save"
      >
        Save limits
      </button>
    </form>
  );
};

const ChatContextSection = ({ context, save, saving }) => {
  const groups = groupProviders(context.providers);
  const { settings } = context;
  return (
    <Section
      icon={<MessageSquareText className={SECTION_ICON} />}
      title="Chat context"
      testId="plugin-connections-context"
    >
      <p className="text-sm text-text-secondary">
        Plugins with the <code>chatContext</code> capability can add a short block to each chat
        prompt (a live session, what is playing). They see the message being answered. Their text is
        sent as untrusted data under its own heading, within the budget below and separate from the
        memory budget; each reply&apos;s Debug Info shows which plugin added what.
      </p>
      <ToggleSwitch
        label="Let plugins add context to chat"
        enabled={settings.enabled}
        disabled={saving}
        onChange={enabled => save({ enabled })}
        testId="plugin-context-enabled"
      />
      <ContextLimits
        key={`${settings.budgetTokens}-${settings.timeoutMs}`}
        settings={settings}
        save={save}
        saving={saving}
      />
      {groups.length === 0 ? (
        <EmptyState
          compact
          icon={MessageSquareText}
          title="No plugin offers chat context"
          hint="A plugin that declares the chatContext capability and registers a provider shows up here."
          testId="plugin-context-empty"
        />
      ) : (
        <ul className="space-y-3">
          {groups.map(group => (
            <li
              key={group.plugin}
              className="rounded-lg border border-border p-3 space-y-2"
              data-testid={`plugin-context-${group.plugin}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-text-primary">{shortName(group.plugin)}</span>
                  <span className="badge badge-secondary text-xs">
                    {group.inTree ? 'built-in' : 'user-installed'}
                  </span>
                </div>
                <ToggleSwitch
                  label={group.allowed ? 'Adds context' : 'Off'}
                  ariaLabel={`Chat context from ${shortName(group.plugin)}`}
                  enabled={group.allowed}
                  disabled={saving || !settings.enabled}
                  onChange={on => save({ plugins: { [group.plugin]: on } })}
                  testId={`plugin-context-toggle-${group.plugin}`}
                />
              </div>
              {!group.inTree && !group.allowed && (
                <p className="text-xs text-text-tertiary">
                  User-installed plugins add nothing until you turn them on here.
                </p>
              )}
              <ul className="space-y-1">
                {group.providers.map(p => {
                  const run = runSummary(p.lastRun);
                  return (
                    <li key={p.id} className="text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="text-primary">{p.id}</code>
                        <span className={`badge ${run.className} text-xs`}>{run.label}</span>
                        <span className="text-xs text-text-tertiary">
                          up to {p.maxTokens} tok{run.detail && ` · last: ${run.detail}`}
                        </span>
                      </div>
                      <p className="text-text-secondary">{p.description}</p>
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
};

const BusSection = ({ bus }) => {
  const offering = bus.plugins.filter(p => p.provides.length || p.emits.length);
  return (
    <Section
      icon={<Network className={SECTION_ICON} />}
      title="Plugin bus"
      testId="plugin-connections-bus"
    >
      <p className="text-sm text-text-secondary">
        Plugins with the <code>bus</code> capability send each other typed messages. A link works
        only when both manifests declare it; only data crosses, checked against the provider&apos;s
        schema, and no plugin gains another&apos;s capabilities. Counters reset on restart.
      </p>
      {bus.links.length === 0 && offering.length === 0 ? (
        <EmptyState
          compact
          icon={Network}
          title="No plugin uses the bus"
          hint="Plugins that declare the bus capability and a bus section in their manifest show up here."
          testId="plugin-bus-empty"
        />
      ) : (
        <>
          <div>
            <h3 className="text-sm font-medium text-text-primary mb-2">Links</h3>
            {bus.links.length === 0 ? (
              <p className="text-sm text-text-tertiary">No plugin requests or subscribes yet.</p>
            ) : (
              <ul className="space-y-2" data-testid="plugin-bus-links">
                {bus.links.map(link => {
                  const state = linkState(link);
                  return (
                    <li
                      key={`${link.kind}:${link.source}:${link.target}:${link.name}`}
                      className="flex flex-wrap items-center gap-2 text-sm"
                    >
                      <span className="badge badge-secondary text-xs">{link.kind}</span>
                      <code className="text-text-primary break-all">{linkLabel(link)}</code>
                      <span className={`badge ${state.className} text-xs`} title={state.hint}>
                        {state.label}
                      </span>
                      <span className="text-xs text-text-tertiary">{linkCounters(link)}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          {offering.length > 0 && (
            <div>
              <h3 className="text-sm font-medium text-text-primary mb-2">Offered</h3>
              <ul className="space-y-2">
                {offering.map(p => (
                  <li key={p.name} className="text-sm">
                    <span className="font-medium text-text-primary">{shortName(p.name)}</span>
                    <ul className="ml-4 mt-1 space-y-1">
                      {p.provides.map(m => (
                        <li key={`m:${m.name}`}>
                          <code className="text-primary">{m.name}</code>{' '}
                          <span className="text-text-tertiary">(request)</span>{' '}
                          <span className="text-text-secondary">{m.description}</span>
                        </li>
                      ))}
                      {p.emits.map(e => (
                        <li key={`e:${e.name}`}>
                          <code className="text-primary">{e.name}</code>{' '}
                          <span className="text-text-tertiary">(event)</span>{' '}
                          <span className="text-text-secondary">{e.description}</span>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </Section>
  );
};

// Plugins with the federation capability: they message this server's federation peers in its name
const FederationSection = ({ plugins, save, saving }) => (
  <Section
    icon={<Send className={SECTION_ICON} />}
    title="Federation messages"
    testId="plugin-connections-federation"
  >
    <p className="text-sm text-text-secondary">
      Plugins with the <code>federation</code> capability send messages to your federation peers,
      sealed to each peer&apos;s server key and signed with yours, so they speak in your
      server&apos;s name; they also take messages from peers. Built-in plugins may; user-installed
      ones only once you turn them on here.
    </p>
    {plugins.length === 0 ? (
      <EmptyState
        compact
        icon={Send}
        title="No plugin messages peers"
        hint="A loaded plugin that declares the federation capability shows up here."
        testId="plugin-federation-empty"
      />
    ) : (
      <ul className="space-y-3">
        {plugins.map(p => (
          <li
            key={p.plugin}
            className="rounded-lg border border-border p-3 space-y-2"
            data-testid={`plugin-federation-${p.plugin}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-text-primary">{shortName(p.plugin)}</span>
                <span className="badge badge-secondary text-xs">
                  {p.inTree ? 'built-in' : 'user-installed'}
                </span>
              </div>
              <ToggleSwitch
                label={p.allowed ? 'May message peers' : 'Off'}
                ariaLabel={`Federation messages from ${shortName(p.plugin)}`}
                enabled={p.allowed}
                disabled={saving}
                onChange={on => save({ plugins: { [p.plugin]: on } })}
                testId={`plugin-federation-toggle-${p.plugin}`}
              />
            </div>
            {!p.inTree && !p.allowed && (
              <p className="text-xs text-text-tertiary">
                Sends nothing and takes no messages until you turn it on here.
              </p>
            )}
            <p className="text-sm text-text-secondary">
              Message kinds:{' '}
              {p.kinds.length ? (
                p.kinds.map((kind, i) => (
                  <span key={kind}>
                    {i > 0 && ', '}
                    <code className="text-primary">{kind}</code>
                  </span>
                ))
              ) : (
                <span className="text-text-tertiary">none registered</span>
              )}
            </p>
          </li>
        ))}
      </ul>
    )}
  </Section>
);

// Plugins page › Connections: chat context providers and federation messages with the owner's switches, and
// the plugin bus
const ConnectionsTab = () => {
  const view = useVisibleRefetch(signal => apiJson('/api/plugins/connections', { signal }), {
    intervalMs: POLL_MS,
  });
  const [saving, setSaving] = useState(false);

  const put = (route, success) => async patch => {
    setSaving(true);
    const result = await apiJson(`/api/plugins/connections/${route}`, {
      method: 'PUT',
      body: patch,
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setSaving(false);
    if (!result) return;
    toast.success(success);
    view.refetch();
  };
  const save = put('context', 'Chat context settings saved');
  const saveFederation = put('federation', 'Federation message settings saved');

  if (!view.data && view.error) {
    return (
      <LoadError title="Could not load connections" error={view.error} onRetry={view.refetch} />
    );
  }
  if (!view.data) return <Spinner center label="Loading connections" />;

  return (
    <div className="space-y-6" data-testid="plugin-connections">
      <ChatContextSection context={view.data.context} save={save} saving={saving} />
      <FederationSection
        plugins={view.data.federation?.plugins || []}
        save={saveFederation}
        saving={saving}
      />
      <BusSection bus={view.data.bus} />
    </div>
  );
};

export default ConnectionsTab;
