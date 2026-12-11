import React from 'react';
import { Loader2 } from 'lucide-react';

const SIZES = { sm: 'w-4 h-4', md: 'w-6 h-6', lg: 'w-10 h-10' };

// Loading indicator with an accessible label. `center` fills a block and centres it (page loads).
function Spinner({
  size = 'md',
  label = 'Loading',
  showLabel = false,
  center = false,
  className = '',
}) {
  const spinner = (
    <span
      role="status"
      className={`inline-flex items-center gap-2 text-text-secondary ${className}`}
    >
      <Loader2
        className={`${SIZES[size] || SIZES.md} animate-spin text-primary`}
        aria-hidden="true"
      />
      <span className={showLabel ? 'text-sm' : 'sr-only'}>{label}</span>
    </span>
  );
  if (!center) return spinner;
  return (
    <div className="flex items-center justify-center h-64" data-testid="spinner">
      {spinner}
    </div>
  );
}

export default Spinner;
