import { Skull } from 'lucide-react';
import AssetLibraryPage from '../../components/library/AssetLibraryPage';
import {
  idColumn, nameColumn, typeColumn, themeColumn, descriptionColumn,
  idField, nameField, descriptionField, themeField, listField, ROOM_ROLES_HINT, DEPTH_FIELD
} from '../../components/library/columns';

const COLUMNS = [
  idColumn,
  nameColumn,
  typeColumn,
  { header: 'HP', key: 'hp', className: 'text-[var(--color-text-secondary)]' },
  { header: 'AC', key: 'ac', className: 'text-[var(--color-text-secondary)]' },
  themeColumn,
  descriptionColumn
];

const ENCOUNTER_TYPES = ['monster', 'boss', 'environmental'];

const fields = ({ themeIds }) => [
  idField,
  nameField,
  { key: 'type', label: 'Type', type: 'select', required: true, options: ENCOUNTER_TYPES },
  themeField(themeIds),
  descriptionField,
  { key: 'hp', label: 'HP', type: 'number', required: true },
  { key: 'ac', label: 'AC', type: 'number', required: true },
  { key: 'damage', label: 'Damage', type: 'text', required: true, placeholder: '1d6 or 2d8+2' },
  listField('attacks', 'Attacks', 'bite, claw, screech', 'Comma-separated attack names'),
  listField('loot', 'Loot', 'rusty_key', 'Comma-separated item ids'),
  listField('preferredLocations', 'Preferred locations', 'server_room', 'Comma-separated location ids'),
  listField('avoidLocations', 'Avoid locations', 'entrance', 'Comma-separated location ids'),
  listField('preferredRoomRoles', 'Preferred room roles', 'boss', ROOM_ROLES_HINT),
  DEPTH_FIELD
];

const DEFAULTS = { id: '', name: '', type: 'monster', theme: 'any', description: '', hp: 10, ac: 12, damage: '1d6', attacks: [], preferredDepth: 'any' };

export default function EncountersPage() {
  return (
    <AssetLibraryPage
      kind="encounters"
      title="Encounters"
      noun="Encounter"
      icon={Skull}
      subtitle="Monsters, bosses and hazards with stats and spawn preferences"
      fields={fields}
      defaults={DEFAULTS}
      columns={COLUMNS}
    />
  );
}
