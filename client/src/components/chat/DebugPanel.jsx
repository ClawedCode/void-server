import { useState } from 'react';
import { Brain, Bug, ChevronDown, Code, AlertTriangle, Plug } from 'lucide-react';
import {
  matchSummary,
  searchModeView,
  previewText,
  scoringSummary,
  selectionSummary,
  graphSummary,
} from '../memories/memoryView';
import ProvenanceBadges from '../memories/ProvenanceBadges';
import { runSummary, shortName } from '../plugins/connectionsView';

/**
 * Which plugin added what to this turn's prompt (the chatContext capability): every provider's outcome, the
 * plugin context budget, injection signal codes and the text each block sent.
 */
function PluginContext({ context }) {
  if (!context?.entries?.length) return null;
  const { budget } = context;
  return (
    <div data-testid="debug-plugin-context">
      <div className="flex items-center gap-1 text-text-secondary mb-1">
        <Plug size={12} />
        <span className="font-medium">Plugin Context</span>
      </div>
      {budget && (
        <div
          className="mb-1 text-[10px] text-text-tertiary"
          data-testid="debug-plugin-context-budget"
        >
          {budget.usedTokens}/{budget.budgetTokens} tokens ({budget.overheadTokens} for headings and
          wrappers) · time limit {budget.timeoutMs} ms
        </div>
      )}
      <div className="space-y-1">
        {context.entries.map(entry => {
          const run = runSummary(entry);
          return (
            <div
              key={`${entry.plugin}/${entry.provider}`}
              className="p-2 bg-background/80 rounded border border-border/50 text-text-tertiary"
              data-testid={`debug-plugin-context-${shortName(entry.plugin)}-${entry.provider}`}
            >
              <div className="flex flex-wrap items-center gap-1 text-[10px] mb-1">
                <span className="text-text-secondary font-mono">
                  {shortName(entry.plugin)}/{entry.provider}
                </span>
                <span className={`badge ${run.className}`}>{run.label}</span>
                {run.detail && <span>{run.detail}</span>}
                {entry.signals?.map(code => (
                  <span key={code} className="badge badge-warning">
                    {code}
                  </span>
                ))}
              </div>
              {entry.text && (
                <div className="whitespace-pre-wrap">{previewText(entry.text, 400)}</div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Which memories were recalled for this turn and why: the search mode (with any fallback), the graph step,
 * the token budget and, per memory, the lists it matched in, how its relevance was scored and its label.
 */
function MemoryRecall({ memories, search, selection }) {
  const mode = searchModeView(search);
  const graph = graphSummary(search);
  const budget = selectionSummary(selection);
  if (!memories?.length && !mode) return null;

  return (
    <div data-testid="debug-memory-recall">
      <div className="text-text-secondary mb-1 font-medium">
        Memories Recalled ({memories?.length || 0})
      </div>
      {mode && (
        <div className="mb-1 text-[10px]" data-testid="debug-memory-search-mode">
          <span className={mode.className}>{mode.label}</span>
          {mode.notes.map(note => (
            <div key={note} className="flex items-center gap-1 text-warning">
              <AlertTriangle size={10} />
              <span>{note}</span>
            </div>
          ))}
          {graph && <div className="text-text-tertiary">{graph}</div>}
        </div>
      )}
      {budget && (
        <div className="mb-1 text-[10px] text-text-tertiary" data-testid="debug-memory-budget">
          Memory budget: {budget.label}
          {budget.dropped && <span> · left out: {budget.dropped}</span>}
        </div>
      )}
      <div className="space-y-1">
        {(memories || []).map((m, i) => (
          <div
            key={m.id || i}
            data-testid={`debug-memory-${m.id || i}`}
            className="p-2 bg-background/80 rounded border border-border/50 text-text-tertiary"
          >
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] mb-1">
              <span className="text-text-secondary">
                {m.ref && <span className="font-mono text-primary">[{m.ref}] </span>}
                {m.category || 'general'} · {matchSummary(m)}
              </span>
              <span>
                relevance {m.relevanceScore?.toFixed(2) ?? '?'}
                {m.tokens != null && ` · ${m.tokens} tok`}
              </span>
            </div>
            {m.scoring && <div className="text-[10px] mb-1">{scoringSummary(m.scoring)}</div>}
            <ProvenanceBadges provenance={m.provenance} className="mb-1" />
            <div className="truncate">{previewText(m.content, 200)}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Collapsible debug panel for an assistant message
 */
export default function DebugPanel({ debug }) {
  const [isOpen, setIsOpen] = useState(false);

  if (!debug) return null;

  return (
    <div className="mt-2 border-t border-border/30 pt-2">
      <button
        onClick={() => setIsOpen(!isOpen)}
        data-testid="debug-panel-toggle"
        className="flex items-center gap-1 text-xs text-text-tertiary hover:text-text-secondary transition-colors"
      >
        <Bug size={12} />
        <ChevronDown size={14} className={`transition-transform ${isOpen ? '' : '-rotate-90'}`} />
        <span>Debug Info</span>
      </button>
      {isOpen && (
        <div className="mt-2 space-y-3 text-xs">
          {/* Compiled Prompt */}
          <div>
            <div className="flex items-center gap-1 text-text-secondary mb-1">
              <Code size={12} />
              <span className="font-medium">Compiled Prompt</span>
            </div>
            <pre className="p-2 bg-background/80 rounded border border-border/50 whitespace-pre-wrap text-text-tertiary max-h-64 overflow-y-auto">
              {debug.compiledPrompt}
            </pre>
          </div>

          {/* Memory Context */}
          {debug.memoryContext && (
            <div>
              <div className="flex items-center gap-1 text-text-secondary mb-1">
                <Brain size={12} />
                <span className="font-medium">Memory Context</span>
              </div>
              <pre className="p-2 bg-background/80 rounded border border-border/50 whitespace-pre-wrap text-text-tertiary max-h-32 overflow-y-auto">
                {debug.memoryContext}
              </pre>
            </div>
          )}

          <MemoryRecall
            memories={debug.memoriesRetrieved}
            search={debug.memorySearch}
            selection={debug.memorySelection}
          />

          <PluginContext context={debug.pluginContext} />

          {/* Variable Values */}
          {debug.variableValues && (
            <div>
              <div className="text-text-secondary mb-1 font-medium">Variables Used</div>
              <div className="p-2 bg-background/80 rounded border border-border/50 text-text-tertiary">
                {Object.entries(debug.variableValues).map(([key, val]) => (
                  <div key={key} className="flex gap-2">
                    <span className="text-text-secondary">{key}:</span>
                    <span className="truncate">{String(val)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
