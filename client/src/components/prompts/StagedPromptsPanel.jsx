import React, { useCallback, useEffect, useState } from 'react';
import { Layers, CheckCircle, AlertTriangle, Eye, Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiJson } from '../../utils/api';

const errorLocation = e => (e.line ? `${e.file}:${e.line}:${e.column}` : e.file);

const LintErrors = ({ errors, testId }) => (
  <ul data-testid={testId} className="mt-3 space-y-1 text-xs text-error">
    {errors.map((e, i) => (
      <li key={i} className="font-mono">
        <span className="text-text-secondary">{errorLocation(e)}</span> {e.message}
      </li>
    ))}
  </ul>
);

// One staged prompt: its stages, a lint check, and a dry render (every stage rendered, no AI call).
const StagedPromptCard = ({ staged }) => {
  const [inputs, setInputs] = useState({});
  const [lintResult, setLintResult] = useState(null);
  const [render, setRender] = useState(null);
  const [busy, setBusy] = useState(null);
  const base = `/api/prompts/stages/${encodeURIComponent(staged.name)}`;

  const runLint = async () => {
    setBusy('lint');
    const data = await apiJson(`${base}/lint`, { method: 'POST' }).catch(err => {
      toast.error(`Lint: ${err.message}`);
      return null;
    });
    setBusy(null);
    if (!data) return;
    setLintResult(data);
    if (data.valid) toast.success(`${staged.name}: no problems`);
  };

  const dryRender = async () => {
    setBusy('render');
    const filled = Object.fromEntries(Object.entries(inputs).filter(([, v]) => v !== ''));
    const data = await apiJson(`${base}/run`, {
      method: 'POST',
      body: { inputs: filled, dryRun: true },
    }).catch(err => {
      toast.error(`Dry render: ${err.message}`);
      return null;
    });
    setBusy(null);
    if (data) setRender(data);
  };

  return (
    <div data-testid={`staged-item-${staged.name}`} className="card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="font-medium text-text-primary">{staged.name}</h3>
            <span className="text-xs px-2 py-0.5 rounded bg-border text-text-secondary">
              {staged.source === 'user' ? 'User' : 'Shipped'}
            </span>
            {staged.valid ? (
              <CheckCircle size={14} className="text-success" aria-label="Valid" />
            ) : (
              <span className="text-xs px-2 py-0.5 rounded bg-error/20 text-error flex items-center gap-1">
                <AlertTriangle size={12} />
                {staged.errorCount} error{staged.errorCount === 1 ? '' : 's'}
              </span>
            )}
          </div>
          {staged.description && (
            <p className="text-sm text-text-secondary">{staged.description}</p>
          )}
          <p className="text-xs text-text-tertiary mt-1">{staged.stages.join(' → ')}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={runLint}
            disabled={!!busy}
            className="btn btn-secondary flex items-center gap-2"
            data-testid={`staged-lint-${staged.name}`}
          >
            {busy === 'lint' ? (
              <Loader2 size={16} className="animate-spin" />
            ) : (
              <CheckCircle size={16} />
            )}
            Lint
          </button>
          <button
            onClick={dryRender}
            disabled={!!busy}
            className="btn btn-secondary flex items-center gap-2"
            data-testid={`staged-dry-render-${staged.name}`}
          >
            {busy === 'render' ? <Loader2 size={16} className="animate-spin" /> : <Eye size={16} />}
            Dry render
          </button>
        </div>
      </div>

      {staged.inputs.length > 0 && (
        <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2">
          {staged.inputs.map(input => (
            <input
              key={input.name}
              type="text"
              value={inputs[input.name] || ''}
              onChange={e => setInputs(prev => ({ ...prev, [input.name]: e.target.value }))}
              placeholder={`${input.name}${input.required ? '' : ' (optional)'}${input.description ? ` - ${input.description}` : ''}`}
              className="form-input w-full text-sm"
              data-testid={`staged-input-${staged.name}-${input.name}`}
            />
          ))}
        </div>
      )}

      {lintResult && !lintResult.valid && (
        <LintErrors errors={lintResult.errors} testId={`staged-lint-errors-${staged.name}`} />
      )}

      {render && (
        <div className="mt-3 space-y-3" data-testid={`staged-render-${staged.name}`}>
          {render.success ? (
            render.stages.map(stage => (
              <div key={stage.name}>
                <h4 className="text-xs font-medium text-text-secondary mb-1">
                  {stage.name} · {stage.tier} · {stage.format}
                </h4>
                <pre className="text-xs bg-background p-3 rounded-lg overflow-auto max-h-64 whitespace-pre-wrap text-text-primary">
                  {stage.prompt}
                </pre>
              </div>
            ))
          ) : (
            <p className="text-sm text-error">{render.error}</p>
          )}
        </div>
      )}
    </div>
  );
};

// Staged prompts (data_template/prompts/stages and data/prompts/stages): list, lint and dry render.
const StagedPromptsPanel = () => {
  const [stages, setStages] = useState(null);

  const load = useCallback(
    () =>
      apiJson('/api/prompts/stages')
        .then(data => setStages(data.stages))
        .catch(err => {
          toast.error(`Staged prompts: ${err.message}`);
          setStages([]);
        }),
    []
  );

  useEffect(() => {
    load();
  }, [load]);

  return (
    <section className="space-y-3" data-testid="staged-list">
      <div className="flex items-center gap-3">
        <Layers size={22} className="text-primary" />
        <div>
          <h2 className="text-lg font-semibold text-text-primary">Staged prompts</h2>
          <p className="text-sm text-text-secondary">
            Prompts run as a series of AI calls, each stage using earlier outputs. Edit them as
            files in data/prompts/stages/.
          </p>
        </div>
      </div>
      {stages === null ? (
        <Loader2 size={18} className="animate-spin text-text-secondary" />
      ) : stages.length === 0 ? (
        <p className="text-sm text-text-secondary">No staged prompts.</p>
      ) : (
        stages.map(staged => <StagedPromptCard key={staged.name} staged={staged} />)
      )}
    </section>
  );
};

export default StagedPromptsPanel;
