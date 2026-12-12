import { useId } from 'react';
import { Download, FoldVertical, Settings, Trash2 } from 'lucide-react';
import BranchIndicator from './BranchIndicator';
import ChatSpaceControl from './ChatSpaceControl';

// The template / preset / model pickers live in the page; `controls` carries their values and setters:
// { templates, providers, selectedTemplate, setSelectedTemplate, providerOverride, setProviderOverride,
//   modelTypeOverride, setModelTypeOverride }

// Title bar of the open chat: branch and space indicators, desktop pickers and the action buttons.
export function ChatHeader({
  chat,
  branches,
  activeBranchId,
  onSpaceChange,
  controls,
  showFoldSettings,
  onToggleFoldSettings,
  showSettings,
  onToggleSettings,
  onExport,
  onClear,
}) {
  return (
    <div className="p-3 border-b border-border flex items-center justify-between gap-2">
      <div className="flex items-center gap-2 min-w-0">
        <h2 className="font-medium text-text-primary truncate">{chat.title}</h2>
        <BranchIndicator branches={branches} activeBranchId={activeBranchId} chatId={chat.id} />
        <ChatSpaceControl key={chat.id} chat={chat} onChange={onSpaceChange} />
      </div>

      {/* Inline controls - visible on desktop */}
      <div className="hidden md:flex items-center gap-2 flex-shrink-0">
        <select
          value={controls.selectedTemplate}
          onChange={e => controls.setSelectedTemplate(e.target.value)}
          className="form-input text-xs py-1 px-2 bg-background border-border min-w-0"
          title="Template"
        >
          {controls.templates.map(t => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <select
          value={controls.providerOverride}
          onChange={e => controls.setProviderOverride(e.target.value)}
          className="form-input text-xs py-1 px-2 bg-background border-border min-w-0"
          title="Preset"
        >
          <option value="">Use chat assignment</option>
          {controls.providers.map(p => (
            <option key={p.key} value={p.key}>
              {p.name}
            </option>
          ))}
        </select>
        <select
          value={controls.modelTypeOverride}
          onChange={e => controls.setModelTypeOverride(e.target.value)}
          className="form-input text-xs py-1 px-2 bg-background border-border min-w-0"
          title="Model"
        >
          <option value="light">Light (fast)</option>
          <option value="medium">Medium (balanced)</option>
          <option value="deep">Deep (powerful)</option>
        </select>
      </div>

      <div className="flex items-center gap-1 flex-shrink-0">
        <button
          onClick={onToggleFoldSettings}
          className={`p-2 rounded hover:bg-border/50 ${
            showFoldSettings ? 'text-primary' : 'text-text-secondary'
          }`}
          title="Long chat summaries"
          data-testid="chat-fold-settings-button"
        >
          <FoldVertical size={18} />
        </button>
        {/* Settings button - only on mobile */}
        <button
          onClick={onToggleSettings}
          className={`md:hidden p-2 rounded hover:bg-border/50 ${
            showSettings ? 'text-primary' : 'text-text-secondary'
          }`}
        >
          <Settings size={18} />
        </button>
        <button
          onClick={onExport}
          className="p-2 rounded hover:bg-border/50 text-text-secondary"
          title="Export"
        >
          <Download size={18} />
        </button>
        <button
          onClick={onClear}
          className="p-2 rounded hover:bg-border/50 text-text-secondary"
          title="Clear messages"
        >
          <Trash2 size={18} />
        </button>
      </div>
    </div>
  );
}

// The same pickers as the header, stacked with labels for small screens.
export function ChatSettingsPanel({ controls }) {
  const id = useId();

  return (
    <div className="md:hidden p-3 border-b border-border bg-background/50">
      <div className="flex flex-wrap gap-4">
        <div>
          <label htmlFor={`${id}-template`} className="block text-xs text-text-secondary mb-1">
            Template
          </label>
          <select
            id={`${id}-template`}
            value={controls.selectedTemplate}
            onChange={e => controls.setSelectedTemplate(e.target.value)}
            className="form-input text-sm"
          >
            {controls.templates.map(t => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-preset`} className="block text-xs text-text-secondary mb-1">
            Preset
          </label>
          <select
            id={`${id}-preset`}
            value={controls.providerOverride}
            onChange={e => controls.setProviderOverride(e.target.value)}
            className="form-input text-sm"
          >
            <option value="">Use chat assignment</option>
            {controls.providers.map(p => (
              <option key={p.key} value={p.key}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-model`} className="block text-xs text-text-secondary mb-1">
            Model
          </label>
          <select
            id={`${id}-model`}
            value={controls.modelTypeOverride}
            onChange={e => controls.setModelTypeOverride(e.target.value)}
            className="form-input text-sm"
          >
            <option value="light">Light (fast)</option>
            <option value="medium">Medium (balanced)</option>
            <option value="deep">Deep (powerful)</option>
          </select>
        </div>
      </div>
    </div>
  );
}
