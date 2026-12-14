import { useId } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Columns2, GitBranch, ThumbsDown, ThumbsUp } from 'lucide-react';
import toast from 'react-hot-toast';
import { EmptyState, LoadError, PageHeader, Spinner } from '../components/ui';
import { apiJson } from '../utils/api';
import { useVisibleRefetch } from '../hooks/useVisibleRefetch';
import { parseMessageContent } from '../components/chat/messageContent';
import { compareBranches, defaultPair, sideStats } from '../components/chat/branches';
import { speakableText } from '../lib/voice';

// Reply text as shown in chat, without memory labels (the chat itself shows them as chips)
const shownText = msg =>
  msg.role === 'assistant'
    ? speakableText(parseMessageContent(msg.content).displayContent)
    : msg.content;

function CompareMessage({ msg }) {
  const isReply = msg.role === 'assistant';
  return (
    <div
      className={`rounded-lg px-3 py-2 text-sm ${
        isReply ? 'bg-border/50 text-text-primary' : 'bg-primary/15 text-text-primary'
      }`}
      data-role={msg.role}
    >
      <div className="text-[10px] uppercase tracking-wide text-text-tertiary mb-1">
        {isReply ? 'AI' : 'You'}
      </div>
      <p className="whitespace-pre-wrap break-words">{shownText(msg)}</p>
      {isReply && (
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-text-tertiary mt-1">
          <span>
            {msg.servedBy || msg.provider || 'unknown preset'}
            {msg.model ? ` (${msg.model})` : ''}
          </span>
          {typeof msg.duration === 'number' && <span>{(msg.duration / 1000).toFixed(1)}s</span>}
          {msg.citations?.some(c => c.cited) && (
            <span>{msg.citations.filter(c => c.cited).length} cited</span>
          )}
          {msg.pluginContext?.some(e => e.cited) && (
            <span className="text-warning">
              {msg.pluginContext.filter(e => e.cited).length} plugin{' '}
              {msg.pluginContext.filter(e => e.cited).length === 1 ? 'block' : 'blocks'} cited
            </span>
          )}
          {msg.retryOf && <span>tried again</span>}
          {msg.rating === 'up' && (
            <ThumbsUp size={12} className="text-success" aria-label="Useful" />
          )}
          {msg.rating === 'down' && (
            <ThumbsDown size={12} className="text-error" aria-label="Missed the point" />
          )}
        </p>
      )}
    </div>
  );
}

function Side({ branch, messages, onOpen, testId }) {
  const stats = sideStats(messages);
  return (
    <section
      className="flex flex-col min-w-0 border border-border rounded-lg bg-surface"
      data-testid={testId}
    >
      <header className="p-3 border-b border-border flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-medium text-text-primary truncate flex items-center gap-1.5">
            <GitBranch size={14} className="flex-shrink-0" />
            {branch.name}
          </h2>
          <p className="text-xs text-text-tertiary">
            {stats.replies} {stats.replies === 1 ? 'reply' : 'replies'} · {stats.words} words
            {stats.meanSeconds !== null && ` · ${stats.meanSeconds.toFixed(1)}s per reply`}
          </p>
        </div>
        <button type="button" className="btn btn-secondary text-sm" onClick={onOpen}>
          Continue here
        </button>
      </header>
      <div className="p-3 space-y-3">
        {messages.length ? (
          messages.map(m => <CompareMessage key={m.id} msg={m} />)
        ) : (
          <p className="text-sm text-text-tertiary">
            Nothing after the shared part: this branch ends where the other one goes on.
          </p>
        )}
      </div>
    </section>
  );
}

/**
 * Two branches of a chat side by side, from where they part: the replies of each, with the preset and model that
 * wrote them, their time and rating. /chat/:id/compare?a=<branch>&b=<branch>; without them, the active branch and
 * the newest other one.
 */
function ChatComparePage() {
  const { id: chatId } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const id = useId();

  const { data, error, loading, refetch } = useVisibleRefetch(
    signal => apiJson(`/api/chat/${chatId}`, { signal }).then(d => d.chat),
    { deps: [chatId] }
  );

  if (!data) {
    if (error && !loading) {
      return <LoadError title="Could not load the chat" error={error} onRetry={refetch} />;
    }
    return <Spinner center label="Loading chat" />;
  }

  const chat = data;
  const fallback = defaultPair(chat);
  const a = params.get('a') || fallback?.a;
  const b = params.get('b') || fallback?.b;
  const cmp = fallback && a !== b ? compareBranches(chat, a, b) : null;
  const pick = (key, value) => {
    const next = new URLSearchParams(params);
    next.set('a', a);
    next.set('b', b);
    next.set(key, value);
    setParams(next, { replace: true });
  };

  const open = async branchId => {
    const ok = await apiJson(`/api/chat/${chatId}/branch/${encodeURIComponent(branchId)}`, {
      method: 'PUT',
      body: { setActive: true },
    }).then(
      () => true,
      err => {
        toast.error(err.message);
        return false;
      }
    );
    if (ok) navigate(`/chat/${chatId}`);
  };

  const back = (
    <button
      type="button"
      className="btn btn-secondary text-sm flex items-center gap-1"
      onClick={() => navigate(`/chat/${chatId}`)}
      data-testid="compare-back"
    >
      <ArrowLeft size={16} /> Back to chat
    </button>
  );
  const shared = cmp?.shared || [];
  const lastShared = shared[shared.length - 1];

  return (
    <div className="h-full overflow-y-auto" data-testid="chat-compare-page">
      <PageHeader
        icon={Columns2}
        title="Compare branches"
        description={chat.title}
        actions={back}
      />

      {!fallback ? (
        <EmptyState
          icon={GitBranch}
          title="Only one branch"
          hint="Use Try again on a reply, or fork the conversation, to get a second branch to compare."
          action={back}
        />
      ) : (
        <>
          <div className="flex flex-wrap gap-4 mb-4">
            {[
              ['a', a, 'Left'],
              ['b', b, 'Right'],
            ].map(([key, value, label]) => (
              <div key={key} className="min-w-0">
                <label htmlFor={`${id}-${key}`} className="block text-xs text-text-secondary mb-1">
                  {label}
                </label>
                <select
                  id={`${id}-${key}`}
                  value={value}
                  onChange={e => pick(key, e.target.value)}
                  className="form-input text-sm max-w-full"
                  data-testid={`compare-select-${key}`}
                >
                  {chat.branches.map(br => (
                    <option key={br.id} value={br.id}>
                      {br.name}
                      {br.id === chat.activeBranchId ? ' (active)' : ''}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>

          {!cmp ? (
            <EmptyState
              icon={Columns2}
              title={a === b ? 'The same branch twice' : 'Branch not found'}
              hint="Pick two different branches above."
              compact
            />
          ) : (
            <>
              {lastShared && (
                <div className="mb-4" data-testid="compare-shared">
                  <p className="text-xs text-text-tertiary mb-1">
                    {shared.length} shared {shared.length === 1 ? 'message' : 'messages'}; they part
                    after:
                  </p>
                  <CompareMessage msg={lastShared} />
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pb-4">
                <Side
                  branch={cmp.branchA}
                  messages={cmp.a}
                  onOpen={() => open(cmp.branchA.id)}
                  testId="compare-side-a"
                />
                <Side
                  branch={cmp.branchB}
                  messages={cmp.b}
                  onOpen={() => open(cmp.branchB.id)}
                  testId="compare-side-b"
                />
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

export default ChatComparePage;
