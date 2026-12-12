import React from 'react';
import { Loader2 } from 'lucide-react';

const SIZES = { sm: 'w-4 h-4', md: 'w-6 h-6', lg: 'w-10 h-10' };

// Loading indicator with an accessible label. `center` fills a block and centres it (page loads);
// `inline` takes the surrounding text colour (inside buttons and badges). `size` is a preset name
// or a pixel size.
function Spinner({
  size = 'md',
  label = 'Loading',
  showLabel = false,
  center = false,
  inline = false,
  className = '',
}) {
  const numeric = typeof size === 'number';
  const spinner = (
    <span
      role="status"
      className={`inline-flex items-center gap-2 ${inline ? '' : 'text-text-secondary'} ${className}`}
    >
      <Loader2
        size={numeric ? size : undefined}
        className={`${numeric ? '' : SIZES[size] || SIZES.md} animate-spin ${inline ? '' : 'text-primary'}`}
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
