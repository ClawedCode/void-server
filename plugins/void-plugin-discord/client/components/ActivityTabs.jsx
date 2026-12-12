import React, { useCallback, useEffect, useState } from 'react';
import { Users, Inbox, Archive, Ban, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { CustomSelect, EmptyState, confirm } from '@void/components/ui';
import { ARCHIVE_FILTERS, codeTone, describeCode, formatWhen } from '../lib/view.js';
import { usePluginApi } from '@void/contexts/PluginContext';

const TIER_OPTIONS = [
  { value: 'unknown', label: 'Unknown', description: 'Default for everyone' },
  { value: 'known', label: 'Known', description: 'Warm tone' },
  { value: 'trusted', label: 'Trusted', description: 'Warm tone' },
  { value: 'blocked', label: 'Blocked', description: 'Ignored entirely' },
];

const POSTURE_BADGES = { warm: 'badge-success', neutral: 'badge-secondary', guarded: 'badge-warning' };

// Loads a list from the API and reloads it on demand (again whenever path changes); errors become toasts.
const useList = (path, key) => {
  const { request } = usePluginApi();
  const [items, setItems] = useState(null);
  const load = useCallback(() => request(path).then(data => setItems(data ? data[key] : [])), [request, path, key]);
  useEffect(() => {
    load();
  }, [load]);
  return [items, load];
};

// ---- People: who was seen, operator-set tiers and notes ----

const PersonRow = ({ person, onSaved }) => {
  const { request } = usePluginApi();
  const [tier, setTier] = useState(person.tier);
  const [note, setNote] = useState(person.note);
  const dirty = tier !== person.tier || note !== person.note;

  const save = async nextTier => {
    const ok = await request(`/people/${person.id}`, { method: 'PUT', body: { tier: nextTier, note } });
    if (ok) {
      toast.success(nextTier === 'blocked' ? 'Blocked: the bot ignores this person' : 'Saved');
      onSaved();
    }
  };

  const block = async () => {
    const yes = await confirm({
      title: 'Block this person?',
      body: 'The bot will ignore every message from them, without archiving it.',
      confirmLabel: 'Block',
      danger: true,
    });
    if (yes) save('blocked');
  };

  return (
    <li className="p-3 rounded-lg bg-surface-raised space-y-2" data-testid={`discord-person-${person.id}`}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-mono text-text-primary">{person.id}</span>
        {person.posture && <span className={`badge ${POSTURE_BADGES[person.posture]}`}>{person.posture}</span>}
        <span className="text-text-tertiary">
          {person.messages} messages · {person.good} good / {person.bad} blocked · last seen {formatWhen(person.lastSeenAt)}
        </span>
      </div>
      <div className="flex flex-col sm:flex-row gap-2">
        <div className="sm:w-48">
          <CustomSelect options={TIER_OPTIONS} value={tier} onChange={setTier} label={`Tier for ${person.id}`} testId={`discord-person-tier-${person.id}`} />
        </div>
        <input
          className="form-input flex-1"
          placeholder="Note (only you see it)"
          maxLength={200}
          value={note}
          onChange={e => setNote(e.target.value)}
          data-testid={`discord-person-note-${person.id}`}
        />
        <button className="btn btn-primary" disabled={!dirty} onClick={() => save(tier)} data-testid={`discord-person-save-${person.id}`}>
          Save
        </button>
        {person.tier !== 'blocked' && (
          <button className="btn btn-danger" onClick={block} data-testid={`discord-person-block-${person.id}`}>
            <Ban className="w-4 h-4" />
          </button>
        )}
      </div>
    </li>
  );
};

const Blocks = () => {
  const { request } = usePluginApi();
  const [blocks, reload] = useList('/blocks', 'blocks');
  const remove = async hash => {
    if (!(await request(`/blocks/${hash}`, { method: 'DELETE' }))) return;
    toast.success('Fingerprint unblocked');
    reload();
  };

  return (
    <div className="card space-y-3" data-testid="discord-blocks-card">
      <h2 className="text-lg font-semibold text-text-primary flex items-center gap-2">
        <Ban className="w-5 h-5 text-primary" />
        Blocked message fingerprints
      </h2>
      <p className="text-sm text-text-secondary">
        Hashes of message shapes the bot drops. A shape is added automatically when one person repeats it
        four times within ten minutes. Only the hash is stored.
      </p>
      {blocks && blocks.length === 0 && <p className="text-sm text-text-tertiary">None.</p>}
      <ul className="divide-y divide-border" data-testid="discord-blocks-list">
        {(blocks || []).map(b => (
          <li key={b.hash} className="flex items-center justify-between gap-3 py-2 text-sm">
            <span>
              <span className="font-mono">{b.hash}</span> <span className="badge badge-secondary">{b.kind}</span>{' '}
              <span className="text-text-tertiary">
                {b.note} · {formatWhen(b.createdAt)}
              </span>
            </span>
            <button className="p-2 text-text-secondary hover:text-error" title="Unblock" onClick={() => remove(b.hash)} data-testid={`discord-block-remove-${b.hash}`}>
              <Trash2 className="w-4 h-4" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
};

export const PeopleTab = () => {
  const [people, reload] = useList('/people', 'people');
  return (
    <div className="space-y-6">
      <div className="card space-y-3" data-testid="discord-people-card">
        <h2 className="text-lg font-semibold text-text-primary flex items-center gap-2">
          <Users className="w-5 h-5 text-primary" />
          People
        </h2>
        <p className="text-sm text-text-secondary">
          Everyone who wrote in an allowlisted channel, by Discord user id. Only you set tiers; nothing a
          person writes changes them. Posture follows the tier and the guardian: someone the guardian
          blocked is guarded until three good exchanges in a row.
        </p>
        {people === null ? null : people.length === 0 ? (
          <EmptyState icon={Users} title="Nobody seen yet" hint="People appear here once they write in an allowlisted channel." compact testId="discord-people-empty" />
        ) : (
          <ul className="space-y-2" data-testid="discord-people-list">
            {people.map(p => (
              <PersonRow key={`${p.id}:${p.tier}:${p.note}`} person={p} onSaved={reload} />
            ))}
          </ul>
        )}
      </div>
      <Blocks />
    </div>
  );
};

// ---- Outbox: what dry run would have sent ----

export const OutboxTab = ({ dryRun, onChange }) => {
  const { request } = usePluginApi();
  const [outbox, reload] = useList('/outbox', 'outbox');
  const clear = async () => {
    if (!(await request('/outbox', { method: 'DELETE' }))) return;
    reload();
    onChange();
  };

  return (
    <div className="card space-y-3" data-testid="discord-outbox-card">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-text-primary flex items-center gap-2">
          <Inbox className="w-5 h-5 text-primary" />
          Outbox
        </h2>
        <div className="flex gap-2">
          <button className="btn btn-secondary btn-sm" onClick={reload} data-testid="discord-outbox-refresh">
            Refresh
          </button>
          <button className="btn btn-secondary btn-sm" onClick={clear} disabled={!outbox?.length} data-testid="discord-outbox-clear">
            Clear
          </button>
        </div>
      </div>
      <p className="text-sm text-text-secondary">
        {dryRun
          ? 'In dry run the bot records what it would have sent here instead of posting it. Kept in memory only (the newest 200, until a restart).'
          : 'The bot is live, so messages go to Discord and nothing new lands here.'}
      </p>
      {outbox && outbox.length === 0 ? (
        <EmptyState icon={Inbox} title="Nothing would have been sent yet" compact testId="discord-outbox-empty" />
      ) : (
        <ul className="space-y-2" data-testid="discord-outbox-list">
          {[...(outbox || [])].reverse().map(item => (
            <li key={`${item.at}:${item.message.replyTo || ''}:${item.message.channelId}`} className="p-3 rounded-lg bg-surface-raised text-sm space-y-1">
              <div className="text-xs text-text-tertiary">
                {formatWhen(item.at)} · channel <span className="font-mono">{item.message.channelId}</span>
                {item.message.replyTo ? (
                  <>
                    {' '}
                    · reply to <span className="font-mono">{item.message.replyTo}</span>
                  </>
                ) : (
                  ' · unprompted'
                )}
              </div>
              <p className="text-text-primary whitespace-pre-wrap break-words">{item.message.content}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

// ---- Archive: decision codes ----

export const ArchiveTab = ({ storeText }) => {
  const [filter, setFilter] = useState('');
  const query = new URLSearchParams({ limit: '200', ...(filter && { code: filter }) });
  const [events, load] = useList(`/archive?${query}`, 'events');

  return (
    <div className="card space-y-3" data-testid="discord-archive-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-text-primary flex items-center gap-2">
          <Archive className="w-5 h-5 text-primary" />
          Archive
        </h2>
        <div className="flex gap-2 items-center">
          <div className="w-48">
            <CustomSelect options={ARCHIVE_FILTERS} value={filter} onChange={setFilter} label="Filter events" testId="discord-archive-filter" />
          </div>
          <button className="btn btn-secondary btn-sm" onClick={load} data-testid="discord-archive-refresh">
            Refresh
          </button>
        </div>
      </div>
      <p className="text-sm text-text-secondary">
        One line per event in data/void-plugin-discord/archive.jsonl: decision code, message, channel and
        user ids, lengths and hashes{storeText ? ', and the text (storing text is on)' : '; no message text'}.
      </p>
      {events && events.length === 0 ? (
        <EmptyState icon={Archive} title="No events yet" compact testId="discord-archive-empty" />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="discord-archive-table">
            <thead>
              <tr className="text-left text-text-secondary">
                <th className="py-1 pr-3">When</th>
                <th className="py-1 pr-3">Decision</th>
                <th className="py-1 pr-3">Channel</th>
                <th className="py-1 pr-3">User</th>
                <th className="py-1 pr-3">Detail</th>
              </tr>
            </thead>
            <tbody>
              {(events || []).map(e => (
                <tr key={`${e.at}:${e.code}:${e.messageId || e.channelId}`} className="border-t border-border align-top">
                  <td className="py-1 pr-3 whitespace-nowrap text-text-tertiary">{formatWhen(e.at)}</td>
                  <td className="py-1 pr-3">
                    <span className={`badge ${codeTone(e.code)}`} title={e.code}>
                      {describeCode(e.code)}
                    </span>
                  </td>
                  <td className="py-1 pr-3 font-mono">{e.channelId || '—'}</td>
                  <td className="py-1 pr-3 font-mono">{e.userId || '—'}</td>
                  <td className="py-1 pr-3 text-text-secondary">
                    {[e.reason, e.outcome, e.signals?.join(', '), e.length !== undefined && `${e.length} chars`, e.replyLength !== undefined && `reply ${e.replyLength} chars`]
                      .filter(Boolean)
                      .join(' · ')}
                    {e.text && <p className="text-text-primary whitespace-pre-wrap break-words">{e.text}</p>}
                    {e.replyText && <p className="text-text-primary whitespace-pre-wrap break-words">↳ {e.replyText}</p>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
