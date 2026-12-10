import ThemeBadge from './ThemeBadge';

// Column and field building blocks shared by the library pages
export const idColumn = { header: 'ID', key: 'id', className: 'font-mono text-[var(--color-text-secondary)]' };
export const nameColumn = { header: 'Name', key: 'name' };
export const typeColumn = { header: 'Type', key: 'type', className: 'text-[var(--color-text-secondary)]' };
export const themeColumn = { header: 'Theme', key: 'theme', render: entry => <ThemeBadge theme={entry.theme} /> };
export const descriptionColumn = {
  header: 'Description',
  key: 'description',
  className: 'max-w-xs truncate text-[var(--color-text-secondary)]'
};

export const idField = { key: 'id', label: 'ID', type: 'text', required: true, lockOnEdit: true, placeholder: 'lowercase_with_underscores' };
export const nameField = { key: 'name', label: 'Name', type: 'text', required: true };
export const descriptionField = { key: 'description', label: 'Description', type: 'textarea', required: true, wide: true };

export const themeField = themeIds => ({
  key: 'theme',
  label: 'Theme',
  type: 'select',
  options: ['any', ...themeIds]
});

export const listField = (key, label, placeholder, hint) => ({ key, label, type: 'list', placeholder, hint, wide: true });

export const ROOM_ROLES_HINT = 'boss, treasure, normal, start, exit';
export const DEPTH_FIELD = {
  key: 'preferredDepth',
  label: 'Preferred depth',
  type: 'select',
  options: [['any', 'Any'], ['early', 'Early'], ['mid', 'Mid'], ['late', 'Late']]
};
