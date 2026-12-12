// Pure helpers for the memory editor (MemoryEditorModal): the form starts from these values and
// is sent as the POST/PUT body as-is, so it holds only the editable fields (never ids, timestamps
// or embeddings from a loaded memory).
import { scopeOf } from './memoryScope.js';

const emptyContent = () => ({ text: '', context: '', impact: '', significance: 'normal' });

// The form for a new memory (memory null) in defaultScope, or for editing an existing memory
export const memoryForm = (memory, defaultScope = 'shared') =>
  memory
    ? {
        content: memory.content || emptyContent(),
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
