import React, { useCallback, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import {
  BookmarkPlus,
  CalendarDays,
  CalendarX2,
  Download,
  Pencil,
  RefreshCw,
  Repeat,
  Rss,
  Trash2,
  Undo2,
  Upload,
} from 'lucide-react';
import {
  EmptyState,
  LoadError,
  PageHeader,
  Spinner,
  ToggleSwitch,
  confirm,
} from '@void/components/ui';
import { usePluginApi } from '@void/contexts/PluginContext';
import { useVisibleRefetch } from '@void/hooks/useVisibleRefetch';
import { apiJson } from '@void/utils/api';
import {
  EVERY_LABELS,
  WEEKDAY_CHOICES,
  formBody,
  formFields,
  groupByDay,
  importSummary,
  monthlyChoices,
  splitEvents,
  subscriptionStatus,
  subscriptionSummary,
  weekdayCode,
} from '../lib/calendar.js';

const MAX_ICS_BYTES = 1024 * 1024;
const PAST_PAGE = 20;

// The zones this browser knows, for the zone pickers (the server checks against its own list)
const browserZones = () => {
  const zones = Intl.supportedValuesOf('timeZone');
  return zones.includes('UTC') ? zones : ['UTC', ...zones];
};
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const ZoneSelect = ({ id, value, onChange, zones, disabled }) => (
  <select
    id={id}
    className="form-input min-h-[44px]"
    value={value}
    onChange={e => onChange(e.target.value)}
    disabled={disabled}
  >
    {(zones.includes(value) ? zones : [value, ...zones]).map(z => (
      <option key={z} value={z}>
        {z}
      </option>
    ))}
  </select>
);

// The memory source core treats as someone else's text (server: memory-record-state.js UNTRUSTED_SOURCES)
const IMPORT_SOURCE = 'calendar-import';

// Remembering an imported or subscribed event: the exact text the memory will hold, and that it will be marked as
// not the owner's
const confirmImported = (memory, subscribed) =>
  confirm({
    title: subscribed ? 'Remember an event from a subscription?' : 'Remember an imported event?',
    body: (
      <div className="space-y-2">
        <p>
          This event came from {subscribed ? 'a calendar you subscribe to' : 'a calendar file'}, so
          the memory is marked as someone else&apos;s text. It will hold exactly:
        </p>
        <pre
          className="max-h-64 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded border border-border p-2 text-text-primary"
          data-testid="calendar-remember-text"
        >
          {memory.content.text}
        </pre>
        <p className="text-xs">{memory.content.context}</p>
      </div>
    ),
    confirmLabel: 'Remember',
  });

const iconButton = 'btn btn-secondary btn-sm touch-target disabled:opacity-50';

const FREQ_CHOICES = [
  ['none', 'Does not repeat'],
  ['DAILY', 'Every day'],
  ['WEEKLY', 'Every week'],
  ['MONTHLY', 'Every month'],
  ['YEARLY', 'Every year'],
];
const UNITS = {
  DAILY: 'days',
  WEEKLY: 'weeks',
  MONTHLY: 'months',
  YEARLY: 'years',
};

// How an event repeats: simple choices (every day, week on chosen weekdays, month on a day or weekday, year), every
// how many, and when it ends. A rule from a calendar file the choices cannot show is kept unless another is picked.
const RepeatFields = ({ f, set, prefix, customLabel }) => {
  const simple = f.repeat !== 'none' && f.repeat !== 'custom';
  const firstDay = weekdayCode(f.date);
  const chosen = f.weekdays.length ? f.weekdays : firstDay ? [firstDay] : [];
  const toggleDay = code => {
    const next = chosen.includes(code) ? chosen.filter(d => d !== code) : [...chosen, code];
    set('weekdays')(next);
  };
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div>
          <label htmlFor={`${prefix}-repeat`} className="form-label">
            Repeats
          </label>
          <select
            id={`${prefix}-repeat`}
            className="form-input min-h-[44px]"
            value={f.repeat}
            onChange={e => set('repeat')(e.target.value)}
            data-testid="calendar-repeat"
          >
            {f.custom && <option value="custom">As imported</option>}
            {FREQ_CHOICES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        {simple && (
          <div>
            <label htmlFor={`${prefix}-interval`} className="form-label">
              Every how many {UNITS[f.repeat]}
            </label>
            <input
              id={`${prefix}-interval`}
              type="number"
              min={1}
              max={1000}
              className="form-input min-h-[44px]"
              value={f.interval}
              onChange={e => set('interval')(e.target.value)}
              required
            />
          </div>
        )}
        {f.repeat === 'MONTHLY' && (
          <div>
            <label htmlFor={`${prefix}-monthly`} className="form-label">
              On
            </label>
            <select
              id={`${prefix}-monthly`}
              className="form-input min-h-[44px]"
              value={f.monthly}
              onChange={e => set('monthly')(e.target.value)}
            >
              {monthlyChoices(f.date).map(c => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
        )}
        {simple && (
          <div>
            <label htmlFor={`${prefix}-ends`} className="form-label">
              Ends
            </label>
            <select
              id={`${prefix}-ends`}
              className="form-input min-h-[44px]"
              value={f.ends}
              onChange={e => set('ends')(e.target.value)}
            >
              <option value="never">Never</option>
              <option value="until">On a date</option>
              <option value="count">After a number of times</option>
            </select>
          </div>
        )}
        {simple && f.ends === 'until' && (
          <div>
            <label htmlFor={`${prefix}-until`} className="form-label">
              Last day
            </label>
            <input
              id={`${prefix}-until`}
              type="date"
              className="form-input min-h-[44px]"
              value={f.until}
              min={f.date || undefined}
              onChange={e => set('until')(e.target.value)}
              required
            />
          </div>
        )}
        {simple && f.ends === 'count' && (
          <div>
            <label htmlFor={`${prefix}-count`} className="form-label">
              Times in all
            </label>
            <input
              id={`${prefix}-count`}
              type="number"
              min={1}
              max={5000}
              className="form-input min-h-[44px]"
              value={f.count}
              onChange={e => set('count')(e.target.value)}
              required
            />
          </div>
        )}
      </div>
      {f.repeat === 'WEEKLY' && (
        <div>
          <span className="form-label">On</span>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Weekdays">
            {WEEKDAY_CHOICES.map(([code, label]) => (
              <button
                key={code}
                type="button"
                aria-pressed={chosen.includes(code)}
                onClick={() => toggleDay(code)}
                className={`min-h-[44px] min-w-[44px] px-2 text-sm rounded border transition-colors ${
                  chosen.includes(code)
                    ? 'border-primary text-primary bg-primary/10'
                    : 'border-border text-text-secondary hover:text-text-primary'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
      {f.repeat === 'custom' && (
        <p className="text-xs text-text-tertiary">
          {customLabel}: kept as the calendar file had it unless you pick another.
        </p>
      )}
    </div>
  );
};

// Adding or editing an event: local date and time in a named zone; the server turns them into an instant
const EventForm = ({ event, zone, zones, onSaved, onCancel }) => {
  const { request } = usePluginApi();
  const [f, setF] = useState(() => formFields(event, zone));
  const [busy, setBusy] = useState(false);
  const set = key => value => setF(prev => ({ ...prev, [key]: value }));
  const prefix = event ? `edit-${event.id}` : 'new-event';

  const submit = async e => {
    e.preventDefault();
    setBusy(true);
    const data = await request(event ? `/events/${event.id}` : '/events', {
      method: event ? 'PUT' : 'POST',
      body: formBody(f),
      failure: event ? 'Could not save the event' : 'Could not add the event',
    });
    setBusy(false);
    if (!data) return;
    if (!event) setF(formFields(null, zone));
    onSaved(data.event);
  };

  return (
    <form
      onSubmit={submit}
      className={event ? 'space-y-3' : 'card space-y-3'}
      data-testid={event ? 'calendar-edit-form' : 'calendar-add-form'}
    >
      {!event && <h2 className="text-lg font-semibold text-text-primary">Add an event</h2>}
      <div>
        <label htmlFor={`${prefix}-title`} className="form-label">
          Title
        </label>
        <input
          id={`${prefix}-title`}
          className="form-input min-h-[44px]"
          value={f.title}
          onChange={e => set('title')(e.target.value)}
          maxLength={200}
          required
          data-testid="calendar-title"
        />
      </div>
      <ToggleSwitch label="All day" enabled={f.allDay} onChange={set('allDay')} />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div>
          <label htmlFor={`${prefix}-date`} className="form-label">
            {f.allDay ? 'First day' : 'Date'}
          </label>
          <input
            id={`${prefix}-date`}
            type="date"
            className="form-input min-h-[44px]"
            value={f.date}
            onChange={e => set('date')(e.target.value)}
            required
            data-testid="calendar-date"
          />
        </div>
        {!f.allDay && (
          <div>
            <label htmlFor={`${prefix}-time`} className="form-label">
              Starts
            </label>
            <input
              id={`${prefix}-time`}
              type="time"
              className="form-input min-h-[44px]"
              value={f.time}
              onChange={e => set('time')(e.target.value)}
              required
              data-testid="calendar-time"
            />
          </div>
        )}
        <div>
          <label htmlFor={`${prefix}-end-date`} className="form-label">
            {f.allDay ? 'Last day (optional)' : 'Ends on (optional)'}
          </label>
          <input
            id={`${prefix}-end-date`}
            type="date"
            className="form-input min-h-[44px]"
            value={f.endDate}
            onChange={e => set('endDate')(e.target.value)}
          />
        </div>
        {!f.allDay && (
          <div>
            <label htmlFor={`${prefix}-end-time`} className="form-label">
              Ends (optional)
            </label>
            <input
              id={`${prefix}-end-time`}
              type="time"
              className="form-input min-h-[44px]"
              value={f.endTime}
              onChange={e => set('endTime')(e.target.value)}
            />
          </div>
        )}
      </div>
      {!f.allDay && (
        <div>
          <label htmlFor={`${prefix}-zone`} className="form-label">
            Time zone of these times
          </label>
          <ZoneSelect
            id={`${prefix}-zone`}
            value={f.timeZone}
            onChange={set('timeZone')}
            zones={zones}
          />
        </div>
      )}
      <RepeatFields f={f} set={set} prefix={prefix} customLabel={event?.repeatLabel} />
      {event?.repeat && (
        <p className="text-xs text-text-tertiary">
          Changes apply to every occurrence. Changing the date, times or how it repeats also brings
          back skipped occurrences and undoes changed ones.
        </p>
      )}
      <div>
        <label htmlFor={`${prefix}-notes`} className="form-label">
          Notes (optional, never sent to chat)
        </label>
        <textarea
          id={`${prefix}-notes`}
          className="form-input"
          rows={2}
          value={f.notes}
          onChange={e => set('notes')(e.target.value)}
          maxLength={2000}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          className="btn btn-primary min-h-[44px] disabled:opacity-50"
          disabled={
            busy ||
            !f.title.trim() ||
            !f.date ||
            (!f.allDay && !f.time) ||
            (f.repeat !== 'none' && f.repeat !== 'custom' && f.ends === 'until' && !f.until)
          }
          data-testid="calendar-save"
        >
          {busy ? <Spinner size="sm" inline label="Saving" /> : event ? 'Save' : 'Add'}
        </button>
        {onCancel && (
          <button type="button" className="btn btn-secondary min-h-[44px]" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
};

// One event, one occurrence of a repeating event, or (`series`) a repeating event itself: when (in the owner's zone,
// and in its own when that differs), title, notes, and what can be done. An event of a subscription (`from`, its
// name) is read-only: it can only be remembered.
const EventRow = ({ event, zone, zones, onChanged, series = false, from = null }) => {
  const { request } = usePluginApi();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(null);
  const occurrence = event.occurrence || null;
  const onDate = occurrence ? `?on=${occurrence}` : '';

  const remove = async () => {
    const yes = await confirm({
      title: event.repeat
        ? `Delete "${event.title}" and every occurrence?`
        : `Delete "${event.title}"?`,
      body: event.repeat
        ? 'Every occurrence is deleted from your calendar; memories made from any of them stay in Memories. To leave out one date, skip it instead.'
        : event.memoryId
          ? 'The event is deleted; the memory it became stays in Memories.'
          : 'The event is deleted from your calendar.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!yes) return;
    setBusy('delete');
    const data = await request(`/events/${event.id}`, {
      method: 'DELETE',
      failure: 'Could not delete the event',
    });
    setBusy(null);
    if (data) onChanged();
  };

  // Leave out this occurrence; Repeating brings skipped ones back
  const skip = async () => {
    setBusy('skip');
    const data = await request(`/events/${event.id}/skip`, {
      method: 'POST',
      body: { on: occurrence },
      failure: 'Could not skip this occurrence',
    });
    setBusy(null);
    if (!data) return;
    toast.success(`Skipped "${event.title}" on ${event.dayLabel}`);
    onChanged();
  };

  const unskip = async () => {
    setBusy('unskip');
    const data = await request(`/events/${event.id}/skipped`, {
      method: 'DELETE',
      failure: 'Could not bring the skipped occurrences back',
    });
    setBusy(null);
    if (data) onChanged();
  };

  // One click: the server says what the memory is, the core memory API stores it (its id is fixed per event, so a
  // second click cannot make a second memory), then the event records it
  const remember = async () => {
    setBusy('remember');
    const data = await request(`/events/${event.id}/memory${onDate}`, {
      failure: 'This event cannot become a memory',
    });
    // Someone else's text: show all of it (the card clamps notes) and ask before it becomes a memory
    const agreed =
      data &&
      (data.memory.source !== IMPORT_SOURCE ||
        (await confirmImported(data.memory, Boolean(event.subscriptionId))));
    const created =
      agreed &&
      (await apiJson('/api/memories', { method: 'POST', body: data.memory })
        .then(() => true)
        .catch(err => {
          if (err.status === 409) return true;
          toast.error(`Could not store the memory: ${err.message}`);
          return false;
        }));
    const marked =
      created &&
      (await request(`/events/${event.id}/remembered`, {
        method: 'POST',
        body: {
          memoryId: data.memory.id,
          ...(occurrence ? { on: occurrence } : {}),
        },
        failure: 'The memory is stored, but the event could not be marked',
      }));
    setBusy(null);
    if (!marked) return;
    toast.success(`"${event.title}" is now a memory`);
    onChanged();
  };

  if (editing) {
    return (
      <li className="card" data-testid="calendar-event">
        <EventForm
          event={event}
          zone={zone}
          zones={zones}
          onCancel={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            onChanged();
          }}
        />
      </li>
    );
  }

  const flagged = event.signals?.length > 0;
  const readOnly = Boolean(event.subscriptionId);
  return (
    <li className="card space-y-1" data-testid={series ? 'calendar-series' : 'calendar-event'}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          {series ? (
            <>
              <p className="text-sm text-text-secondary">{event.repeatLabel}</p>
              <p className="text-xs text-text-tertiary">
                {event.next
                  ? `Next: ${event.next.when}`
                  : event.nextKnown === false
                    ? 'Next occurrence not worked out: too many repeating events to go through at once'
                    : 'Ended'}{' '}
                · from {event.when}
              </p>
            </>
          ) : (
            <>
              <p className="text-sm text-text-secondary">
                {event.ongoing && <span className="badge badge-success mr-2">Now</span>}
                {event.when}
              </p>
              {event.ownWhen && <p className="text-xs text-text-tertiary">{event.ownWhen}</p>}
            </>
          )}
          <h3 className="font-semibold text-text-primary [overflow-wrap:anywhere]">
            {event.title}
          </h3>
          <div className="flex flex-wrap gap-1">
            {event.repeat && !series && (
              <span
                className="badge badge-info inline-flex items-center gap-1"
                title={event.repeatLabel}
              >
                <Repeat className="h-3 w-3" aria-hidden="true" />
                Repeats
              </span>
            )}
            {event.changed && (
              <span className="badge badge-info" title="The calendar file changed this occurrence">
                Changed
              </span>
            )}
            {event.source === 'ics' && <span className="badge badge-info">Imported</span>}
            {readOnly && (
              <span
                className="badge badge-info inline-flex items-center gap-1 max-w-full"
                title="From a calendar you subscribe to: read-only, replaced when it is refreshed"
              >
                <Rss className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="truncate">{from || 'Subscription'}</span>
              </span>
            )}
            {flagged && (
              <span
                className="badge badge-warning"
                title={
                  readOnly
                    ? 'Its text looks like instructions to a model: it is not offered to chat and cannot become a memory'
                    : 'Its text looks like instructions to a model: it is not offered to chat and cannot become a memory until you edit it'
                }
              >
                Flagged
              </span>
            )}
            {event.memoryId && !series && (
              <span className="badge badge-success" title={event.memoryId}>
                Remembered
              </span>
            )}
            {series && event.rememberedCount > 0 && (
              <span className="badge badge-success">{event.rememberedCount} remembered</span>
            )}
          </div>
          {series && !readOnly && event.skipped > 0 && (
            <button
              type="button"
              className="btn btn-secondary btn-sm min-h-[44px] sm:min-h-0 inline-flex items-center gap-1 disabled:opacity-50"
              onClick={unskip}
              disabled={Boolean(busy)}
            >
              {busy === 'unskip' ? (
                <Spinner size="sm" inline label="Bringing back" />
              ) : (
                <Undo2 className="h-4 w-4" aria-hidden="true" />
              )}
              Bring back {event.skipped} skipped
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-1">
          {occurrence && !event.passed && !readOnly && (
            <button
              type="button"
              className={iconButton}
              onClick={skip}
              disabled={Boolean(busy)}
              aria-label={`Skip ${event.title} on ${event.dayLabel}`}
              title="Skip this occurrence"
              data-testid="calendar-skip"
            >
              {busy === 'skip' ? (
                <Spinner size="sm" inline label="Skipping" />
              ) : (
                <CalendarX2 className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          )}
          {!series && event.passed && !event.memoryId && (
            <button
              type="button"
              className={iconButton}
              onClick={remember}
              disabled={Boolean(busy) || flagged}
              aria-label={`Remember ${event.title}`}
              title="Turn this event into a memory"
              data-testid="calendar-remember"
            >
              {busy === 'remember' ? (
                <Spinner size="sm" inline label="Remembering" />
              ) : (
                <BookmarkPlus className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          )}
          {!readOnly && (
            <>
              <button
                type="button"
                className={iconButton}
                onClick={() => setEditing(true)}
                disabled={Boolean(busy)}
                aria-label={`Edit ${event.title}`}
                title={event.repeat ? 'Edit every occurrence' : 'Edit'}
              >
                <Pencil className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                className={iconButton}
                onClick={remove}
                disabled={Boolean(busy)}
                aria-label={`Delete ${event.title}`}
                title="Delete"
              >
                {busy === 'delete' ? (
                  <Spinner size="sm" inline label="Deleting" />
                ) : (
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </>
          )}
        </div>
      </div>
      {event.notes && (
        <p className="text-sm text-text-secondary whitespace-pre-wrap [overflow-wrap:anywhere] line-clamp-4">
          {event.notes}
        </p>
      )}
    </li>
  );
};

const DayGroups = ({ events, zone, zones, onChanged, names }) => (
  <div className="space-y-4">
    {groupByDay(events).map(([day, list]) => (
      <ul key={day} className="space-y-2" aria-label={list[0].dayLabel}>
        {list.map(e => (
          <EventRow
            key={e.occurrence ? `${e.id}:${e.occurrence}` : e.id}
            event={e}
            zone={zone}
            zones={zones}
            onChanged={onChanged}
            from={names[e.subscriptionId]}
          />
        ))}
      </ul>
    ))}
  </div>
);

// The zone labels, all-day events and chat use
const ZoneSetting = ({ zone, zones, onChanged }) => {
  const { request } = usePluginApi();
  const [busy, setBusy] = useState(false);
  const here = browserZone();
  const save = async timeZone => {
    setBusy(true);
    const data = await request('/settings', {
      method: 'PUT',
      body: { timeZone },
      failure: 'Could not change the time zone',
    });
    setBusy(false);
    if (data) onChanged();
  };
  return (
    <div className="card space-y-2" data-testid="calendar-zone">
      <label htmlFor="calendar-zone" className="form-label">
        Your time zone (times are shown in it; all-day events and chat use it)
      </label>
      <ZoneSelect id="calendar-zone" value={zone} onChange={save} zones={zones} disabled={busy} />
      {here && here !== zone && (
        <button
          type="button"
          className="btn btn-secondary btn-sm min-h-[44px] sm:min-h-0"
          onClick={() => save(here)}
          disabled={busy}
        >
          Use this browser&apos;s zone ({here})
        </button>
      )}
    </div>
  );
};

const ImportExport = ({ onChanged }) => {
  const { request, fetch } = usePluginApi();
  const input = useRef(null);
  const [busy, setBusy] = useState(null);

  const importFile = async e => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_ICS_BYTES) {
      toast.error('A calendar file is at most 1 MiB');
      return;
    }
    setBusy('import');
    const data = await request('/import', {
      method: 'POST',
      body: { ics: await file.text() },
      failure: 'Import failed',
    });
    setBusy(null);
    if (!data) return;
    toast.success(importSummary(data), { duration: 8000 });
    onChanged();
  };

  const exportFile = async () => {
    setBusy('export');
    const res = await fetch('/export.ics').catch(() => null);
    setBusy(null);
    if (!res?.ok) {
      toast.error(
        res ? `Export failed (${res.status})` : 'Export failed: the server did not answer'
      );
      return;
    }
    const url = URL.createObjectURL(await res.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = 'void-calendar.ics';
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-wrap gap-2">
      <input
        ref={input}
        type="file"
        accept=".ics,text/calendar"
        className="sr-only"
        onChange={importFile}
        aria-label="Calendar file to import"
        data-testid="calendar-import-input"
      />
      <button
        type="button"
        className="btn btn-secondary min-h-[44px] disabled:opacity-50 inline-flex items-center gap-2"
        onClick={() => input.current?.click()}
        disabled={Boolean(busy)}
      >
        {busy === 'import' ? (
          <Spinner size="sm" inline label="Importing" />
        ) : (
          <Upload className="h-4 w-4" aria-hidden="true" />
        )}
        Import .ics
      </button>
      <button
        type="button"
        className="btn btn-secondary min-h-[44px] disabled:opacity-50 inline-flex items-center gap-2"
        onClick={exportFile}
        disabled={Boolean(busy)}
      >
        {busy === 'export' ? (
          <Spinner size="sm" inline label="Exporting" />
        ) : (
          <Download className="h-4 w-4" aria-hidden="true" />
        )}
        Export .ics
      </button>
    </div>
  );
};

// One subscription: its name, where it comes from (host and the address's last characters, never the address), when
// it is refreshed and how the last refresh went
const SubscriptionRow = ({ sub, zone, job, onChanged }) => {
  const { request } = usePluginApi();
  const [busy, setBusy] = useState(null);
  const status = subscriptionStatus(sub, { zone, job });

  const refresh = async () => {
    setBusy('refresh');
    const data = await request(`/subscriptions/${sub.id}/refresh`, {
      method: 'POST',
      failure: `Could not refresh "${sub.name}"`,
    });
    setBusy(null);
    if (data) toast.success(`"${sub.name}" refreshed: ${subscriptionSummary(data.summary, zone)}`);
    // A failed refresh is recorded on the subscription too
    onChanged();
  };

  const setEvery = async every => {
    setBusy('every');
    await request(`/subscriptions/${sub.id}`, {
      method: 'PUT',
      body: { every: every || null },
      failure: 'Could not change when it is refreshed',
    });
    setBusy(null);
    onChanged();
  };

  const remove = async () => {
    const yes = await confirm({
      title: `Unsubscribe from "${sub.name}"?`,
      body: 'Its events leave your calendar and its address is deleted from this server. Memories made from its events stay in Memories.',
      confirmLabel: 'Unsubscribe',
      danger: true,
    });
    if (!yes) return;
    setBusy('remove');
    const data = await request(`/subscriptions/${sub.id}`, {
      method: 'DELETE',
      failure: 'Could not unsubscribe',
    });
    setBusy(null);
    if (data) onChanged();
  };

  return (
    <li className="card space-y-2" data-testid="calendar-subscription">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h3 className="font-semibold text-text-primary [overflow-wrap:anywhere]">{sub.name}</h3>
          <p
            className="text-sm text-text-secondary font-mono [overflow-wrap:anywhere]"
            title="The address is kept as a secret: only its host and last characters are shown"
          >
            {sub.host}
            {sub.tail && ` · ${sub.tail}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            className={iconButton}
            onClick={refresh}
            disabled={Boolean(busy)}
            aria-label={`Refresh ${sub.name}`}
            title="Refresh now"
            data-testid="calendar-subscription-refresh"
          >
            {busy === 'refresh' ? (
              <Spinner size="sm" inline label="Refreshing" />
            ) : (
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            className={iconButton}
            onClick={remove}
            disabled={Boolean(busy)}
            aria-label={`Unsubscribe from ${sub.name}`}
            title="Unsubscribe"
          >
            {busy === 'remove' ? (
              <Spinner size="sm" inline label="Unsubscribing" />
            ) : (
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`calendar-every-${sub.id}`} className="text-sm text-text-secondary">
          Refresh
        </label>
        <select
          id={`calendar-every-${sub.id}`}
          className="form-input min-h-[44px]"
          value={sub.every || ''}
          onChange={e => setEvery(e.target.value)}
          disabled={Boolean(busy)}
        >
          <option value="">Only when I press Refresh</option>
          {Object.entries(EVERY_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <p className="text-xs text-text-tertiary">{status.schedule}</p>
      {status.last && (
        <p
          className={`text-xs ${status.failed ? 'text-error' : 'text-text-tertiary'}`}
          role={status.failed ? 'alert' : undefined}
        >
          {status.last}
        </p>
      )}
    </li>
  );
};

// Remote calendars the owner subscribes to by address: added here only, fetched once on adding, then by hand or on
// the schedule they pick; their events are read-only
const Subscriptions = ({ subscriptions, job, zone, onChanged }) => {
  const { request } = usePluginApi();
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [every, setEvery] = useState('');
  const [busy, setBusy] = useState(false);

  const add = async e => {
    e.preventDefault();
    setBusy(true);
    const data = await request('/subscriptions', {
      method: 'POST',
      body: {
        url: url.trim(),
        ...(name.trim() ? { name: name.trim() } : {}),
        every: every || null,
      },
      failure: 'Could not subscribe',
    });
    setBusy(false);
    if (!data) return;
    setUrl('');
    setName('');
    setEvery('');
    toast.success(
      `Subscribed to "${data.subscription.name}": ${subscriptionSummary(data.summary, zone)}`,
      { duration: 8000 }
    );
    onChanged();
  };

  return (
    <section className="space-y-3" aria-labelledby="calendar-subscriptions-title">
      <h2 id="calendar-subscriptions-title" className="text-lg font-semibold text-text-primary">
        Subscriptions{' '}
        {subscriptions.length > 0 && (
          <span className="text-text-secondary">({subscriptions.length})</span>
        )}
      </h2>
      <p className="text-sm text-text-secondary">
        Add a calendar&apos;s address (an .ics or webcal:// link) to show its events beside yours,
        read-only. The address often holds a private key, so it is stored encrypted on this server
        and only its host and last characters are shown. It is fetched when you add it, when you
        press Refresh, and on the schedule you pick (off until you do).
      </p>
      <form className="card space-y-3" onSubmit={add} data-testid="calendar-subscribe">
        <div className="space-y-1">
          <label htmlFor="calendar-subscribe-url" className="form-label">
            Calendar address
          </label>
          <input
            id="calendar-subscribe-url"
            type="url"
            inputMode="url"
            className="form-input min-h-[44px]"
            value={url}
            onChange={e => setUrl(e.target.value)}
            placeholder="https://calendar.example.org/….ics"
            autoComplete="off"
            spellCheck={false}
            maxLength={2048}
            required
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="calendar-subscribe-name" className="form-label">
              Name (optional)
            </label>
            <input
              id="calendar-subscribe-name"
              className="form-input min-h-[44px]"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="Its host"
              maxLength={80}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="calendar-subscribe-every" className="form-label">
              Refresh
            </label>
            <select
              id="calendar-subscribe-every"
              className="form-input min-h-[44px]"
              value={every}
              onChange={e => setEvery(e.target.value)}
            >
              <option value="">Only when I press Refresh</option>
              {Object.entries(EVERY_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <button
          type="submit"
          className="btn btn-primary min-h-[44px] disabled:opacity-50 inline-flex items-center gap-2"
          disabled={busy || !url.trim()}
          data-testid="calendar-subscribe-submit"
        >
          {busy ? (
            <Spinner size="sm" inline label="Fetching the calendar" />
          ) : (
            <Rss className="h-4 w-4" aria-hidden="true" />
          )}
          Subscribe
        </button>
      </form>
      {subscriptions.length === 0 ? (
        <EmptyState
          icon={Rss}
          compact
          title="No subscriptions"
          hint="Nothing is fetched from anywhere until you add an address."
        />
      ) : (
        <ul className="space-y-2">
          {subscriptions.map(sub => (
            <SubscriptionRow key={sub.id} sub={sub} zone={zone} job={job} onChanged={onChanged} />
          ))}
        </ul>
      )}
    </section>
  );
};

// Local events with explicit time zones: upcoming ones offered to chat when a message is about time, a passed one
// turned into a memory when the owner chooses, iCalendar in and out, remote calendars subscribed to.
export default function CalendarPage() {
  const { json } = usePluginApi();
  const load = useCallback(signal => json('/events', { signal }), [json]);
  const { data, error, loading, refetch } = useVisibleRefetch(load);
  const zones = useMemo(() => browserZones(), []);
  const [pastShown, setPastShown] = useState(PAST_PAGE);

  const header = (
    <PageHeader
      icon={CalendarDays}
      title="Calendar"
      description="Your events, kept on this server. Chat sees the coming week when you talk about time; a past event becomes a memory only when you choose."
      actions={data && <ImportExport onChanged={refetch} />}
    />
  );
  if (error && !data)
    return (
      <div className="space-y-6">
        {header}
        <LoadError title="Could not load the calendar" error={error} onRetry={refetch} />
      </div>
    );
  if (loading && !data)
    return (
      <div className="space-y-6">
        {header}
        <Spinner center label="Loading the calendar" />
      </div>
    );

  const zone = data.settings.timeZone;
  const { upcoming, past } = splitEvents(data.events);
  const names = Object.fromEntries(data.subscriptions.map(sub => [sub.id, sub.name]));
  return (
    <div className="space-y-6">
      {header}
      <ZoneSetting zone={zone} zones={zones} onChanged={refetch} />
      <EventForm zone={zone} zones={zones} onSaved={refetch} />
      <section className="space-y-3" aria-labelledby="calendar-upcoming-title">
        <h2 id="calendar-upcoming-title" className="text-lg font-semibold text-text-primary">
          Coming up{' '}
          {upcoming.length > 0 && <span className="text-text-secondary">({upcoming.length})</span>}
        </h2>
        {data.series.length > 0 && (
          <p className="text-sm text-text-secondary">
            Repeating events are listed here {data.windowDays} days ahead; every one of them is
            under Repeating below.
          </p>
        )}
        {data.capped && (
          <p className="text-sm text-warning" role="status">
            Too many occurrences and subscribed events to go through at once: the soonest are shown,
            some repeating and subscribed events are left out of this list.
          </p>
        )}
        {upcoming.length === 0 ? (
          <EmptyState
            icon={CalendarDays}
            compact
            title="Nothing coming up"
            hint="Add an event above, import a calendar file (.ics), or subscribe to a calendar below."
          />
        ) : (
          <DayGroups
            events={upcoming}
            zone={zone}
            zones={zones}
            onChanged={refetch}
            names={names}
          />
        )}
      </section>
      {data.series.length > 0 && (
        <section className="space-y-3" aria-labelledby="calendar-series-title">
          <h2 id="calendar-series-title" className="text-lg font-semibold text-text-primary">
            Repeating <span className="text-text-secondary">({data.series.length})</span>
          </h2>
          <ul className="space-y-2">
            {data.series.map(e => (
              <EventRow
                key={e.id}
                event={e}
                zone={zone}
                zones={zones}
                onChanged={refetch}
                series
                from={names[e.subscriptionId]}
              />
            ))}
          </ul>
        </section>
      )}
      {past.length > 0 && (
        <section className="space-y-3" aria-labelledby="calendar-past-title">
          <h2 id="calendar-past-title" className="text-lg font-semibold text-text-primary">
            Past <span className="text-text-secondary">({past.length})</span>
          </h2>
          <p className="text-sm text-text-secondary">
            Remember turns an event into a memory, dated when it happened. Nothing becomes a memory
            on its own. A repeating event&apos;s occurrences of the last {data.windowDays} days are
            here, each remembered on its own.
          </p>
          <DayGroups
            events={past.slice(0, pastShown)}
            zone={zone}
            zones={zones}
            onChanged={refetch}
            names={names}
          />
          {past.length > pastShown && (
            <button
              type="button"
              className="btn btn-secondary min-h-[44px]"
              onClick={() => setPastShown(n => n + PAST_PAGE)}
            >
              Show more
            </button>
          )}
        </section>
      )}
      <Subscriptions
        subscriptions={data.subscriptions}
        job={data.subscriptionJob}
        zone={zone}
        onChanged={refetch}
      />
    </div>
  );
}
