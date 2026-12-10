import { useState } from 'react';
import LibraryModal from './library/LibraryModal';

/**
 * Text editor for the prelude messages: the invitation, the invitation response and the
 * opening narration. onSave(text) resolves truthy once stored; the modal then closes.
 */
export default function InvitationEditor({ title, label, text, maxLength, onSave, onClose }) {
  const [draft, setDraft] = useState(text || '');
  const [saving, setSaving] = useState(false);
  const tooLong = maxLength && draft.length > maxLength;

  const save = async () => {
    setSaving(true);
    const saved = await onSave(draft);
    setSaving(false);
    if (saved) onClose();
  };

  return (
    <LibraryModal title={title} onClose={onClose}>
      <div className="space-y-3" data-testid="mud-text-editor">
        <label htmlFor="mud-text-editor-input" className="form-label">{label}</label>
        <textarea id="mud-text-editor-input" rows={8} value={draft} onChange={e => setDraft(e.target.value)} className="form-input font-mono" />
        <div className={`text-xs ${tooLong ? 'text-[var(--color-error)]' : 'text-[var(--color-text-secondary)]'}`}>
          {draft.length}{maxLength ? ` / ${maxLength}` : ''} characters
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn btn-secondary">Cancel</button>
          <button type="button" onClick={save} disabled={saving || !draft.trim()} className="btn btn-primary">
            {saving ? 'Saving...' : 'Save'}
          </button>
        </div>
      </div>
    </LibraryModal>
  );
}
