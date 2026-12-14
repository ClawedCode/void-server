import React, { useState } from "react";
import toast from "react-hot-toast";
import {
  Ban,
  Check,
  Image,
  Inbox,
  Pencil,
  Radio,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import {
  CopyButton,
  EmptyState,
  LoadError,
  PageHeader,
  Spinner,
  ToggleSwitch,
  confirm,
} from "@void/components/ui";
import { usePlugin, usePluginApi } from "@void/contexts/PluginContext";
import { useSocketEvent } from "@void/hooks/useSocketEvent";
import { useVisibleRefetch } from "@void/hooks/useVisibleRefetch";

const POLL_MS = 15_000;
const MAX_TEXT = 280;
const MAX_TITLE = 80;

const when = (iso) => new Date(iso).toLocaleTimeString();

// A page address on this server, for the operator to copy into a browser or OBS
const LinkRow = ({ label, url, testId }) => (
  <div className="space-y-1">
    <div className="text-xs font-medium text-text-secondary">{label}</div>
    <div className="flex items-center gap-2">
      <code
        className="flex-1 min-w-0 truncate rounded border border-border bg-background px-2 py-1 text-xs text-text-primary"
        data-testid={testId}
      >
        {url}
      </code>
      <CopyButton text={url} label={`Copy ${label.toLowerCase()}`} />
    </div>
  </div>
);

const OpenSession = ({ onOpen }) => {
  const [title, setTitle] = useState("");
  const submit = (e) => {
    e.preventDefault();
    if (title.trim()) onOpen(title);
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
      <label className="flex-1 min-w-[16rem] space-y-1">
        <span className="form-label">Session title</span>
        <input
          className="form-input w-full"
          value={title}
          maxLength={MAX_TITLE}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="What are you coding today?"
          data-testid="livecode-title-input"
        />
      </label>
      <button
        type="submit"
        className="btn btn-primary"
        disabled={!title.trim()}
        data-testid="livecode-open-button"
      >
        Open session
      </button>
    </form>
  );
};

const SessionCard = ({ session, act }) => {
  const { mountPath } = usePlugin();
  const origin = window.location.origin;
  const rotate = async () => {
    const ok = await confirm({
      title: "Rotate the overlay token?",
      body: "The current OBS overlay address stops working. Paste the new one into OBS.",
      confirmLabel: "Rotate",
    });
    if (ok) act("/session/token", { method: "POST" }, "Overlay token rotated");
  };
  const close = async () => {
    const ok = await confirm({
      title: "Close the session?",
      body: "The audience page and the overlay stop answering. Pending suggestions stay until you clear them.",
      confirmLabel: "Close session",
      danger: true,
    });
    if (ok) act("/session/close", { method: "POST" }, "Session closed");
  };

  return (
    <section className="card space-y-4" data-testid="card-livecode-session">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2
            className="text-lg font-semibold text-text-primary"
            data-testid="livecode-session-title"
          >
            {session.title}
          </h2>
          <p className="text-xs text-text-secondary">
            Live since {when(session.openedAt)}
          </p>
        </div>
        <ToggleSwitch
          label="Suggestions open"
          enabled={session.submissions}
          onChange={(open) =>
            act(
              "/session/submissions",
              { method: "PUT", body: { open } },
              open ? "Suggestions open" : "Suggestions closed",
            )
          }
          testId="livecode-submissions-toggle"
        />
      </div>
      <LinkRow
        label="Audience page"
        url={`${origin}${mountPath}/join`}
        testId="livecode-audience-url"
      />
      <LinkRow
        label="OBS overlay"
        url={`${origin}${mountPath}/obs#${session.obsToken}`}
        testId="livecode-obs-url"
      />
      {session.latest && (
        <p className="text-sm text-text-secondary">
          On the overlay:{" "}
          <span className="text-text-primary">{session.latest.text}</span>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-secondary inline-flex items-center gap-2"
          onClick={rotate}
          data-testid="livecode-rotate-button"
        >
          <RefreshCw className="w-4 h-4" aria-hidden="true" /> Rotate overlay
          token
        </button>
        <button
          type="button"
          className="btn btn-danger"
          onClick={close}
          data-testid="livecode-close-button"
        >
          Close session
        </button>
      </div>
    </section>
  );
};

const Signals = ({ signals }) =>
  signals.length > 0 && (
    <div className="flex flex-wrap gap-1" data-testid="livecode-signals">
      {signals.map((code) => (
        <span
          key={code}
          className="badge badge-warning"
          title="Flagged by the untrusted-input check"
        >
          {code}
        </span>
      ))}
    </div>
  );

const PendingItem = ({ item, act }) => {
  const [draft, setDraft] = useState(null);
  const path = `/suggestions/${item.id}`;
  const block = async () => {
    const ok = await confirm({
      title: "Block this submitter?",
      body: "Their pending suggestions are removed and new ones are refused.",
      confirmLabel: "Block",
      danger: true,
    });
    if (ok) act(`${path}/block`, { method: "POST" }, "Submitter blocked");
  };

  return (
    <li
      className="space-y-2 rounded border border-border p-3"
      data-testid={`livecode-pending-item-${item.id}`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-text-secondary">
        <span>{item.name || "Anonymous"}</span>
        <span>{when(item.at)}</span>
      </div>
      {draft === null ? (
        <p className="whitespace-pre-wrap break-words text-text-primary">
          {item.text}
        </p>
      ) : (
        <textarea
          className="form-input w-full"
          rows={3}
          maxLength={MAX_TEXT}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          aria-label="Edited suggestion"
          data-testid="livecode-edit-input"
        />
      )}
      <Signals signals={item.signals} />
      <div className="flex flex-wrap gap-2">
        {draft === null ? (
          <>
            <button
              type="button"
              className="btn btn-success inline-flex items-center gap-1"
              onClick={() =>
                act(`${path}/approve`, { method: "POST", body: {} }, "Approved")
              }
              data-testid="livecode-approve-button"
            >
              <Check className="w-4 h-4" aria-hidden="true" /> Approve
            </button>
            <button
              type="button"
              className="btn btn-secondary inline-flex items-center gap-1"
              onClick={() => setDraft(item.text)}
              data-testid="livecode-edit-button"
            >
              <Pencil className="w-4 h-4" aria-hidden="true" /> Edit
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="btn btn-success inline-flex items-center gap-1"
              disabled={!draft.trim()}
              onClick={() =>
                act(
                  `${path}/approve`,
                  { method: "POST", body: { text: draft } },
                  "Approved with your edit",
                )
              }
              data-testid="livecode-approve-edit-button"
            >
              <Check className="w-4 h-4" aria-hidden="true" /> Approve edited
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setDraft(null)}
            >
              Cancel
            </button>
          </>
        )}
        <button
          type="button"
          className="btn btn-secondary inline-flex items-center gap-1"
          onClick={() => act(`${path}/reject`, { method: "POST" }, "Rejected")}
          data-testid="livecode-reject-button"
        >
          <X className="w-4 h-4" aria-hidden="true" /> Reject
        </button>
        <button
          type="button"
          className="btn btn-danger inline-flex items-center gap-1"
          onClick={block}
          data-testid="livecode-block-button"
        >
          <Ban className="w-4 h-4" aria-hidden="true" /> Block
        </button>
      </div>
    </li>
  );
};

const PendingCard = ({ pending, act }) => {
  const clear = async () => {
    const ok = await confirm({
      title: "Clear all pending suggestions?",
      body: `${pending.length} suggestion${pending.length === 1 ? "" : "s"} will be dropped.`,
      confirmLabel: "Clear",
      danger: true,
    });
    if (ok)
      act("/suggestions", { method: "DELETE" }, "Pending suggestions cleared");
  };
  return (
    <section className="card space-y-3" data-testid="card-livecode-pending">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-text-primary">
          Pending ({pending.length})
        </h2>
        {pending.length > 0 && (
          <button
            type="button"
            className="btn btn-secondary inline-flex items-center gap-1"
            onClick={clear}
            data-testid="livecode-clear-button"
          >
            <Trash2 className="w-4 h-4" aria-hidden="true" /> Clear
          </button>
        )}
      </div>
      {pending.length === 0 ? (
        <EmptyState
          compact
          icon={Inbox}
          title="Nothing waiting"
          hint="Audience suggestions appear here until you approve or reject them."
        />
      ) : (
        <ul className="space-y-2" data-testid="livecode-pending-list">
          {pending.map((item) => (
            <PendingItem key={item.id} item={item} act={act} />
          ))}
        </ul>
      )}
    </section>
  );
};

// A quote card of an approved suggestion, made by the Cards plugin over the plugin bus
const CardButton = ({ item }) => {
  const { request } = usePluginApi();
  const [busy, setBusy] = useState(false);
  const make = async () => {
    setBusy(true);
    const data = await request(`/approved/${item.id}/card`, {
      method: "POST",
      body: {},
    });
    setBusy(false);
    if (data) toast.success("Card saved on the Cards page");
  };
  return (
    <button
      type="button"
      className="btn btn-secondary btn-sm touch-target flex items-center gap-1"
      onClick={make}
      disabled={busy}
      title="Make a quote card with the Cards plugin"
      data-testid={`livecode-approved-card-${item.id}`}
    >
      {busy ? <Spinner size={14} inline /> : <Image className="w-4 h-4" />}
      Card
    </button>
  );
};

const ApprovedCard = ({ items }) => (
  <section className="card space-y-3" data-testid="card-livecode-approved">
    <h2 className="text-lg font-semibold text-text-primary">Approved</h2>
    {items.length === 0 ? (
      <p className="text-sm text-text-secondary">
        Approved suggestions line up here, one slot a minute, for what the
        session does next.
      </p>
    ) : (
      <ul className="space-y-1" data-testid="livecode-approved-list">
        {[...items].reverse().map((item) => (
          <li
            key={item.id}
            className="flex flex-wrap items-baseline gap-2 text-sm"
            data-testid={`livecode-approved-item-${item.id}`}
          >
            <span className="badge badge-secondary">{item.status}</span>
            <span className="min-w-0 flex-1 break-words text-text-primary">
              {item.payload.text}
            </span>
            {item.payload.edited && (
              <span className="text-xs text-text-tertiary">edited</span>
            )}
            <CardButton item={item} />
          </li>
        ))}
      </ul>
    )}
  </section>
);

const BlockedCard = ({ blocked, act }) =>
  blocked.length > 0 && (
    <section className="card space-y-3" data-testid="card-livecode-blocked">
      <h2 className="text-lg font-semibold text-text-primary">
        Blocked submitters ({blocked.length})
      </h2>
      <ul className="space-y-1">
        {blocked.map((entry) => (
          <li
            key={entry.submitter}
            className="flex items-center justify-between gap-2 text-sm"
          >
            <code className="text-text-secondary">
              {entry.submitter.slice(0, 8)}
            </code>
            <span className="text-xs text-text-tertiary">
              {new Date(entry.at).toLocaleString()}
            </span>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() =>
                act(
                  `/blocked/${entry.submitter}`,
                  { method: "DELETE" },
                  "Unblocked",
                )
              }
            >
              Unblock
            </button>
          </li>
        ))}
      </ul>
    </section>
  );

export default function LivecodePage() {
  const { json, request } = usePluginApi();
  const state = useVisibleRefetch((signal) => json("/state", { signal }), {
    intervalMs: POLL_MS,
  });
  const approved = useVisibleRefetch(
    (signal) => json("/approved", { signal }),
    { intervalMs: POLL_MS },
  );
  const refetch = () => {
    state.refetch();
    approved.refetch();
  };
  useSocketEvent(["livecode:changed", "connect"], refetch);

  // Runs an owner action, toasts the outcome and reloads the page's data
  const act = async (path, options, success) => {
    const data = await request(path, options);
    if (!data) return;
    toast.success(success);
    refetch();
  };

  const data = state.data;
  return (
    <div className="space-y-6" data-testid="livecode-page">
      <PageHeader
        icon={Radio}
        title="Live Code"
        description="Audience suggestions for your stream. Nothing a viewer sends is used until you approve it."
      />
      {!data && state.error && (
        <LoadError
          title="Could not load the session"
          error={state.error}
          onRetry={state.refetch}
        />
      )}
      {!data && !state.error && <Spinner center label="Loading" />}
      {data && (
        <>
          {data.session ? (
            <SessionCard session={data.session} act={act} />
          ) : (
            <section
              className="card space-y-3"
              data-testid="card-livecode-session"
            >
              <p className="text-sm text-text-secondary">
                No live session. Open one to get the audience page and the OBS
                overlay address; suggestions stay closed until you switch them
                on.
              </p>
              <OpenSession
                onOpen={(title) =>
                  act(
                    "/session",
                    { method: "POST", body: { title } },
                    "Session open",
                  )
                }
              />
            </section>
          )}
          <PendingCard pending={data.pending} act={act} />
          <ApprovedCard items={approved.data?.items ?? []} />
          <BlockedCard blocked={data.blocked} act={act} />
        </>
      )}
    </div>
  );
}
