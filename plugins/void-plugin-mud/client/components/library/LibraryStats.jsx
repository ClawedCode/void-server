export default function LibraryStats({ data, label }) {
  return (
    <div className="card inline-block px-4" data-testid="library-stats">
      <div className="text-2xl font-bold text-[var(--color-primary)]">{data.length}</div>
      <div className="text-xs text-[var(--color-text-secondary)]">Total {label}</div>
    </div>
  );
}
