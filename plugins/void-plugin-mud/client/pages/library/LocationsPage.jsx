import { MapPin } from 'lucide-react';
import AssetLibraryPage from '../../components/library/AssetLibraryPage';
import {
  idColumn, nameColumn, typeColumn, themeColumn, descriptionColumn,
  idField, nameField, descriptionField, themeField, listField, ROOM_ROLES_HINT
} from '../../components/library/columns';

const COLUMNS = [
  idColumn,
  nameColumn,
  typeColumn,
  { header: 'Dark', key: 'isDark', render: entry => (entry.isDark ? 'yes' : 'no'), className: 'text-[var(--color-text-secondary)]' },
  themeColumn,
  descriptionColumn
];

const fields = ({ themeIds }) => [
  idField,
  nameField,
  { key: 'type', label: 'Type', type: 'text', required: true, placeholder: 'chamber, corridor, vault' },
  themeField(themeIds),
  { ...descriptionField, hint: 'What is in the room (sight, sound, smell); not its encounters or loot' },
  { key: 'isDark', label: 'Dark room', type: 'boolean' },
  { key: 'size', label: 'Size', type: 'select', options: [['', 'Any'], 'small', 'medium', 'large', 'xl'] },
  listField('atmosphericTags', 'Atmospheric tags', 'cold, humming', 'Comma-separated tags'),
  listField('adjacencyHints.visual', 'Visual hints', 'glowing cables', 'What neighbouring rooms show'),
  listField('adjacencyHints.auditory', 'Auditory hints', 'distant hum'),
  listField('adjacencyHints.olfactory', 'Olfactory hints', 'ozone'),
  listField('preferredEncounters', 'Preferred encounters', 'kernel_panic', 'Comma-separated encounter ids'),
  listField('preferredClues', 'Preferred clues', 'scratched_wall', 'Comma-separated clue ids'),
  listField('preferredRoomRoles', 'Preferred room roles', 'treasure', ROOM_ROLES_HINT)
];

const DEFAULTS = { id: '', name: '', type: 'chamber', theme: 'any', description: '', isDark: false };

export default function LocationsPage() {
  return (
    <AssetLibraryPage
      kind="locations"
      title="Locations"
      noun="Location"
      icon={MapPin}
      subtitle="Aesthetic room templates used when building dungeon maps"
      fields={fields}
      defaults={DEFAULTS}
      columns={COLUMNS}
    />
  );
}
