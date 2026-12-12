import { useState } from 'react';
import { Palette, Wand2 } from 'lucide-react';
import toast from 'react-hot-toast';
import AssetLibraryPage from '../../components/library/AssetLibraryPage';
import { enrichThemeAffinity } from '../../hooks/useMudLibrary';
import { usePluginApi } from '@void/contexts/PluginContext';
import { idColumn, nameColumn, descriptionColumn, idField, nameField, descriptionField } from '../../components/library/columns';

const COLUMNS = [
  idColumn,
  nameColumn,
  { header: 'Icon', key: 'encounterIcon', sortable: false },
  descriptionColumn
];

const FIELDS = [
  idField,
  nameField,
  descriptionField,
  { key: 'atmospherePrompt', label: 'Atmosphere prompt', type: 'textarea', rows: 4, required: true, wide: true, hint: 'Style and mood fragment given to the narrator' },
  { key: 'encounterIcon', label: 'Encounter icon', type: 'text' },
  { key: 'fieldNoteTemplate', label: 'Field note template', type: 'text' },
  { key: 'narrationStyle.tone', label: 'Tone', type: 'text', placeholder: 'surreal' },
  { key: 'narrationStyle.vocabulary', label: 'Vocabulary', type: 'list', placeholder: 'fragment, render', wide: true },
  { key: 'narrationStyle.prohibitedWords', label: 'Prohibited words', type: 'list', placeholder: 'natural, organic', wide: true },
  { key: 'currency.id', label: 'Currency id', type: 'text' },
  { key: 'currency.name', label: 'Currency name', type: 'text' },
  { key: 'currency.pluralName', label: 'Currency plural', type: 'text' },
  { key: 'currency.description', label: 'Currency description', type: 'text' }
];

const DEFAULTS = { id: '', name: '', description: '', atmospherePrompt: '', narrationStyle: { tone: '', vocabulary: [], prohibitedWords: [] } };

// Enrich runs an LLM over all content kinds, so it asks for confirmation first
const EnrichButton = ({ theme }) => {
  const api = usePluginApi();
  const [state, setState] = useState('idle');

  const run = async () => {
    setState('running');
    const result = await enrichThemeAffinity(api, theme.id);
    if (result) toast.success(`Enriched ${result.total ?? 0} entries for ${theme.name}`);
    setState('idle');
  };

  if (state === 'idle') {
    return (
      <button type="button" onClick={() => setState('confirm')} className="btn btn-secondary text-xs px-2 py-1 flex items-center gap-1" title="Use AI to improve affinity fields across all content">
        <Wand2 className="w-3 h-3" /> Enrich
      </button>
    );
  }
  if (state === 'running') {
    return <button type="button" disabled className="btn btn-secondary text-xs px-2 py-1">Enriching...</button>;
  }
  return (
    <>
      <button type="button" onClick={run} className="btn btn-warning text-xs px-2 py-1">Run AI?</button>
      <button type="button" onClick={() => setState('idle')} className="btn btn-secondary text-xs px-2 py-1">Cancel</button>
    </>
  );
};

export default function ThemesPage() {
  return (
    <AssetLibraryPage
      kind="themes"
      title="Themes"
      noun="Theme"
      icon={Palette}
      subtitle="Atmosphere and narration style applied to games and generated content"
      fields={FIELDS}
      defaults={DEFAULTS}
      columns={COLUMNS}
      hasThemeFilter={false}
      canGenerate={false}
      rowActions={theme => <EnrichButton theme={theme} />}
    />
  );
}
