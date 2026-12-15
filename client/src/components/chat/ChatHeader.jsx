import { useId } from 'react';
import { Link } from 'react-router-dom';
import {
  AudioLines,
  Columns2,
  Download,
  FoldVertical,
  Lightbulb,
  Settings,
  Trash2,
} from 'lucide-react';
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
  showVoiceSettings,
  onToggleVoiceSettings,
  hasThinking,
  expandThinking,
  onToggleThinking,
  onExport,
  onClear,
}) {
  const headerButton = on =>
    `touch-target p-2 rounded hover:bg-border/50 ${on ? 'text-primary' : 'text-text-secondary'}`;

  return (
    <div className="p-3 border-b border-border flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2 min-w-0 flex-1 basis-40">
        <h2 className="font-medium text-text-primary truncate min-w-0" title={chat.title}>
          {chat.title}
        </h2>
        <BranchIndicator branches={branches} activeBranchId={activeBranchId} chatId={chat.id} />
        <ChatSpaceControl key={chat.id} chat={chat} onChange={onSpaceChange} />
      </div>

      <div className="flex flex-wrap items-center gap-1">
        {branches?.length > 1 && (
          <Link
            to={`/chat/${chat.id}/compare`}
            className={headerButton(false)}
            title="Compare branches side by side"
            aria-label="Compare branches"
            data-testid="chat-compare-button"
          >
            <Columns2 size={18} />
          </Link>
        )}
        {hasThinking && (
          <button
            type="button"
            onClick={onToggleThinking}
            className={headerButton(expandThinking)}
            aria-pressed={expandThinking}
            title={expandThinking ? 'Fold all reasoning' : 'Show all reasoning'}
            aria-label={expandThinking ? 'Fold all reasoning' : 'Show all reasoning'}
            data-testid="chat-thinking-all"
          >
            <Lightbulb size={18} />
          </button>
        )}
        <button
          type="button"
          onClick={onToggleVoiceSettings}
          className={headerButton(showVoiceSettings)}
          title="Voice: read aloud and dictation"
          aria-label="Voice settings"
          aria-expanded={showVoiceSettings}
          data-testid="chat-voice-settings-button"
        >
          <AudioLines size={18} />
        </button>
        <button
          onClick={onToggleFoldSettings}
          className={headerButton(showFoldSettings)}
          title="Long chat summaries"
          aria-label="Long chat summaries"
          data-testid="chat-fold-settings-button"
        >
          <FoldVertical size={18} />
        </button>
        {/* Settings button - only on mobile */}
        <button
          onClick={onToggleSettings}
          className={`md:hidden ${headerButton(showSettings)}`}
          aria-label="Chat settings"
        >
          <Settings size={18} />
        </button>
        <button
          onClick={onExport}
          className={headerButton(false)}
          title="Export"
          aria-label="Export"
        >
          <Download size={18} />
        </button>
        <button
          onClick={onClear}
          className={headerButton(false)}
          title="Clear messages"
          aria-label="Clear messages"
        >
          <Trash2 size={18} />
        </button>
      </div>
      {/* Inline controls - visible on desktop, on their own row */}
      <div className="hidden md:flex basis-full flex-wrap items-center gap-2">
        <select
          value={controls.selectedTemplate}
          onChange={e => controls.setSelectedTemplate(e.target.value)}
          className="form-input text-xs py-1 px-2 bg-background border-border min-w-0 w-auto max-w-[11rem]"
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
          className="form-input text-xs py-1 px-2 bg-background border-border min-w-0 w-auto max-w-[11rem]"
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
          className="form-input text-xs py-1 px-2 bg-background border-border min-w-0 w-auto max-w-[11rem]"
          title="Model"
        >
          <option value="light">Light (fast)</option>
          <option value="medium">Medium (balanced)</option>
          <option value="deep">Deep (powerful)</option>
        </select>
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
