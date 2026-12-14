import { useId, useState } from 'react';
import { Save, X } from 'lucide-react';
import { Modal } from '../ui';
import { MEMORY_CATEGORIES } from './categoryColors';
import { addTag, memoryBody, memoryForm } from './memoryForm';
import MemoryLinksPanel from './MemoryLinksPanel';

const labelClass = 'block text-sm font-medium text-text-secondary mb-1';

// Tag chips with an input that adds one on Enter or the Add button
function TagInput({ id, tags, onChange }) {
  const [tagInput, setTagInput] = useState('');
  const handleAdd = () => {
    const next = addTag(tags, tagInput);
    if (next === tags) return;
    onChange(next);
    setTagInput('');
  };

  return (
    <>
      <div className="flex gap-2 mb-2">
        <input
          id={id}
          type="text"
          value={tagInput}
          onChange={e => setTagInput(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && (e.preventDefault(), handleAdd())}
          className="form-input flex-1"
          placeholder="Add tag..."
        />
        <button type="button" onClick={handleAdd} className="btn btn-secondary">
          Add
        </button>
      </div>
      <div className="flex flex-wrap gap-1">
        {tags.map(tag => (
          <span
            key={tag}
            className="text-xs px-2 py-1 rounded bg-primary/10 text-primary flex items-center gap-1"
          >
            {tag}
            <button
              type="button"
              onClick={() => onChange(tags.filter(t => t !== tag))}
              className="hover:text-error"
              aria-label={`Remove tag ${tag}`}
            >
              <X size={12} />
            </button>
          </span>
        ))}
      </div>
    </>
  );
}

// Create (memory null) or edit a memory. Mount it only while open: the form starts from the
// memory each time. onSave receives the editable fields only (content only when it is new or was
// changed); the parent closes the modal.
function MemoryEditorModal({ memory, defaultScope, onSave, onClose }) {
  const [formData, setFormData] = useState(() => memoryForm(memory, defaultScope));
  const id = useId();
  const ids = {
    content: `${id}-content`,
    context: `${id}-context`,
    category: `${id}-category`,
    stage: `${id}-stage`,
    type: `${id}-type`,
    importance: `${id}-importance`,
    scope: `${id}-scope`,
    tags: `${id}-tags`,
  };
  const set = patch => setFormData(prev => ({ ...prev, ...patch }));
  const setContent = patch =>
    setFormData(prev => ({ ...prev, content: { ...prev.content, ...patch } }));

  return (
    <Modal
      open
      onClose={onClose}
      title={memory ? 'Edit Memory' : 'New Memory'}
      size="lg"
      testId="memory-edit-modal"
      footer={
        <>
          <button onClick={onClose} className="btn btn-secondary">
            Cancel
          </button>
          <button
            onClick={() => onSave(memoryBody(formData, memory))}
            className="btn btn-primary flex items-center gap-2"
          >
            <Save size={16} />
            Save
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <label htmlFor={ids.content} className={labelClass}>
            Content
          </label>
          <textarea
            id={ids.content}
            name="content"
            data-testid="memory-content"
            value={formData.content.text}
            onChange={e => setContent({ text: e.target.value })}
            className="form-input w-full"
            rows={4}
            placeholder="Memory content..."
          />
        </div>

        <div>
          <label htmlFor={ids.context} className={labelClass}>
            Context
          </label>
          <input
            id={ids.context}
            type="text"
            value={formData.content.context}
            onChange={e => setContent({ context: e.target.value })}
            className="form-input w-full"
            placeholder="Where/when did this occur?"
          />
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor={ids.category} className={labelClass}>
              Category
            </label>
            <select
              id={ids.category}
              value={formData.category}
              onChange={e => set({ category: e.target.value })}
              className="form-input w-full"
            >
              {MEMORY_CATEGORIES.map(cat => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={ids.stage} className={labelClass}>
              Stage
            </label>
            <select
              id={ids.stage}
              value={formData.stage}
              onChange={e => set({ stage: parseInt(e.target.value) })}
              className="form-input w-full"
            >
              {[1, 2, 3, 4, 5].map(s => (
                <option key={s} value={s}>
                  Stage {s}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor={ids.type} className={labelClass}>
              Type
            </label>
            <select
              id={ids.type}
              value={formData.type}
              onChange={e => set({ type: e.target.value })}
              className="form-input w-full"
            >
              <option value="observation">Observation</option>
              <option value="interaction">Interaction</option>
              <option value="event">Event</option>
            </select>
          </div>
          <div>
            <label htmlFor={ids.importance} className={labelClass}>
              Importance: {(formData.importance * 100).toFixed(0)}%
            </label>
            <input
              id={ids.importance}
              type="range"
              min="0"
              max="1"
              step="0.1"
              value={formData.importance}
              onChange={e => set({ importance: parseFloat(e.target.value) })}
              className="w-full"
            />
          </div>
        </div>

        <div>
          <label htmlFor={ids.scope} className={labelClass}>
            Scope
          </label>
          <input
            id={ids.scope}
            value={formData.scope}
            onChange={e => set({ scope: e.target.value.trim() })}
            className="form-input w-full"
            placeholder="shared, space:<id> or person:<id>"
            data-testid="memory-scope-input"
          />
          <p className="text-xs text-text-tertiary mt-1">
            Shared memories are recalled everywhere. A space or person memory is only recalled where
            that scope is active, and is never shared with other servers.
          </p>
        </div>

        <div>
          <label htmlFor={ids.tags} className={labelClass}>
            Tags
          </label>
          <TagInput id={ids.tags} tags={formData.tags} onChange={tags => set({ tags })} />
        </div>

        {memory?.id && <MemoryLinksPanel memoryId={memory.id} />}
      </div>
    </Modal>
  );
}

export default MemoryEditorModal;
