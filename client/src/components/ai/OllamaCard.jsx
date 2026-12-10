import React, { useRef, useState } from 'react';
import { Box, Download, RefreshCw, X } from 'lucide-react';
import toast from 'react-hot-toast';
import useSseAction from './useSseAction';
import { Pill, StreamLog, inputClass } from './ui';

const OllamaCard = ({ status, onChanged, docker = false }) => {
  const [model, setModel] = useState('');
  const pull = useSseAction('/api/ai/runtimes/ollama/pull');
  const cancelled = useRef(false);
  const running = status.state === 'running';

  const doPull = async () => {
    const tag = model.trim();
    if (!tag) return;
    cancelled.current = false;
    const ok = await pull.run({ model: tag });
    if (cancelled.current) toast('Cancelled');
    else if (ok) {
      toast.success(`Pulled ${tag}`);
      setModel('');
    } else toast.error(`Could not pull ${tag}`);
    onChanged();
  };

  return (
    <div className="card space-y-4" data-testid="card-ollama">
      <div className="flex items-center gap-3 flex-wrap">
        <Box className="w-5 h-5 text-[var(--color-primary)]" />
        <h3 className="text-lg font-medium text-[var(--color-text-primary)]">Ollama</h3>
        <Pill tone={running ? 'success' : 'warning'} data-testid="ollama-state">
          {running ? 'Running' : 'Stopped'}
        </Pill>
        {status.version && (
          <span className="text-xs text-[var(--color-text-secondary)]">v{status.version}</span>
        )}
      </div>
      <p className="text-xs text-[var(--color-text-secondary)] font-mono break-all">
        {status.endpoint}
      </p>

      {!running && (
        <p className="text-sm text-[var(--color-text-secondary)]" data-testid="ollama-hint">
          void-server does not start Ollama. {status.startHint}
        </p>
      )}

      <div className="space-y-1">
        <div className="text-sm text-[var(--color-text-secondary)]">Models</div>
        {status.models.length ? (
          <ul className="flex flex-wrap gap-2" data-testid="ollama-models">
            {status.models.map(m => (
              <li key={m}>
                <Pill>{m}</Pill>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-[var(--color-text-secondary)]">No models downloaded.</p>
        )}
      </div>

      {docker ? (
        <p className="text-sm text-[var(--color-text-secondary)]" data-testid="ollama-docker-hint">
          In Docker, pull models from a terminal:{' '}
          <code>docker compose exec ollama ollama pull &lt;model&gt;</code>
        </p>
      ) : (
        <div className="flex gap-2 items-center">
          <input
            className={inputClass}
            placeholder="Model tag, e.g. llama3.2:3b"
            value={model}
            onChange={e => setModel(e.target.value)}
            disabled={pull.running || !running}
            data-testid="ollama-pull-input"
          />
          <button
            onClick={doPull}
            disabled={pull.running || !running || !model.trim()}
            data-testid="ollama-pull"
            className="btn btn-primary flex items-center gap-2 shrink-0"
          >
            {pull.running ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            Pull
          </button>
          {pull.running && (
            <button
              onClick={() => {
                cancelled.current = true;
                pull.cancel();
              }}
              data-testid="ollama-cancel"
              className="btn btn-secondary flex items-center gap-2 shrink-0"
            >
              <X className="w-4 h-4" />
              Cancel
            </button>
          )}
        </div>
      )}

      <StreamLog lines={pull.lines} running={pull.running} error={pull.error} testId="ollama-log" />
    </div>
  );
};

export default OllamaCard;
