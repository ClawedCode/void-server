import { Package } from 'lucide-react';
import AssetLibraryPage from '../../components/library/AssetLibraryPage';
import {
  idColumn, nameColumn, typeColumn, themeColumn, descriptionColumn,
  idField, nameField, descriptionField, themeField, listField, ROOM_ROLES_HINT, DEPTH_FIELD
} from '../../components/library/columns';

const COLUMNS = [idColumn, nameColumn, typeColumn, themeColumn, descriptionColumn];

const ITEM_TYPES = ['weapon', 'consumable', 'treasure', 'key_item', 'material', 'light_source', 'armor', 'tool'];

const fields = ({ themeIds }) => [
  idField,
  nameField,
  { key: 'type', label: 'Type', type: 'select', required: true, options: ITEM_TYPES },
  themeField(themeIds),
  descriptionField,
  { key: 'damage', label: 'Damage', type: 'text', placeholder: '1d6' },
  { key: 'effect', label: 'Effect', type: 'text', placeholder: 'heal, light' },
  { key: 'value', label: 'Value', type: 'text', placeholder: '100, 2d6' },
  listField('preferredLocations', 'Preferred locations', 'server_room, data_vault', 'Comma-separated location ids'),
  listField('preferredEncounters', 'Preferred encounters', 'kernel_panic', 'Comma-separated encounter ids that drop this item'),
  listField('preferredRoomRoles', 'Preferred room roles', 'boss, treasure', ROOM_ROLES_HINT),
  DEPTH_FIELD
];

const DEFAULTS = { id: '', name: '', type: 'weapon', theme: 'any', description: '', preferredDepth: 'any' };

export default function ItemsPage() {
  return (
    <AssetLibraryPage
      kind="items"
      title="Items"
      noun="Item"
      icon={Package}
      subtitle="Weapons, consumables, treasures and key items for dungeons"
      fields={fields}
      defaults={DEFAULTS}
      columns={COLUMNS}
    />
  );
}
