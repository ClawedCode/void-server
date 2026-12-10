import { useState, useMemo } from 'react';
import useMudLibrary from '../../hooks/useMudLibrary';
import useLibraryRoute from '../../hooks/useLibraryRoute';
import LibraryLayout from './LibraryLayout';
import LibraryHeader from './LibraryHeader';
import LibraryFilters from './LibraryFilters';
import LibraryTable from './LibraryTable';
import LibraryStats from './LibraryStats';
import EntryForm from './EntryForm';

const unique = values => [...new Set(values.filter(Boolean))].sort();

const matchesSearch = (entry, term, keys) => {
  const needle = term.trim().toLowerCase();
  return !needle || keys.some(key => String(entry[key] ?? '').toLowerCase().includes(needle));
};

/**
 * Shared list + create/edit page for one library kind.
 * `fields` is an array (or a function of { themeIds }) of EntryForm field specs.
 * The `:id` route param opens the edit panel for that entry.
 */
export default function AssetLibraryPage({
  kind,
  title,
  noun,
  icon,
  subtitle,
  fields,
  defaults,
  columns,
  searchKeys = ['id', 'name', 'description'],
  hasThemeFilter = true,
  canGenerate = true,
  generateDefaultTheme = 'any',
  rowActions
}) {
  const library = useMudLibrary(kind);
  const themeLibrary = useMudLibrary('themes');
  const { selectedId, open, close } = useLibraryRoute(kind);

  const [searchTerm, setSearchTerm] = useState('');
  const [themeFilter, setThemeFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [creating, setCreating] = useState(false);
  const [generating, setGenerating] = useState(false);

  const themeIds = useMemo(() => themeLibrary.items.map(theme => theme.id), [themeLibrary.items]);
  const types = useMemo(() => unique(library.items.map(entry => entry.type)), [library.items]);
  const showTypes = types.length > 0 && columns.some(col => col.key === 'type');
  const formFields = typeof fields === 'function' ? fields({ themeIds }) : fields;

  const visible = library.items.filter(entry =>
    matchesSearch(entry, searchTerm, searchKeys) &&
    (themeFilter === 'all' || (entry.theme || 'any') === themeFilter) &&
    (typeFilter === 'all' || entry.type === typeFilter));

  const editing = selectedId ? library.items.find(entry => entry.id === selectedId) : null;

  const closeForm = () => {
    setCreating(false);
    if (selectedId) close();
  };

  const save = async data => {
    const saved = editing ? await library.update(editing.id, data) : await library.create(data);
    if (saved) closeForm();
  };

  const generate = async ({ count, themeId }) => {
    setGenerating(true);
    await library.generate({ count, themeId });
    setGenerating(false);
  };

  return (
    <LibraryLayout loading={library.loading}>
      <LibraryHeader
        icon={icon}
        title={title}
        subtitle={subtitle}
        createLabel={`New ${noun}`}
        onCreate={() => setCreating(true)}
        onGenerate={canGenerate ? generate : undefined}
        generating={generating}
        themes={themeIds}
        defaultTheme={generateDefaultTheme}
      />
      <LibraryFilters
        searchTerm={searchTerm}
        setSearchTerm={setSearchTerm}
        searchPlaceholder={`Search ${kind}...`}
        themeFilter={themeFilter}
        setThemeFilter={setThemeFilter}
        themes={hasThemeFilter ? unique(['any', ...library.items.map(entry => entry.theme || 'any')]) : undefined}
        typeFilter={typeFilter}
        setTypeFilter={setTypeFilter}
        types={showTypes ? types : undefined}
      />
      <LibraryTable
        data={visible}
        columns={columns}
        onEdit={entry => open(entry.id)}
        onDelete={library.remove}
        emptyMessage={`No ${kind} found`}
        rowActions={rowActions}
      />
      <LibraryStats data={library.items} label={title} />
      {(creating || editing) && (
        <EntryForm
          key={editing?.id || 'new'}
          title={editing ? `Edit ${noun}` : `New ${noun}`}
          fields={formFields}
          defaults={defaults}
          entry={editing}
          onSave={save}
          onCancel={closeForm}
        />
      )}
    </LibraryLayout>
  );
}
