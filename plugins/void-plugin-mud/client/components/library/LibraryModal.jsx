import { X } from 'lucide-react';

// Centered overlay panel used for create/edit forms
export default function LibraryModal({ title, onClose, wide = false, children }) {
  return (
    <div className="fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto bg-[var(--color-background)]/80 p-4" role="dialog" aria-label={title}>
      <div className={`w-full ${wide ? 'max-w-5xl' : 'max-w-2xl'} rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-solid)] shadow-xl`}>
        <div className="flex items-center justify-between border-b border-[var(--color-border)] px-4 py-3">
          <h2 className="text-lg font-bold text-[var(--color-text-primary)]">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}
