import { Mail } from 'lucide-react';
import AssetLibraryPage from '../../components/library/AssetLibraryPage';
import { idColumn, themeColumn } from '../../components/library/columns';

const COLUMNS = [
  { ...idColumn, className: 'font-mono text-[var(--color-text-secondary)] max-w-[10rem] truncate' },
  { header: 'Text', key: 'text', className: 'max-w-md truncate text-[var(--color-text-primary)]' },
  themeColumn,
  { header: 'Used', key: 'timesUsed', className: 'text-[var(--color-text-secondary)]' }
];

const fields = ({ themeIds }) => [
  { key: 'id', label: 'ID', type: 'text', lockOnEdit: true, placeholder: 'Leave blank to generate' },
  { key: 'theme', label: 'Theme', type: 'select', options: themeIds.length ? themeIds : ['glitch'] },
  { key: 'text', label: 'Invitation text', type: 'textarea', rows: 6, required: true, wide: true }
];

const DEFAULTS = { id: '', text: '', theme: 'glitch' };

export default function InvitationsPage() {
  return (
    <AssetLibraryPage
      kind="invitations"
      title="Invitations"
      noun="Invitation"
      icon={Mail}
      subtitle="Posts that invite players into a game"
      fields={fields}
      defaults={DEFAULTS}
      columns={COLUMNS}
      searchKeys={['id', 'text']}
      generateDefaultTheme="glitch"
    />
  );
}
