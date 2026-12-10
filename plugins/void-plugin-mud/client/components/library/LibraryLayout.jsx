import { RefreshCw } from 'lucide-react';

// Page wrapper that shows a spinner while the library loads
export default function LibraryLayout({ loading, children }) {
  if (loading) {
    return (
      <div className="flex items-center justify-center h-64" data-testid="library-loading">
        <RefreshCw className="w-6 h-6 animate-spin text-[var(--color-primary)]" />
      </div>
    );
  }
  return <div className="space-y-4" data-testid="library-page">{children}</div>;
}
