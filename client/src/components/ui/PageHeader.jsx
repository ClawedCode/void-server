import React from 'react';

// Page title block: icon, title, description, and actions aligned to the right (wrapping below on
// small screens).
function PageHeader({
  icon: Icon,
  title,
  description,
  actions,
  className = '',
  testId = 'page-header',
}) {
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-3 mb-6 ${className}`}
      data-testid={testId}
    >
      <div className="flex items-center gap-3 min-w-0">
        {Icon && <Icon className="w-8 h-8 text-primary flex-shrink-0" aria-hidden="true" />}
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-text-primary">{title}</h1>
          {description && <p className="text-sm text-text-secondary">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export default PageHeader;
