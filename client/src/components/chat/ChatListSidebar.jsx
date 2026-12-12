import { ChevronLeft, ChevronRight, GitBranch, MessageSquare, Plus, Trash2 } from 'lucide-react';

// Collapsible list of chats with the New Chat button.
function ChatListSidebar({
  chats,
  activeChatId,
  open,
  onToggle,
  hasProviders,
  onNewChat,
  onSelect,
  onDelete,
}) {
  return (
    <div
      className={`flex flex-col border border-border rounded-lg bg-surface transition-all ${
        open ? 'w-64' : 'w-12'
      }`}
    >
      {/* Sidebar header */}
      <div className="p-2 border-b border-border flex items-center justify-between">
        {open && <span className="text-sm font-medium text-text-primary">Chats</span>}
        <button onClick={onToggle} className="p-1 rounded hover:bg-border/50 text-text-secondary">
          {open ? <ChevronLeft size={18} /> : <ChevronRight size={18} />}
        </button>
      </div>

      {/* New chat button */}
      <div className="p-2 border-b border-border">
        <button
          onClick={onNewChat}
          disabled={!hasProviders}
          className={`w-full btn btn-primary flex items-center justify-center gap-2 ${
            open ? '' : 'p-2'
          } ${!hasProviders ? 'opacity-50 cursor-not-allowed' : ''}`}
          title={!hasProviders ? 'Configure a provider first' : 'New Chat'}
        >
          <Plus size={18} />
          {open && <span>New Chat</span>}
        </button>
      </div>

      {/* Chat list */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {chats.map(chat => (
          <div
            key={chat.id}
            className={`group flex items-center gap-2 p-2 rounded-lg cursor-pointer transition-colors ${
              activeChatId === chat.id
                ? 'bg-primary/10 text-primary'
                : 'hover:bg-border/50 text-text-primary'
            }`}
            onClick={() => onSelect(chat.id)}
          >
            <MessageSquare size={16} className="flex-shrink-0" />
            {open && (
              <>
                <div className="flex-1 min-w-0">
                  <span className="block truncate text-sm">{chat.title}</span>
                  {chat.branchCount > 1 && (
                    <span className="flex items-center gap-1 text-xs text-text-tertiary">
                      <GitBranch size={10} />
                      {chat.branchCount} branches
                    </span>
                  )}
                </div>
                <button
                  onClick={e => {
                    e.stopPropagation();
                    onDelete(chat.id);
                  }}
                  className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-error/20 text-error"
                >
                  <Trash2 size={14} />
                </button>
              </>
            )}
          </div>
        ))}
        {chats.length === 0 && open && (
          <p className="text-center text-text-tertiary text-sm py-4">No chats yet</p>
        )}
      </div>
    </div>
  );
}

export default ChatListSidebar;
