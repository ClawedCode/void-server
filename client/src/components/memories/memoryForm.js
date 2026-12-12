// Pure helpers for the memory editor (MemoryEditorModal): the form starts from these values and
// is sent as the POST/PUT body (through memoryBody), so it holds only the editable fields (never ids,
// timestamps or embeddings from a loaded memory).
import { scopeOf } from './memoryScope.js';

const emptyContent = () => ({ text: '', context: '', impact: '', significance: 'normal' });

// A memory's content as the form edits it. The API serves { text, context, impact, significance }, but a
// memory can also carry its content as a plain string (older and imported memories): that string is the text.
export const formContent = content =>
  typeof content === 'string'
    ? { ...emptyContent(), text: content }
    : { ...emptyContent(), ...(content || {}) };

const sameContent = (a, b) => Object.keys({ ...a, ...b }).every(key => a[key] === b[key]);

// The POST/PUT body for the form. An edit leaves content out when the user did not change it, so saving
// other fields never rewrites a memory's content (its shape or its embedding); a new memory sends it all.
export const memoryBody = (form, memory) => {
  if (!memory || !sameContent(form.content, formContent(memory.content))) return form;
  const { content: _unchanged, ...rest } = form;
  return rest;
};

// The form for a new memory (memory null) in defaultScope, or for editing an existing memory
export const memoryForm = (memory, defaultScope = 'shared') =>
  memory
    ? {
        content: formContent(memory.content),
        category: memory.category || 'emergence',
        stage: memory.stage || 1,
        importance: memory.importance || 0.5,
        tags: memory.tags || [],
        type: memory.type || 'observation',
        scope: scopeOf(memory),
      }
    : {
        content: emptyContent(),
        category: 'emergence',
        stage: 1,
        importance: 0.5,
        tags: [],
        type: 'observation',
        scope: defaultScope || 'shared',
      };

// tags with tag appended, unless it is empty or already there (then tags itself)
export const addTag = (tags, tag) => (tag && !tags.includes(tag) ? [...tags, tag] : tags);
