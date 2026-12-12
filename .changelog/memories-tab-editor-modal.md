---
section: Changed
---
- **Memories editor split out** - The Memories tab's create/edit form is now its own `MemoryEditorModal`, with each label tied to its input, and deleting a memory asks through the shared confirm dialog (still showing the memory being deleted). Saving still sends only the editable fields; paging, scroll position and toasts are unchanged.
