import React, { useEffect, useState } from 'react';
import { KeyRound, Hash, Sparkles, Gauge, AlertTriangle, Radio } from 'lucide-react';
import toast from 'react-hot-toast';
import { ToggleSwitch, CustomSelect, confirm } from '@void/components/ui';
import { parseIdList } from '../lib/view.js';
import { usePluginApi } from '@void/contexts/PluginContext';

const Section = ({ icon: Icon, title, children, testId }) => (
  <div className="card space-y-4" data-testid={testId}>
    <h2 className="text-lg font-semibold text-text-primary flex items-center gap-2">
      <Icon className="w-5 h-5 text-primary" />
      {title}
    </h2>
    {children}
  </div>
);

const NumberField = ({ label, value, onChange, step = 1, min, max, testId }) => (
  <label className="block">
    <span className="form-label">{label}</span>
    <input
      type="number"
      className="form-input w-full"
      value={value}
      step={step}
      min={min}
      max={max}
      onChange={e => onChange(e.target.value === '' ? '' : Number(e.target.value))}
      data-testid={testId}
    />
  </label>
);

// ---- Overview: on/off, dry run, token, rate limits ----

const TokenForm = ({ tokenSet, refresh }) => {
  const { request } = usePluginApi();
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (options, success) => {
    setBusy(true);
    const ok = await request('/token', options);
    setBusy(false);
    if (ok) {
      toast.success(success);
      setToken('');
      refresh();
    }
  };

  const save = e => {
    e.preventDefault();
    run({ method: 'PUT', body: { token } }, 'Bot token saved');
  };

  const remove = async () => {
    const yes = await confirm({
      title: 'Delete the bot token?',
      body: 'The bot disconnects from Discord until you set a token again.',
      confirmLabel: 'Delete token',
      danger: true,
    });
    if (yes) run({ method: 'DELETE' }, 'Bot token deleted');
  };

  return (
    <Section icon={KeyRound} title="Bot token" testId="discord-token-card">
      <p className="text-sm text-text-secondary">
        Create a bot for your own server in the Discord Developer Portal and paste its token here. It is
        stored encrypted in the secrets store as{' '}
        <span className="font-mono">void-plugin-discord/DISCORD_BOT_TOKEN</span> and is never shown or
        logged. Status:{' '}
        <strong data-testid="discord-token-state">{tokenSet ? 'set' : 'not set'}</strong>.
      </p>
      <form onSubmit={save} className="flex flex-col sm:flex-row gap-2">
        <input
          type="password"
          className="form-input flex-1 font-mono"
          placeholder={tokenSet ? 'New token (replaces the stored one)' : 'Bot token'}
          autoComplete="new-password"
          spellCheck={false}
          value={token}
          onChange={e => setToken(e.target.value.trim())}
          data-testid="discord-token-input"
        />
        <button type="submit" className="btn btn-primary" disabled={busy || !token} data-testid="discord-token-save">
          {tokenSet ? 'Replace token' : 'Save token'}
        </button>
        {tokenSet && (
          <button type="button" className="btn btn-danger" disabled={busy} onClick={remove} data-testid="discord-token-delete">
            Delete
          </button>
        )}
      </form>
    </Section>
  );
};

const RateStatus = ({ rate }) => {
  const channels = Object.entries(rate.channels);
  return (
    <Section icon={Gauge} title="Rate limits" testId="discord-rate-card">
      <p className="text-sm text-text-secondary">
        Every message the bot sends takes a token from its channel and from the global bucket. Buckets
        refill over time and are kept across restarts.
      </p>
      <ul className="text-sm space-y-1" data-testid="discord-rate-list">
        <li>
          <span className="text-text-secondary">Global:</span>{' '}
          <span className="font-mono">
            {rate.global.tokens} / {rate.global.capacity}
          </span>{' '}
          <span className="text-text-tertiary">(+{rate.global.refillPerMinute}/min)</span>
        </li>
        {channels.map(([id, bucket]) => (
          <li key={id}>
            <span className="text-text-secondary font-mono">#{id}:</span>{' '}
            <span className="font-mono">
              {bucket.tokens} / {bucket.capacity}
            </span>
          </li>
        ))}
        {channels.length === 0 && <li className="text-text-tertiary">No channel has used a token yet.</li>}
      </ul>
    </Section>
  );
};

export const OverviewTab = ({ status, saveSettings, refresh }) => {
  const { settings } = status;

  const toggleDryRun = async dryRun => {
    if (dryRun) return saveSettings({ dryRun: true });
    const yes = await confirm({
      title: 'Go live?',
      body: 'Replies and unprompted messages will be posted to your Discord channels instead of the outbox. Check the outbox first.',
      confirmLabel: 'Go live',
      danger: true,
      requireText: 'live',
    });
    if (yes) saveSettings({ dryRun: false, confirmLive: true });
  };

  return (
    <div className="space-y-6">
      <div className="card space-y-4" data-testid="discord-switches">
        <ToggleSwitch
          label="Bot on (connects when a token is set)"
          enabled={settings.enabled}
          onChange={enabled => saveSettings({ enabled })}
          testId="discord-enabled-toggle"
        />
        <ToggleSwitch
          label="Dry run (messages go to the outbox, never to Discord)"
          enabled={settings.dryRun}
          onChange={toggleDryRun}
          testId="discord-dryrun-toggle"
        />
        {settings.channels.length === 0 && (
          <p className="text-sm text-warning" data-testid="discord-no-channels">
            No channels are allowlisted, so the bot ignores every message. Add some under Channels.
          </p>
        )}
      </div>
      <TokenForm tokenSet={status.tokenSet} refresh={refresh} />
      <RateStatus rate={status.rate} />
    </div>
  );
};

// ---- Channels: guild and channel allowlist ----

export const ChannelsTab = ({ settings, saveSettings }) => {
  const [guildId, setGuildId] = useState(settings.guildId);
  const [channelsText, setChannelsText] = useState(settings.channels.join('\n'));
  const parsed = parseIdList(channelsText);

  const save = e => {
    e.preventDefault();
    if (parsed.invalid.length) return toast.error(`Not channel ids: ${parsed.invalid.join(', ')}`);
    saveSettings({ guildId: guildId.trim(), channels: parsed.ids }).then(ok => ok && toast.success('Allowlist saved'));
  };

  return (
    <Section icon={Hash} title="Channel allowlist" testId="discord-channels-card">
      <p className="text-sm text-text-secondary">
        The bot only sees messages in these channels of this server. Everything else, direct messages
        included, is dropped before it is processed, counted or logged. Turn on Developer Mode in Discord
        and use “Copy ID” to get the ids.
      </p>
      <form onSubmit={save} className="space-y-3">
        <label className="block">
          <span className="form-label">Server (guild) id</span>
          <input
            className="form-input w-full font-mono"
            value={guildId}
            onChange={e => setGuildId(e.target.value)}
            placeholder="123456789012345678"
            data-testid="discord-guild-input"
          />
        </label>
        <label className="block">
          <span className="form-label">Channel ids (one per line)</span>
          <textarea
            className="form-input w-full font-mono text-sm"
            rows={5}
            value={channelsText}
            onChange={e => setChannelsText(e.target.value)}
            data-testid="discord-channels-input"
          />
        </label>
        {parsed.invalid.length > 0 && (
          <p className="text-sm text-error">Not channel ids: {parsed.invalid.join(', ')}</p>
        )}
        <button type="submit" className="btn btn-primary" data-testid="discord-channels-save">
          Save allowlist
        </button>
      </form>
    </Section>
  );
};

// ---- Announcements: events from other plugins over the plugin bus ----

export const AnnounceSection = ({ settings, saveSettings }) => {
  const { announce, channels } = settings;
  const channelMissing = announce.livecode && !channels.includes(announce.channelId);
  return (
    <Section icon={Radio} title="Announcements" testId="discord-announce-card">
      <p className="text-sm text-text-secondary">
        When you open a session in the Live Code plugin, the bot posts one line with its title (“Live
        coding now: …”) in the channel you pick. It goes through the output policy and, in dry run, to
        the outbox. Needs the Live Code plugin enabled.
      </p>
      <ToggleSwitch
        label="Announce live-code sessions"
        enabled={announce.livecode}
        onChange={livecode => saveSettings({ announce: { livecode } })}
        testId="discord-announce-livecode-toggle"
      />
      <div>
        <span className="form-label">Channel</span>
        <CustomSelect
          options={[
            { value: '', label: 'No channel' },
            ...channels.map(id => ({ value: id, label: id })),
          ]}
          value={announce.channelId}
          onChange={channelId => saveSettings({ announce: { channelId } })}
          label="Announcement channel"
          testId="discord-announce-channel-select"
        />
        <p className="text-xs text-text-tertiary mt-1">Only allowlisted channels can be picked.</p>
      </div>
      {channelMissing && (
        <p className="text-sm text-warning" data-testid="discord-announce-channel-warning">
          Pick an allowlisted channel: nothing is announced until you do.
        </p>
      )}
    </Section>
  );
};

// ---- Behaviour: persona, name, stored text, unprompted messages, rate limits ----

export const BehaviourTab = ({ settings, saveSettings }) => {
  const { request } = usePluginApi();
  const [templates, setTemplates] = useState([]);
  const [name, setName] = useState(settings.name);
  const [unprompted, setUnprompted] = useState(settings.unprompted);
  const [rateLimits, setRateLimits] = useState(settings.rateLimits);

  useEffect(() => {
    request('/templates').then(data => data && setTemplates(data.templates));
  }, [request]);

  const toggleStoreText = async storeText => {
    if (!storeText) return saveSettings({ storeText: false });
    const yes = await confirm({
      title: 'Store message text?',
      body: 'The archive will keep the text of every message in the allowlisted channels and of every reply, in plain JSON under data/void-plugin-discord/. Only do this if the people in those channels know.',
      confirmLabel: 'Store text',
      danger: true,
    });
    if (yes) saveSettings({ storeText: true });
  };

  const setBucket = (bucket, key, value) =>
    setRateLimits(prev => ({ ...prev, [bucket]: { ...prev[bucket], [key]: value } }));

  return (
    <div className="space-y-6">
      <Section icon={Sparkles} title="Persona" testId="discord-persona-card">
        <div>
          <span className="form-label">Prompt template</span>
          <CustomSelect
            options={templates.map(t => ({ value: t.id, label: t.name, description: t.description }))}
            value={settings.templateId}
            onChange={templateId => saveSettings({ templateId })}
            label="Prompt template"
            testId="discord-template-select"
          />
          <p className="text-xs text-text-tertiary mt-1">
            Edit templates on the Templates page. The template gets botName, posture, warm, guarded and
            unprompted.
          </p>
        </div>
        <form
          className="flex flex-col sm:flex-row gap-2 sm:items-end"
          onSubmit={e => {
            e.preventDefault();
            saveSettings({ name: name.trim() }).then(ok => ok && toast.success('Name saved'));
          }}
        >
          <label className="block flex-1">
            <span className="form-label">Name to answer to (empty: the bot's Discord name)</span>
            <input
              className="form-input w-full"
              value={name}
              maxLength={32}
              onChange={e => setName(e.target.value)}
              data-testid="discord-name-input"
            />
          </label>
          <button type="submit" className="btn btn-secondary" data-testid="discord-name-save">
            Save name
          </button>
        </form>
        <ToggleSwitch
          label="Store message text in the archive"
          enabled={settings.storeText}
          onChange={toggleStoreText}
          testId="discord-storetext-toggle"
        />
        {settings.storeText && (
          <div className="banner-warning rounded-lg p-3 text-sm flex gap-2" data-testid="discord-storetext-warning">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              <strong>Message text is being stored.</strong> The archive keeps what people wrote in the
              allowlisted channels. Turn this off to go back to codes, ids, lengths and hashes only.
            </span>
          </div>
        )}
      </Section>

      <Section icon={Sparkles} title="Unprompted messages" testId="discord-unprompted-card">
        <p className="text-sm text-text-secondary">
          Off by default. When on, each minute a channel that saw people in the last day, has been quiet
          for the quiet period and has not heard from the bot within the cooldown gets a small chance of
          a short message. The chance shrinks by the decay factor for every message the bot sent there in
          the last day.
        </p>
        <form
          className="space-y-3"
          onSubmit={e => {
            e.preventDefault();
            saveSettings({ unprompted }).then(ok => ok && toast.success('Unprompted settings saved'));
          }}
        >
          <ToggleSwitch
            label="Allow unprompted messages"
            enabled={unprompted.enabled}
            onChange={enabled => setUnprompted(u => ({ ...u, enabled }))}
            testId="discord-unprompted-toggle"
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <NumberField label="Base probability (0-0.5)" value={unprompted.baseProbability} step={0.01} min={0} max={0.5} onChange={v => setUnprompted(u => ({ ...u, baseProbability: v }))} testId="discord-unprompted-probability" />
            <NumberField label="Decay per recent bot message (0-1)" value={unprompted.decay} step={0.05} min={0} max={1} onChange={v => setUnprompted(u => ({ ...u, decay: v }))} testId="discord-unprompted-decay" />
            <NumberField label="Cooldown after the bot spoke (minutes)" value={unprompted.cooldownMinutes} min={10} max={10080} onChange={v => setUnprompted(u => ({ ...u, cooldownMinutes: v }))} testId="discord-unprompted-cooldown" />
            <NumberField label="Quiet period before speaking (minutes)" value={unprompted.quietMinutes} min={1} max={1440} onChange={v => setUnprompted(u => ({ ...u, quietMinutes: v }))} testId="discord-unprompted-quiet" />
          </div>
          <button type="submit" className="btn btn-primary" data-testid="discord-unprompted-save">
            Save unprompted settings
          </button>
        </form>
      </Section>

      <Section icon={Gauge} title="Rate limit sizes" testId="discord-ratelimits-card">
        <form
          className="space-y-3"
          onSubmit={e => {
            e.preventDefault();
            saveSettings({ rateLimits }).then(ok => ok && toast.success('Rate limits saved'));
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <NumberField label="Per channel: bucket size" value={rateLimits.channel.capacity} min={1} max={100} onChange={v => setBucket('channel', 'capacity', v)} testId="discord-rate-channel-capacity" />
            <NumberField label="Per channel: refill per minute" value={rateLimits.channel.refillPerMinute} step={0.1} min={0.01} max={60} onChange={v => setBucket('channel', 'refillPerMinute', v)} testId="discord-rate-channel-refill" />
            <NumberField label="Global: bucket size" value={rateLimits.global.capacity} min={1} max={100} onChange={v => setBucket('global', 'capacity', v)} testId="discord-rate-global-capacity" />
            <NumberField label="Global: refill per minute" value={rateLimits.global.refillPerMinute} step={0.1} min={0.01} max={60} onChange={v => setBucket('global', 'refillPerMinute', v)} testId="discord-rate-global-refill" />
          </div>
          <button type="submit" className="btn btn-primary" data-testid="discord-ratelimits-save">
            Save rate limits
          </button>
        </form>
      </Section>
    </div>
  );
};
