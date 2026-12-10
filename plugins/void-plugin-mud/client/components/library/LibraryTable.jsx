import { useState, useMemo } from 'react';
import { ChevronUp, ChevronDown } from 'lucide-react';

// Sortable table with edit and confirm-to-delete actions
export default function LibraryTable({
  data,
  columns,
  onEdit,
  onDelete,
  getItemId = item => item.id,
  rowActions,
  emptyMessage = 'Nothing found'
}) {
  const [sortKey, setSortKey] = useState(null);
  const [direction, setDirection] = useState('asc');
  const [deletingId, setDeletingId] = useState(null);

  const toggleSort = key => {
    if (sortKey === key) setDirection(direction === 'asc' ? 'desc' : 'asc');
    else {
      setSortKey(key);
      setDirection('asc');
    }
  };

  const rows = useMemo(() => {
    if (!sortKey) return data;
    const sign = direction === 'asc' ? 1 : -1;
    return [...data].sort((a, b) =>
      sign * String(a[sortKey] ?? '').localeCompare(String(b[sortKey] ?? ''), undefined, { numeric: true, sensitivity: 'base' }));
  }, [data, sortKey, direction]);

  const confirmDelete = async id => {
    await onDelete(id);
    setDeletingId(null);
  };

  return (
    <div className="card overflow-x-auto p-0">
      <table className="w-full text-sm" data-testid="library-table">
        <thead>
          <tr className="border-b border-[var(--color-border)] text-left text-[var(--color-text-secondary)]">
            {columns.map(col => (
              <th
                key={col.key}
                className={`px-3 py-2 ${col.sortable === false ? '' : 'cursor-pointer select-none'}`}
                onClick={() => col.sortable !== false && toggleSort(col.key)}
              >
                <span className="inline-flex items-center gap-1">
                  {col.header}
                  {sortKey === col.key && (direction === 'asc'
                    ? <ChevronUp className="w-3 h-3" />
                    : <ChevronDown className="w-3 h-3" />)}
                </span>
              </th>
            ))}
            <th className="px-3 py-2 text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length + 1} className="px-3 py-6 text-center text-[var(--color-text-secondary)]">
                {emptyMessage}
              </td>
            </tr>
          ) : rows.map(item => {
            const id = getItemId(item);
            return (
              <tr key={id} className="border-b border-[var(--color-border)] last:border-b-0" data-testid={`library-row-${id}`}>
                {columns.map(col => (
                  <td key={col.key} className={`px-3 py-2 ${col.className || 'text-[var(--color-text-primary)]'}`}>
                    {col.render ? col.render(item) : item[col.key]}
                  </td>
                ))}
                <td className="px-3 py-2">
                  <div className="flex justify-end gap-2">
                    {rowActions?.(item)}
                    <button type="button" onClick={() => onEdit(item)} className="btn btn-secondary text-xs px-2 py-1">
                      Edit
                    </button>
                    {deletingId === id ? (
                      <>
                        <button type="button" onClick={() => confirmDelete(id)} className="btn btn-danger text-xs px-2 py-1">
                          Confirm?
                        </button>
                        <button type="button" onClick={() => setDeletingId(null)} className="btn btn-secondary text-xs px-2 py-1">
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button type="button" onClick={() => setDeletingId(id)} className="btn btn-danger text-xs px-2 py-1">
                        Delete
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
