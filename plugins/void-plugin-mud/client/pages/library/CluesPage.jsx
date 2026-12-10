import { Search } from 'lucide-react';
import AssetLibraryPage from '../../components/library/AssetLibraryPage';
import {
  idColumn, nameColumn, typeColumn, themeColumn, descriptionColumn,
  idField, nameField, descriptionField, themeField, listField
} from '../../components/library/columns';

const COLUMNS = [idColumn, nameColumn, typeColumn, themeColumn, descriptionColumn];

const CLUE_TYPES = ['object', 'marking', 'writing', 'sound', 'smell', 'environmental'];

const fields = ({ themeIds }) => [
  idField,
  nameField,
  { key: 'type', label: 'Type', type: 'select', required: true, options: CLUE_TYPES },
  themeField(themeIds),
  { ...descriptionField, hint: 'What players see before inspecting' },
  { key: 'reveal_condition', label: 'Reveal condition', type: 'text', placeholder: 'inspect, search' },
  { key: 'reveal_text', label: 'Reveal text', type: 'textarea', wide: true, hint: 'Extra detail shown on inspection' },
  listField('preferredLocations', 'Preferred locations', 'server_room', 'Comma-separated location ids'),
  listField('avoidLocations', 'Avoid locations', 'boss_chamber', 'Comma-separated location ids')
];

const DEFAULTS = { id: '', name: '', type: 'object', theme: 'any', description: '' };

export default function CluesPage() {
  return (
    <AssetLibraryPage
      kind="clues"
      title="Clues"
      noun="Clue"
      icon={Search}
      subtitle="Environmental hints that foreshadow lore, dangers and secrets"
      fields={fields}
      defaults={DEFAULTS}
      columns={COLUMNS}
    />
  );
}
