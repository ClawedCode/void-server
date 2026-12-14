import React, { useEffect, useState } from 'react';
import { ChevronDown, Brain, Quote, Lightbulb, Plug } from 'lucide-react';
import ForkButton from './ForkButton';
import FoldMarker from './FoldMarker';
import DebugPanel from './DebugPanel';
import ReplyActions from './ReplyActions';
import { parseMessageContent } from './messageContent';
import { citationView, citationSegments, citedRefs, pluginContextView } from './citations';
import { Spinner } from '../ui';

const wordCount = text => (text?.trim() ? text.trim().split(/\s+/).length : 0);

/**
 * The model's reasoning for a reply, folded by default. `expanded` is the chat-wide choice (the header's
 * expand/collapse control); the block's own toggle overrides it until that choice changes again.
 */
function ThinkingBlock({ content, expanded }) {
  const [isOpen, setIsOpen] = useState(expanded);
  useEffect(() => setIsOpen(expanded), [expanded]);
  const words = wordCount(content);

  return (
    <div className="mb-2" data-testid="chat-thinking">
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        aria-expanded={isOpen}
        className="touch-target flex items-center gap-1 text-xs text-text-tertiary hover:text-text-secondary transition-colors"
        data-testid="chat-thinking-toggle"
      >
        <Lightbulb size={12} />
        <ChevronDown size={14} className={`transition-transform ${isOpen ? '' : '-rotate-90'}`} />
        <span>
          Reasoning · {words} {words === 1 ? 'word' : 'words'}
        </span>
      </button>
      {isOpen && (
        <div className="mt-2 p-2 text-xs text-text-tertiary bg-background/50 rounded border border-border/50 whitespace-pre-wrap break-words max-h-80 overflow-y-auto">
          {content}
        </div>
      )}
    </div>
  );
}

// A chip's tooltip line: a memory's preview, or a plugin block's source and the exact text the reply saw
const refTitle = r =>
  r.kind === 'plugin'
    ? `${r.ref} · from plugin "${r.plugin}" (${r.provider}), plugin-supplied untrusted data:\n${r.preview}`
    : `${r.ref}: ${r.preview}`;

const refsLabel = refs => {
  const memories = refs.filter(r => r.kind !== 'plugin').map(r => r.ref);
  const blocks = refs.filter(r => r.kind === 'plugin').map(r => `${r.ref} from ${r.plugin}`);
  return [
    memories.length ? `memory ${memories.join(', ')}` : null,
    blocks.length ? `plugin-supplied untrusted context ${blocks.join(', ')}` : null,
  ]
    .filter(Boolean)
    .join(' and ');
};

/**
 * The reply text with each citation bracket drawn as a chip naming the memories and plugin blocks it cites.
 * Clicking a chip opens the lists below the reply with those entries marked.
 */
function CitedText({ segments, onCite }) {
  return (
    <p className="whitespace-pre-wrap break-words">
      {segments.map((seg, i) =>
        seg.refs ? (
          <button
            key={i}
            type="button"
            onClick={() => onCite(seg.refs.map(r => r.ref))}
            title={seg.refs.map(refTitle).join('\n')}
            aria-label={`Cites ${refsLabel(seg.refs)}`}
            className={`mx-0.5 px-1 rounded align-baseline font-mono text-[11px] border transition-colors ${
              seg.refs.some(r => r.untrusted)
                ? 'border-warning/50 text-warning bg-warning/10 hover:bg-warning/20'
                : 'border-primary/40 text-primary bg-primary/10 hover:bg-primary/20'
            }`}
            data-testid="chat-citation-chip"
          >
            {seg.refs.map(r => (r.kind === 'plugin' ? `${r.ref} ${r.plugin}` : r.ref)).join(' · ')}
          </button>
        ) : (
          <React.Fragment key={i}>{seg.text}</React.Fragment>
        )
      )}
    </p>
  );
}

/**
 * Memory block component - shows memories being created
 */
function MemoryBlock({ memories }) {
  const [isOpen, setIsOpen] = useState(false);

  if (!memories || memories.length === 0) return null;

  return (
    <div className="mb-2">
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center gap-1.5 text-xs text-highlight hover:text-highlight transition-colors"
      >
        <Brain size={12} />
        <ChevronDown size={14} className={`transition-transform ${isOpen ? '' : '-rotate-90'}`} />
        <span>
          {memories.length} {memories.length === 1 ? 'memory' : 'memories'} created
        </span>
      </button>
      {isOpen && (
        <div className="mt-2 space-y-2">
          {memories.map((memory, index) => (
            <div
              key={index}
              className="p-2 text-xs bg-highlight/10 border border-highlight/30 rounded"
            >
              <div className="flex items-center justify-between mb-1">
                <span className="text-highlight font-medium">Memory #{index + 1}</span>
                <span className="text-highlight/60">importance: {memory.importance}</span>
              </div>
              <div className="text-text-secondary whitespace-pre-wrap">{memory.content}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The memories a reply drew on: every memory that was in the prompt, the ones the reply cites by label first.
 */
function CitationsBlock({ citations, isOpen, setIsOpen, marked = [] }) {
  const view = citationView(citations);
  if (!view) return null;

  return (
    <div className="mt-2" data-testid="chat-citations">
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        aria-expanded={isOpen}
        className="touch-target flex items-center gap-1.5 text-xs text-text-tertiary hover:text-text-secondary transition-colors"
        data-testid="chat-citations-toggle"
      >
        <Quote size={12} />
        <ChevronDown size={14} className={`transition-transform ${isOpen ? '' : '-rotate-90'}`} />
        <span>{view.label}</span>
      </button>
      {isOpen && (
        <ul className="mt-2 space-y-1">
          {view.items.map(c => (
            <li
              key={c.ref}
              data-testid={`chat-citation-${c.ref}`}
              className={`p-2 text-xs rounded border ${
                marked.includes(c.ref)
                  ? 'border-primary bg-primary/15 ring-1 ring-primary'
                  : c.cited
                    ? 'border-primary/40 bg-primary/5'
                    : 'border-border/50 bg-background/50'
              }`}
            >
              <div className="flex flex-wrap items-center gap-2 mb-1 text-[10px]">
                <span className="font-mono text-primary">[{c.ref}]</span>
                <span className={c.cited ? 'text-primary' : 'text-text-tertiary'}>{c.status}</span>
                {c.category && <span className="text-text-tertiary">{c.category}</span>}
                {c.untrusted && <span className="text-warning">shared by others</span>}
              </div>
              <div className="text-text-secondary whitespace-pre-wrap break-words">{c.preview}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The plugin context a reply had: every plugin block in its prompt (cited ones first) with the exact text the
 * reply saw, marked as plugin-supplied untrusted data, then the providers whose block was left out and why.
 */
function PluginContextBlock({ entries, isOpen, setIsOpen, marked = [] }) {
  const view = pluginContextView(entries);
  if (!view) return null;

  return (
    <div className="mt-2" data-testid="chat-plugin-context">
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        aria-expanded={isOpen}
        className="touch-target flex items-center gap-1.5 text-xs text-text-tertiary hover:text-text-secondary transition-colors"
        data-testid="chat-plugin-context-toggle"
      >
        <Plug size={12} />
        <ChevronDown size={14} className={`transition-transform ${isOpen ? '' : '-rotate-90'}`} />
        <span>{view.label}</span>
      </button>
      {isOpen && (
        <div className="mt-2 space-y-1">
          <p className="text-[11px] text-warning">
            Supplied by plugins, not by you: untrusted data, shown exactly as this reply saw it.
          </p>
          <ul className="space-y-1">
            {view.items.map(e => (
              <li
                key={e.key}
                data-testid={`chat-plugin-context-${e.ref || e.key}`}
                className={`p-2 text-xs rounded border ${
                  e.ref && marked.includes(e.ref)
                    ? 'border-warning bg-warning/15 ring-1 ring-warning'
                    : e.status === 'sent'
                      ? 'border-warning/40 bg-warning/5'
                      : 'border-border/50 bg-background/50'
                }`}
              >
                <div className="flex flex-wrap items-center gap-2 mb-1 text-[10px]">
                  {e.ref && <span className="font-mono text-warning">[{e.ref}]</span>}
                  <span className="text-text-primary font-medium">{e.name}</span>
                  <span className="text-text-tertiary">{e.provider}</span>
                  <span className={e.cited ? 'text-warning' : 'text-text-tertiary'}>
                    {e.statusText}
                  </span>
                  {e.status === 'sent' && (
                    <span className="text-text-tertiary">{e.tokens} tok</span>
                  )}
                  {e.flagged && (
                    <span className="text-error" title="Prompt-injection signals in this text">
                      flagged: {e.signals.join(', ')}
                    </span>
                  )}
                </div>
                {e.status === 'sent' &&
                  (e.text ? (
                    <div className="text-text-secondary whitespace-pre-wrap break-words">
                      {e.text}
                    </div>
                  ) : (
                    <div className="text-text-tertiary italic">Text not kept for this reply.</div>
                  ))}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * One message bubble. AI replies get their reasoning, inline citation chips, the memory list, the metadata line
 * and the reply actions (rate, try again, read aloud, other replies to the same question).
 */
function MessageBubble({ msg, chat, isLoading, expandThinking, actions }) {
  const [citationsOpen, setCitationsOpen] = useState(false);
  const [pluginContextOpen, setPluginContextOpen] = useState(false);
  const [marked, setMarked] = useState([]);
  const isReply = msg.role === 'assistant';
  const { thinkContent, memories, displayContent } = isReply
    ? parseMessageContent(msg.content)
    : { thinkContent: null, memories: [], displayContent: msg.content };
  // Reasoning stored apart from the text (newer replies), or inline in an older reply
  const thinking = isReply ? msg.thinking || thinkContent : null;
  const segments = isReply
    ? citationSegments(displayContent, msg.content, citedRefs(msg.citations, msg.pluginContext))
    : [{ text: displayContent }];
  const stored = msg.id && !msg.id.startsWith('temp-');

  // A chip opens the list of each kind it cites: memories (M) and plugin blocks (P)
  const cite = refs => {
    setMarked(refs);
    if (refs.some(r => r.startsWith('M'))) setCitationsOpen(true);
    if (refs.some(r => r.startsWith('P'))) setPluginContextOpen(true);
  };

  return (
    <div
      className={`group flex items-start gap-2 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
    >
      {/* Fork button - left side for assistant messages (not on first message) */}
      {isReply && stored && msg.parentId && (
        <div className="flex-shrink-0 pt-2">
          <ForkButton messageId={msg.id} onFork={actions.onFork} disabled={isLoading} />
        </div>
      )}
      <div
        className={`max-w-[92%] sm:max-w-[80%] min-w-0 rounded-lg px-3 sm:px-4 py-2 ${
          msg.role === 'user' ? 'bg-primary text-background' : 'bg-border/50 text-text-primary'
        }`}
        data-role={msg.role}
        data-message-id={msg.id}
      >
        {thinking && <ThinkingBlock content={thinking} expanded={expandThinking} />}
        <CitedText segments={segments} onCite={cite} />
        {memories.length > 0 && <MemoryBlock memories={memories} />}
        {isReply && (
          <CitationsBlock
            citations={msg.citations}
            isOpen={citationsOpen}
            setIsOpen={open => {
              setCitationsOpen(open);
              if (!open) setMarked([]);
            }}
            marked={marked}
          />
        )}
        {isReply && (
          <PluginContextBlock
            entries={msg.pluginContext}
            isOpen={pluginContextOpen}
            setIsOpen={open => {
              setPluginContextOpen(open);
              if (!open) setMarked([]);
            }}
            marked={marked}
          />
        )}
        {msg.duration && (
          <p className="text-xs opacity-60 mt-1 break-words">
            {msg.servedBy || msg.provider}
            {msg.model ? ` (${msg.model})` : ''} • {(msg.duration / 1000).toFixed(1)}s
            {msg.retryOf && <span data-testid="chat-retry-note"> • tried again</span>}
            {msg.policy && (
              <span data-testid="chat-policy-outcome"> • policy: {msg.policy.outcome}</span>
            )}
          </p>
        )}
        {msg.debug && <DebugPanel debug={msg.debug} />}
        {isReply && stored && (
          <ReplyActions
            msg={msg}
            chat={chat}
            spokenText={displayContent}
            disabled={isLoading}
            {...actions}
          />
        )}
      </div>
    </div>
  );
}

// Messages of the active branch, with the fold marker and the in-flight "Thinking..." row.
// actions: { onFork, onRate, ratings, onRetry, providers, onSwitchBranch, speech } for the reply actions;
// ratings: { [messageId]: 'up' | 'down' | 'none' } set in this session, over the ratings the messages were loaded with.
function ChatMessageList({
  messages,
  chat,
  fold,
  isLoading,
  pendingLabel = 'Thinking...',
  expandThinking = false,
  actions,
  messagesEndRef,
}) {
  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4" data-testid="chat-messages">
      {messages.length === 0 ? (
        <div className="flex items-center justify-center h-full text-text-tertiary">
          <p>Start a conversation...</p>
        </div>
      ) : (
        messages.map((msg, index) => (
          <React.Fragment key={msg.id || index}>
            <MessageBubble
              msg={msg}
              chat={chat}
              isLoading={isLoading}
              expandThinking={expandThinking}
              actions={actions}
            />
            {fold && msg.id === fold.boundaryMessageId && <FoldMarker fold={fold} />}
          </React.Fragment>
        ))
      )}
      {isLoading && (
        <div className="flex justify-start">
          <div className="bg-border/50 rounded-lg px-4 py-2 flex items-center gap-2 text-text-secondary">
            <Spinner size={16} inline />
            <span>{pendingLabel}</span>
          </div>
        </div>
      )}
      <div ref={messagesEndRef} />
    </div>
  );
}

export default ChatMessageList;
