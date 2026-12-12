import { useState, useEffect } from 'react';
import { RefreshCw, Code, X } from 'lucide-react';
import { usePluginApi } from '@void/contexts/PluginContext';
import { gamePath } from '../hooks/useMudGame';
import { withCardCsp } from '../lib/gameView';

// Error message of a failed JSON response
const failure = async res => {
  const data = await res.json().catch(() => null);
  return new Error(data?.error || `Card unavailable (${res.status})`);
};

/**
 * PNG of one turn card. Render routes need the owner key, so the image is fetched with
 * the plugin API's fetch and shown through an object URL (revoked on change/unmount). When the renderer
 * is unavailable the error is shown and the saved HTML can be previewed in a sandboxed frame.
 * onStatus('loading' | 'loaded' | 'error') reports progress to the parent.
 */
export default function TurnCard({ gameId, turn, version, onRerender, onStatus, large = false }) {
  const api = usePluginApi();
  const [card, setCard] = useState({ url: null, error: null, status: 'loading' });
  const [html, setHtml] = useState(null);

  useEffect(() => {
    let cancelled = false;
    let objectUrl = null;
    setCard({ url: null, error: null, status: 'loading' });
    api.fetch(gamePath(gameId, `/renders/turn-${turn}.png?v=${version}`))
      .then(async res => (res.ok ? res.blob() : Promise.reject(await failure(res))))
      .then(blob => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setCard({ url: objectUrl, error: null, status: 'loaded' });
      }, err => {
        if (!cancelled) setCard({ url: null, error: err.message, status: 'error' });
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [api, gameId, turn, version]);

  useEffect(() => {
    onStatus?.(card.status);
  }, [card.status, onStatus]);

  const showHtml = async () => {
    const res = await api.fetch(gamePath(gameId, `/renders/turn-${turn}.html`));
    const text = res.ok ? await res.text() : null;
    setHtml(text === null ? { error: (await failure(res)).message } : { text });
  };

  return (
    <div className="space-y-2" data-testid="turn-card" data-turn={turn} data-status={card.status}>
      {card.status === 'loading' && (
        <div className={`flex items-center justify-center rounded border border-[var(--color-border)] ${large ? 'h-96' : 'h-48'}`}>
          <RefreshCw className="w-5 h-5 animate-spin text-[var(--color-primary)]" />
        </div>
      )}
      {card.url && (
        <img
          src={card.url}
          loading="lazy"
          alt={`Turn ${turn} card`}
          data-testid="turn-card-image"
          className={`w-full rounded border border-[var(--color-border)] object-contain ${large ? 'max-h-[75vh]' : ''}`}
        />
      )}
      {card.error && (
        <p data-testid="turn-card-error" className="rounded border border-[var(--color-warning)] p-2 text-xs text-[var(--color-warning)]">
          {card.error}
        </p>
      )}
      <div className="flex flex-wrap justify-center gap-2">
        {onRerender && (
          <button type="button" onClick={() => onRerender(turn)} className="btn btn-secondary btn-sm flex items-center gap-1">
            <RefreshCw className="w-3 h-3" /> Re-render
          </button>
        )}
        <button type="button" onClick={showHtml} className="btn btn-secondary btn-sm flex items-center gap-1" data-testid="turn-card-html">
          <Code className="w-3 h-3" /> View HTML
        </button>
      </div>
      {html && (
        <div className="space-y-1">
          <div className="flex justify-end">
            <button type="button" onClick={() => setHtml(null)} aria-label="Close HTML preview" className="text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]">
              <X className="w-4 h-4" />
            </button>
          </div>
          {html.error ? (
            <p className="text-xs text-[var(--color-error)]">{html.error}</p>
          ) : (
            <iframe
              title={`Turn ${turn} card HTML`}
              sandbox="allow-scripts"
              srcDoc={withCardCsp(html.text)}
              className="aspect-[4/5] w-full rounded border border-[var(--color-border)] bg-[var(--color-background)]"
            />
          )}
        </div>
      )}
    </div>
  );
}
