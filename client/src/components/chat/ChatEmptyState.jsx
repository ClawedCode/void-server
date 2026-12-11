import { MessageSquare, Plus } from 'lucide-react';

// Shown in the chat area when no chat is open: setup hint, or a template picker and New Chat.
function ChatEmptyState({
  hasProviders,
  templates,
  selectedTemplate,
  onTemplateChange,
  onNewChat,
}) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center text-text-tertiary">
      <MessageSquare size={48} className="mb-4 opacity-50" />
      {!hasProviders ? (
        <>
          <h3 className="text-lg font-medium text-text-secondary mb-2">Setup Required</h3>
          <p className="text-sm mb-4 text-center max-w-md">
            Set up an AI preset in Settings to start chatting.
            <br />
            <span className="text-text-tertiary">
              The recommended local setup keeps conversations private.
            </span>
          </p>
        </>
      ) : (
        <>
          <h3 className="text-lg font-medium text-text-secondary mb-2">No chat selected</h3>
          <p className="text-sm mb-4">Select a chat from the sidebar or create a new one</p>
          <div className="flex flex-col gap-2 items-center">
            <select
              aria-label="Template"
              value={selectedTemplate}
              onChange={e => onTemplateChange(e.target.value)}
              className="form-input text-sm"
            >
              {templates.map(t => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <button onClick={onNewChat} className="btn btn-primary flex items-center gap-2">
              <Plus size={18} />
              New Chat
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export default ChatEmptyState;
