import React, { useState } from 'react';
import { ChevronDown, Brain } from 'lucide-react';
import ForkButton from './ForkButton';
import RateButtons from './RateButtons';
import FoldMarker from './FoldMarker';
import DebugPanel from './DebugPanel';
import { parseMessageContent } from './messageContent';
import { Spinner } from '../ui';

/**
 * Collapsible thinking block component
 */
function ThinkingBlock({ content }) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className="mb-2">
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center gap-1 text-xs text-text-tertiary hover:text-text-secondary transition-colors"
      >
        <ChevronDown size={14} className={`transition-transform ${isOpen ? '' : '-rotate-90'}`} />
        <span>Thinking...</span>
      </button>
      {isOpen && (
        <div className="mt-2 p-2 text-xs text-text-tertiary bg-background/50 rounded border border-border/50 whitespace-pre-wrap">
          {content}
        </div>
      )}
    </div>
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

// Messages of the active branch, with the fold marker and the in-flight "Thinking..." row.
// ratings: { [messageId]: 'up' | 'down' | 'none' } set in this session, over the ratings the messages were loaded with.
function ChatMessageList({
  messages,
  fold,
  isLoading,
  onFork,
  onRate,
  ratings = {},
  messagesEndRef,
}) {
  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4">
      {messages.length === 0 ? (
        <div className="flex items-center justify-center h-full text-text-tertiary">
          <p>Start a conversation...</p>
        </div>
      ) : (
        messages.map((msg, index) => {
          const { thinkContent, memories, displayContent } =
            msg.role === 'assistant'
              ? parseMessageContent(msg.content)
              : { thinkContent: null, memories: [], displayContent: msg.content };

          return (
            <React.Fragment key={msg.id || index}>
              <div
                className={`group flex items-start gap-2 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                {/* Fork button - left side for assistant messages (not on first message) */}
                {msg.role === 'assistant' &&
                  msg.id &&
                  !msg.id.startsWith('temp-') &&
                  msg.parentId && (
                    <div className="flex-shrink-0 pt-2">
                      <ForkButton messageId={msg.id} onFork={onFork} disabled={isLoading} />
                    </div>
                  )}
                <div
                  className={`max-w-[80%] rounded-lg px-4 py-2 ${
                    msg.role === 'user'
                      ? 'bg-primary text-background'
                      : 'bg-border/50 text-text-primary'
                  }`}
                  data-role={msg.role}
                >
                  {thinkContent && <ThinkingBlock content={thinkContent} />}
                  <p className="whitespace-pre-wrap">{displayContent}</p>
                  {memories.length > 0 && <MemoryBlock memories={memories} />}
                  {msg.duration && (
                    <p className="text-xs opacity-60 mt-1">
                      {msg.provider}
                      {msg.model ? ` (${msg.model})` : ''} • {(msg.duration / 1000).toFixed(1)}s
                      {msg.policy && (
                        <span data-testid="chat-policy-outcome">
                          {' '}
                          • policy: {msg.policy.outcome}
                        </span>
                      )}
                    </p>
                  )}
                  {msg.debug && <DebugPanel debug={msg.debug} />}
                  {msg.role === 'assistant' && onRate && msg.id && !msg.id.startsWith('temp-') && (
                    <RateButtons
                      messageId={msg.id}
                      rating={ratings[msg.id] ?? msg.rating}
                      onRate={onRate}
                      disabled={isLoading}
                    />
                  )}
                </div>
              </div>
              {fold && msg.id === fold.boundaryMessageId && <FoldMarker fold={fold} />}
            </React.Fragment>
          );
        })
      )}
      {isLoading && (
        <div className="flex justify-start">
          <div className="bg-border/50 rounded-lg px-4 py-2 flex items-center gap-2 text-text-secondary">
            <Spinner size={16} inline />
            <span>Thinking...</span>
          </div>
        </div>
      )}
      <div ref={messagesEndRef} />
    </div>
  );
}

export default ChatMessageList;
