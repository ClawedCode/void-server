import { AlertTriangle, Brain, Info, Settings } from 'lucide-react';

// "No AI preset" and memory-system status banners shown above the chat area.
function ChatStatusBanners({ hasProviders, neo4jStatus, navigate }) {
  return (
    <>
      {/* No providers banner */}
      {!hasProviders && (
        <div
          className="mb-4 p-4 rounded-lg border bg-surface"
          style={{ borderColor: 'var(--color-warning)' }}
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="w-5 h-5 flex-shrink-0 mt-0.5"
              style={{ color: 'var(--color-warning)' }}
            />
            <div className="flex-1">
              <h3 className="font-medium text-text-primary mb-1">No AI Preset Configured</h3>
              <p className="text-sm text-text-secondary mb-3">
                To chat with the Clawed egregore, set up an AI preset first. For local and private
                conversations, the recommended local setup takes a few clicks.
              </p>
              <div className="flex flex-wrap gap-3">
                <button
                  onClick={() => navigate('/settings/ai')}
                  className="btn btn-primary text-sm flex items-center gap-2"
                  data-testid="chat-open-ai-settings"
                >
                  <Settings size={14} />
                  Set up AI
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Memory status banner */}
      {neo4jStatus.available === true && (
        <div
          className="mb-4 p-3 rounded-lg border bg-surface flex items-center gap-3"
          style={{ borderColor: 'var(--color-success)' }}
        >
          <Brain className="w-5 h-5 flex-shrink-0" style={{ color: 'var(--color-success)' }} />
          <div className="flex-1">
            <span className="text-sm text-text-primary">
              Memory system active - relevant memories will be included in chat context
            </span>
          </div>
          <button
            onClick={() => navigate('/memories')}
            className="text-sm text-primary hover:underline"
          >
            View Memories
          </button>
        </div>
      )}

      {neo4jStatus.available === false && (
        <div
          className="mb-4 p-3 rounded-lg border bg-surface flex items-center gap-3"
          style={{ borderColor: 'var(--color-border)' }}
        >
          <Info className="w-5 h-5 flex-shrink-0 text-text-tertiary" />
          <div className="flex-1">
            <span className="text-sm text-text-secondary">
              Memory system offline - Neo4j not connected. Chat will work without memory context.
            </span>
          </div>
          <button
            onClick={() => navigate('/memories')}
            className="text-sm text-text-tertiary hover:text-text-secondary"
          >
            Setup
          </button>
        </div>
      )}
    </>
  );
}

export default ChatStatusBanners;
