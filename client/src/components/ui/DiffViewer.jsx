import React from 'react';

// Renders a line diff in the shape server/lib/line-diff.js returns: [{ type: 'add'|'del'|'same', text }].
const STYLES = {
  add: 'bg-success/10 text-success',
  del: 'bg-error/10 text-error',
  same: 'text-text-secondary',
};
const MARKS = { add: '+', del: '-', same: ' ' };
const SPOKEN = { add: 'added: ', del: 'removed: ', same: '' };

function DiffViewer({
  lines = [],
  label = 'Line diff',
  emptyLabel = 'No differences.',
  className = '',
  testId = 'diff-viewer',
}) {
  if (!lines.length) {
    return (
      <p className="text-sm text-text-tertiary" data-testid={testId}>
        {emptyLabel}
      </p>
    );
  }
  return (
    <pre
      role="group"
      aria-label={label}
      className={`text-xs font-mono whitespace-pre-wrap break-words ${className}`}
      data-testid={testId}
    >
      {lines.map((line, i) => {
        const type = STYLES[line.type] ? line.type : 'same';
        return (
          <div key={i} className={`px-2 ${STYLES[type]}`} data-diff={type}>
            <span aria-hidden="true" className="select-none">
              {MARKS[type]}{' '}
            </span>
            {SPOKEN[type] && <span className="sr-only">{SPOKEN[type]}</span>}
            {line.text}
          </div>
        );
      })}
    </pre>
  );
}

export default DiffViewer;
