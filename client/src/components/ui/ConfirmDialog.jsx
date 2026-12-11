import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import Modal from './Modal';
import { canConfirm, confirmStore } from './confirmStore';

// Renders whatever confirm() asked for. Mounted once at the app root (main.jsx); call
//   const ok = await confirm({ title, body, confirmLabel, danger, requireText })
// from anywhere instead of window.confirm.
function ConfirmDialog() {
  const [item, setItem] = useState(() => confirmStore.current());
  useEffect(() => {
    setItem(confirmStore.current());
    const unsubscribe = confirmStore.subscribe(setItem);
    return () => {
      unsubscribe();
    };
  }, []);
  if (!item) return null;
  return <ConfirmPrompt key={item.id} options={item.options} />;
}

function ConfirmPrompt({ options }) {
  const { title, body, confirmLabel, cancelLabel, danger, requireText } = options;
  const [typed, setTyped] = useState('');
  const inputRef = useRef(null);
  const cancelRef = useRef(null);
  const confirmRef = useRef(null);
  const inputId = useId();
  const needsText = requireText !== null && requireText !== undefined;
  const ok = canConfirm(options, typed);
  const settle = value => confirmStore.settle(value);
  const initialFocusRef = needsText ? inputRef : danger ? cancelRef : confirmRef;

  return (
    <Modal
      open
      onClose={() => settle(false)}
      title={title}
      size="sm"
      initialFocusRef={initialFocusRef}
      testId="confirm-dialog"
      footer={
        <>
          <button
            ref={cancelRef}
            type="button"
            className="btn btn-secondary"
            onClick={() => settle(false)}
            data-testid="confirm-dialog-cancel"
          >
            {cancelLabel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
            disabled={!ok}
            onClick={() => settle(true)}
            data-testid="confirm-dialog-confirm"
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {(body || danger) && (
          <div className="flex items-start gap-3">
            {danger && (
              <AlertTriangle className="w-5 h-5 text-error flex-shrink-0" aria-hidden="true" />
            )}
            {body && <div className="text-sm text-text-secondary">{body}</div>}
          </div>
        )}
        {needsText && (
          <form
            onSubmit={event => {
              event.preventDefault();
              if (ok) settle(true);
            }}
          >
            <label htmlFor={inputId} className="form-label">
              Type <code className="text-text-primary">{String(requireText)}</code> to confirm
            </label>
            <input
              ref={inputRef}
              id={inputId}
              className="form-input font-mono"
              value={typed}
              onChange={event => setTyped(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              data-testid="confirm-dialog-input"
            />
          </form>
        )}
      </div>
    </Modal>
  );
}

export default ConfirmDialog;
