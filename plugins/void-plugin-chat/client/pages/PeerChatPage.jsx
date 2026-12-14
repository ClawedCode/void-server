import React, { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import {
  ArrowLeft,
  BookmarkPlus,
  Lock,
  MessagesSquare,
  RotateCw,
  Send,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import {
  CustomSelect,
  EmptyState,
  LoadError,
  PageHeader,
  Spinner,
  Tabs,
  ToggleSwitch,
  confirm,
} from "@void/components/ui";
import { usePluginApi } from "@void/contexts/PluginContext";
import { useSocketEvent } from "@void/hooks/useSocketEvent";
import { useVisibleRefetch } from "@void/hooks/useVisibleRefetch";
import { apiJson } from "@void/utils/api";
import { formatDate, relativeTime } from "@void/utils/format";
import {
  TRUST_BADGE,
  charCount,
  deliveryOf,
  memoryFromMessage,
  peerLabel,
  signalText,
} from "../lib/peerChat.js";

const TABS = [
  { id: "conversations", label: "Conversations" },
  { id: "peers", label: "Peers" },
  { id: "settings", label: "Settings" },
];

const TONE_TEXT = {
  muted: "text-text-tertiary",
  warning: "text-warning",
  error: "text-error",
};

// One message, always as plain text: React escapes it, nothing is parsed as markdown, HTML or links
function MessageItem({ message, peerName, onRetry, onSave, busy }) {
  const mine = message.dir === "out";
  const delivery = deliveryOf(message);
  return (
    <li
      className={`flex ${mine ? "justify-end" : "justify-start"}`}
      data-testid="peer-chat-message"
    >
      <div
        className={`max-w-[85%] sm:max-w-[70%] rounded-lg border p-3 space-y-2 ${
          mine
            ? "border-primary/40 bg-primary/10"
            : "border-border bg-surface-raised"
        }`}
      >
        <p className="text-sm text-text-tertiary">
          {mine ? "You" : peerName} ·{" "}
          <time dateTime={message.at} title={formatDate(message.at)}>
            {relativeTime(message.at)}
          </time>
        </p>
        <p
          className="text-text-primary whitespace-pre-wrap break-words"
          data-testid="peer-chat-text"
        >
          {message.text}
        </p>
        {message.signals?.length > 0 && (
          <p
            className="text-xs text-warning flex items-start gap-1"
            data-testid="peer-chat-signals"
          >
            <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>
              Looks like it is written for a model:{" "}
              {signalText(message.signals)}. It is only shown here.
            </span>
          </p>
        )}
        {delivery && (
          <div className="flex flex-wrap items-center gap-2">
            <p
              className={`text-xs ${TONE_TEXT[delivery.tone]}`}
              data-testid="peer-chat-delivery"
            >
              {delivery.text}
            </p>
            {delivery.canRetry && (
              <button
                type="button"
                className="btn btn-secondary btn-sm min-h-11 sm:min-h-0"
                onClick={() => onRetry(message)}
                disabled={busy}
              >
                <RotateCw className="w-4 h-4" aria-hidden="true" /> Send again
              </button>
            )}
          </div>
        )}
        {!mine &&
          (message.memoryId ? (
            <p className="text-xs text-text-tertiary">Saved as a memory</p>
          ) : (
            <button
              type="button"
              className="btn btn-secondary btn-sm min-h-11 sm:min-h-0"
              onClick={() => onSave(message)}
              disabled={busy}
              data-testid="peer-chat-save-memory"
            >
              <BookmarkPlus className="w-4 h-4" aria-hidden="true" /> Save as
              memory
            </button>
          ))}
      </div>
    </li>
  );
}

function Thread({ serverId, settings, onBack, onChanged }) {
  const { json, request } = usePluginApi();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const { data, error, loading, refetch } = useVisibleRefetch(
    (signal) => json(`/conversations/${serverId}`, { signal }),
    { deps: [serverId] },
  );

  useSocketEvent(["chat:message", "connect"], (payload) => {
    if (!payload || payload.serverId === serverId) refetch();
  });

  if (loading && !data) return <Spinner label="Loading the conversation" />;
  if (!data)
    return (
      <LoadError
        title="Could not load the conversation"
        error={error}
        onRetry={refetch}
      />
    );

  const { conversation, peer } = data;
  const name = peer?.displayName || conversation.peerName || serverId;
  const canWrite = Boolean(peer?.allowed);
  const max = settings.maxChars;

  const send = async (event) => {
    event.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    const result = await request(`/conversations/${serverId}/messages`, {
      method: "POST",
      body: { text },
      failure: "Not sent",
    });
    setBusy(false);
    if (result) {
      setText("");
      if (result.message.status === "failed")
        toast.error("Kept here, but not delivered: see the message");
    }
    refetch();
    onChanged();
  };

  const retry = async (message) => {
    setBusy(true);
    await request(`/conversations/${serverId}/messages/${message.id}/retry`, {
      method: "POST",
      failure: "Not sent",
    });
    setBusy(false);
    refetch();
  };

  // The owner's choice, one click: the core memory API keeps it as someone else's words (source federation)
  const save = async (message) => {
    setBusy(true);
    const saved = await apiJson("/api/memories", {
      method: "POST",
      body: memoryFromMessage(message, {
        serverId,
        peerName: name === serverId ? null : name,
      }),
    }).catch((err) => {
      toast.error(`Not saved: ${err.message}`);
      return null;
    });
    if (saved?.memory?.id) {
      await request(
        `/conversations/${serverId}/messages/${message.id}/memory`,
        {
          method: "POST",
          body: { memoryId: saved.memory.id },
          failure: "Saved, but not marked here",
        },
      );
      toast.success("Saved as a memory, with this peer as its source");
    }
    setBusy(false);
    refetch();
  };

  const remove = async () => {
    const ok = await confirm({
      title: `Delete the conversation with ${name}?`,
      body: "This deletes this server's copy of every message in it. The peer keeps its own copy. Memories you saved from it stay.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    const result = await request(`/conversations/${serverId}`, {
      method: "DELETE",
      failure: "Not deleted",
    });
    if (result) {
      toast.success("Conversation deleted");
      onChanged();
      onBack();
    }
  };

  return (
    <section
      className="card space-y-4 min-w-0"
      aria-label={`Conversation with ${name}`}
      data-testid="peer-chat-thread"
    >
      <header className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn btn-secondary btn-sm min-h-11 md:hidden"
          onClick={onBack}
          aria-label="Back to conversations"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
        </button>
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold text-text-primary truncate">
            {name}
          </h2>
          <p className="text-xs text-text-tertiary font-mono truncate">
            {serverId}
          </p>
        </div>
        {peer && (
          <span
            className={`badge ${TRUST_BADGE[peer.trustLevel] || "badge-secondary"}`}
          >
            {peer.trustLevel}
          </span>
        )}
        {conversation.messages.length > 0 && (
          <button
            type="button"
            className="btn btn-danger btn-sm min-h-11 sm:min-h-0"
            onClick={remove}
            data-testid="peer-chat-delete"
          >
            <Trash2 className="w-4 h-4" aria-hidden="true" /> Delete
          </button>
        )}
      </header>

      {conversation.messages.length === 0 ? (
        <EmptyState
          compact
          icon={MessagesSquare}
          title="No messages yet"
          hint="What you write is kept here and on their server."
        />
      ) : (
        <ol className="space-y-3" data-testid="peer-chat-messages">
          {conversation.messages.map((m) => (
            <MessageItem
              key={`${m.dir}-${m.id}`}
              message={m}
              peerName={name}
              onRetry={retry}
              onSave={save}
              busy={busy}
            />
          ))}
        </ol>
      )}

      {canWrite ? (
        <form onSubmit={send} className="space-y-2">
          <label htmlFor="peer-chat-text" className="form-label">
            Message to {name}
          </label>
          <textarea
            id="peer-chat-text"
            className="form-input w-full"
            rows={3}
            value={text}
            maxLength={max}
            onChange={(e) => setText(e.target.value)}
            data-testid="peer-chat-input"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-text-tertiary flex items-center gap-1">
              <Lock className="w-3 h-3" aria-hidden="true" />
              Sealed to their server key and signed by this server
              {peer.transport === "relay" ? "; carried by the relay" : ""}.{" "}
              {charCount(text, max)}
            </p>
            <button
              type="submit"
              className="btn btn-primary min-h-11"
              disabled={busy || !text.trim()}
              data-testid="peer-chat-send"
            >
              <Send className="w-4 h-4" aria-hidden="true" /> Send
            </button>
          </div>
        </form>
      ) : (
        <p className="banner-info text-sm" data-testid="peer-chat-cannot-write">
          {peer
            ? peer.reasonText
            : "This server no longer lists this peer, or it is blocked on the Federation page."}
        </p>
      )}
    </section>
  );
}

function ConversationsTab({ settings, peers, onOpenPeers }) {
  const { json } = usePluginApi();
  const [selected, setSelected] = useState(null);
  const { data, error, loading, refetch } = useVisibleRefetch((signal) =>
    json("/conversations", { signal }),
  );
  useSocketEvent(["chat:message", "connect"], () => refetch());

  if (loading && !data) return <Spinner label="Loading conversations" />;
  if (!data)
    return (
      <LoadError
        title="Could not load conversations"
        error={error}
        onRetry={refetch}
      />
    );

  const conversations = data.conversations;
  const known = new Set(conversations.map((c) => c.serverId));
  const startable = (peers || []).filter(
    (p) => p.allowed && !known.has(p.serverId),
  );

  return (
    <div className="grid gap-4 md:grid-cols-[18rem_minmax(0,1fr)]">
      <aside
        className={`space-y-3 ${selected ? "hidden md:block" : ""}`}
        aria-label="Conversations"
      >
        <div className="card space-y-2">
          <p className="form-label">Write to a peer</p>
          {startable.length ? (
            <CustomSelect
              label="Write to a peer"
              placeholder="Choose a peer"
              options={startable.map((p) => ({
                value: p.serverId,
                label: peerLabel(p),
              }))}
              value={null}
              onChange={(value) => setSelected(value)}
            />
          ) : (
            <p className="text-sm text-text-secondary">
              No other peer can take part now.{" "}
              <button
                type="button"
                className="underline text-primary min-h-11 sm:min-h-0"
                onClick={onOpenPeers}
              >
                See who can, and why
              </button>
            </p>
          )}
        </div>
        {conversations.length === 0 ? (
          <EmptyState
            compact
            icon={MessagesSquare}
            title="No conversations"
            hint="Messages you write or receive appear here."
          />
        ) : (
          <ul
            className="card p-0 divide-y divide-border"
            data-testid="peer-chat-conversations"
          >
            {conversations.map((c) => (
              <li key={c.serverId}>
                <button
                  type="button"
                  className={`w-full text-left p-3 min-h-11 hover:bg-surface-hover ${
                    selected === c.serverId ? "bg-surface-raised" : ""
                  }`}
                  onClick={() => setSelected(c.serverId)}
                  aria-current={selected === c.serverId ? "true" : undefined}
                >
                  <span className="block text-text-primary truncate">
                    {c.peerName || c.serverId}
                  </span>
                  <span className="block text-xs text-text-tertiary truncate">
                    <span className="font-mono">{c.serverId}</span> ·{" "}
                    {relativeTime(c.lastAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>
      <div className={`${selected ? "" : "hidden md:block"} min-w-0`}>
        {selected ? (
          <Thread
            key={selected}
            serverId={selected}
            settings={settings}
            onBack={() => setSelected(null)}
            onChanged={refetch}
          />
        ) : (
          <EmptyState
            icon={MessagesSquare}
            title="Choose a conversation"
            hint="Or write to a peer that can take part."
          />
        )}
      </div>
    </div>
  );
}

function PeersTab({ peers, error, onRetry, onChange, settings }) {
  if (!peers && error)
    return (
      <LoadError title="Could not load peers" error={error} onRetry={onRetry} />
    );
  if (!peers) return <Spinner label="Loading peers" />;
  if (peers.length === 0) {
    return (
      <EmptyState
        icon={MessagesSquare}
        title="No federation peers"
        hint="Peers come from the Federation page: add one by its address, or wait for one on the relay."
      />
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-text-secondary">
        {settings.inbound === "verified"
          ? "Verified and trusted peers can take part, plus any peer you allow here."
          : "Only peers you allow here can take part."}{" "}
        An allow holds for the key the peer has now; blocking here stops its
        messages to you in peer chat only.
      </p>
      <ul className="space-y-2" data-testid="peer-chat-peers">
        {peers.map((p) => (
          <li key={p.serverId} className="card space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-text-primary min-w-0 truncate">
                {peerLabel(p)}
              </span>
              <span
                className={`badge ${TRUST_BADGE[p.trustLevel] || "badge-secondary"}`}
              >
                {p.trustLevel}
              </span>
              {p.transport === "relay" && (
                <span className="badge badge-info">relay only</span>
              )}
              <span
                className={`badge ${p.allowed ? "badge-success" : "badge-secondary"}`}
              >
                {p.allowed ? "can take part" : "cannot take part"}
              </span>
            </div>
            {!p.allowed && p.reasonText && (
              <p className="text-sm text-text-secondary">{p.reasonText}</p>
            )}
            {p.transport === "relay" && !p.verified && (
              <p className="text-xs text-warning">
                Its key was reported by the relay hub and cannot be verified:
                allow it only if you know who runs it.
              </p>
            )}
            <div className="flex flex-wrap gap-4">
              <ToggleSwitch
                label="Allow"
                enabled={p.explicitAllow}
                onChange={(allow) => onChange(p.serverId, { allow })}
              />
              <ToggleSwitch
                label="Block"
                enabled={p.blocked}
                onChange={(block) => onChange(p.serverId, { block })}
              />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SettingsTab({ settings, limits, onSave }) {
  const [draft, setDraft] = useState({
    maxChars: settings.maxChars,
    perHour: settings.perHour,
  });
  useEffect(
    () => setDraft({ maxChars: settings.maxChars, perHour: settings.perHour }),
    [settings.maxChars, settings.perHour],
  );

  const saveNumber = (key) => {
    const value = Number(draft[key]);
    if (value !== settings[key]) onSave({ [key]: value });
  };

  return (
    <div className="card space-y-4 max-w-2xl">
      <ToggleSwitch
        label="Take part in peer chat"
        enabled={settings.enabled}
        onChange={(enabled) => onSave({ enabled })}
      />
      <div className="space-y-1">
        <p className="form-label">Who can take part</p>
        <CustomSelect
          label="Who can take part"
          value={settings.inbound}
          onChange={(inbound) => onSave({ inbound })}
          options={[
            {
              value: "verified",
              label: "Verified peers, and peers I allow",
              description: "Verified or trusted on the Federation page",
            },
            {
              value: "allowlist",
              label: "Only peers I allow",
              description: "Each peer allowed by hand on the Peers tab",
            },
          ]}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="peer-chat-max-chars" className="form-label">
            Longest message, in characters
          </label>
          <input
            id="peer-chat-max-chars"
            type="number"
            className="form-input w-full"
            min={limits.maxChars.min}
            max={limits.maxChars.max}
            value={draft.maxChars}
            onChange={(e) =>
              setDraft((d) => ({ ...d, maxChars: e.target.value }))
            }
            onBlur={() => saveNumber("maxChars")}
          />
        </div>
        <div>
          <label htmlFor="peer-chat-per-hour" className="form-label">
            Messages a peer may send in an hour
          </label>
          <input
            id="peer-chat-per-hour"
            type="number"
            className="form-input w-full"
            min={limits.perHour.min}
            max={limits.perHour.max}
            value={draft.perHour}
            onChange={(e) =>
              setDraft((d) => ({ ...d, perHour: e.target.value }))
            }
            onBlur={() => saveNumber("perHour")}
          />
        </div>
      </div>
      <p className="text-xs text-text-tertiary">
        At most {limits.perMinute} a minute from any one peer. Received messages
        are shown here as plain text only: they are never given to a model, your
        chat or your memory unless you save one.
      </p>
    </div>
  );
}

// Direct messages with federation peers. No unread counts, presence, typing, read receipts or sounds: a
// conversation is there when the owner looks.
export default function PeerChatPage() {
  const { json, request } = usePluginApi();
  const [tab, setTab] = useState("conversations");
  const status = useVisibleRefetch((signal) => json("/status", { signal }));
  const peers = useVisibleRefetch((signal) => json("/peers", { signal }));

  const saveSettings = useCallback(
    async (patch) => {
      const result = await request("/settings", {
        method: "PUT",
        body: patch,
        failure: "Not saved",
      });
      if (result) {
        status.refetch();
        peers.refetch();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refetch functions are stable
    [request],
  );

  const changePeer = useCallback(
    async (serverId, patch) => {
      const result = await request(`/peers/${serverId}`, {
        method: "PUT",
        body: patch,
        failure: "Not changed",
      });
      if (result) peers.refetch();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refetch functions are stable
    [request],
  );

  const data = status.data;
  const header = (
    <PageHeader
      icon={MessagesSquare}
      title="Peer Chat"
      description="Direct messages with your federation peers, sealed to their server key and signed by yours."
      actions={
        data && (
          <span
            className={`badge ${data.settings.enabled ? "badge-success" : "badge-secondary"}`}
            data-testid="peer-chat-state"
          >
            {data.settings.enabled ? "On" : "Off"}
          </span>
        )
      }
    />
  );

  if (status.loading && !data) {
    return (
      <div className="space-y-6">
        {header}
        <Spinner label="Loading peer chat" />
      </div>
    );
  }
  if (!data) {
    return (
      <div className="space-y-6">
        {header}
        <LoadError
          title="Could not load peer chat"
          error={status.error}
          onRetry={status.refetch}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {header}
      {!data.federation.enabled && (
        <p className="banner-warning text-sm">
          Federation is off (Settings › Features): no message can be sent or
          received until it is on.
        </p>
      )}
      {data.identity && (
        <p className="text-xs text-text-tertiary">
          This server:{" "}
          <span className="font-mono">{peerLabel(data.identity)}</span>
        </p>
      )}
      {!data.settings.enabled ? (
        <EmptyState
          icon={MessagesSquare}
          title="Peer chat is off"
          hint="Turn it on to write to verified peers and peers you allow, and to receive their messages. Until then your server refuses every chat message."
          action={
            <button
              type="button"
              className="btn btn-primary min-h-11"
              onClick={() => saveSettings({ enabled: true })}
              data-testid="peer-chat-enable"
            >
              Turn on peer chat
            </button>
          }
        />
      ) : null}
      <Tabs tabs={TABS} value={tab} onChange={setTab} label="Peer chat">
        {(active) => {
          if (active === "peers") {
            return (
              <PeersTab
                peers={peers.data?.peers}
                error={peers.error}
                onRetry={peers.refetch}
                onChange={changePeer}
                settings={data.settings}
              />
            );
          }
          if (active === "settings")
            return (
              <SettingsTab
                settings={data.settings}
                limits={data.limits}
                onSave={saveSettings}
              />
            );
          return (
            <ConversationsTab
              settings={data.settings}
              peers={peers.data?.peers}
              onOpenPeers={() => setTab("peers")}
            />
          );
        }}
      </Tabs>
    </div>
  );
}
