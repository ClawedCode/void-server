import { useState } from 'react';
import { Brain, Bug, ChevronDown, Code, AlertTriangle } from 'lucide-react';
import {
  provenanceBadges,
  matchSummary,
  searchModeView,
  previewText,
} from '../memories/memoryView';

/**
 * Which memories were recalled for this turn and why: the search mode (with any fallback) and,
 * per memory, the lists it matched in with ranks and scores.
 */
function MemoryRecall({ memories, search }) {
  const mode = searchModeView(search);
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
                {m.category || 'general'} · {matchSummary(m)}
              </span>
              <span>relevance {m.relevanceScore?.toFixed(2) ?? '?'}</span>
            </div>
            {m.provenance && (
              <div className="flex flex-wrap items-center gap-1 text-[10px] mb-1">
                {provenanceBadges(m.provenance).map(b => (
                  <span key={b.key} className={`px-1.5 py-0.5 rounded border ${b.className}`}>
                    {b.label}
                  </span>
                ))}
                <span className="text-text-tertiary">
                  fused {m.provenance.fusedScore?.toFixed(4)}
                </span>
              </div>
            )}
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

          <MemoryRecall memories={debug.memoriesRetrieved} search={debug.memorySearch} />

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
