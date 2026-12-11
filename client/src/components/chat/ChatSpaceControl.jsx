import { useState } from 'react';
import { Layers } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiJson } from '../../utils/api';
import { isSpaceId } from '../memories/memoryScope';

// The chat's memory space: this chat recalls shared memories plus memories in its space, and memories
// written in it default to that space. Empty means no space (shared memories only).
export default function ChatSpaceControl({ chat, onChange }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(chat.space || '');
  const [saving, setSaving] = useState(false);

  const trimmed = value.trim();
  const valid = trimmed === '' || isSpaceId(trimmed);

  const save = async () => {
    setSaving(true);
    const data = await apiJson(`/api/chat/${chat.id}`, {
      method: 'PUT',
      body: { space: trimmed || null },
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setSaving(false);
    if (!data) return;
    onChange(data.chat);
    setEditing(false);
    toast.success(trimmed ? `Memory space: ${trimmed}` : 'No memory space: shared memories only');
  };

  if (!editing) {
    return (
      <button
        onClick={() => {
          setValue(chat.space || '');
          setEditing(true);
        }}
        className="flex items-center gap-1 text-xs px-2 py-0.5 rounded border border-border text-text-secondary hover:text-text-primary"
        title="Memory space: which scoped memories this chat recalls and writes"
        data-testid="chat-space-button"
      >
        <Layers size={12} />
        {chat.space ? `space:${chat.space}` : 'shared'}
      </button>
    );
  }

  return (
    <div className="flex items-center gap-1" data-testid="chat-space-editor">
      <input
        value={value}
        onChange={e => setValue(e.target.value)}
        onKeyDown={e => e.key === 'Enter' && valid && save()}
        placeholder="space id (empty: none)"
        className={`form-input text-xs py-0.5 px-2 w-36 ${valid ? '' : 'border-error'}`}
        data-testid="chat-space-input"
        autoFocus
      />
      <button
        onClick={save}
        disabled={!valid || saving}
        className="btn btn-primary btn-sm"
        data-testid="chat-space-save"
      >
        Save
      </button>
      <button
        onClick={() => setEditing(false)}
        className="btn btn-secondary btn-sm"
        data-testid="chat-space-cancel"
      >
        Cancel
      </button>
    </div>
  );
}
