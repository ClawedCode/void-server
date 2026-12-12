import React, { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Download, ImageIcon, LayoutTemplate, Trash2 } from 'lucide-react';
import { CustomSelect, EmptyState, PageHeader, Spinner, confirm } from '@void/components/ui';
import { usePluginApi } from '@void/contexts/PluginContext';
import { useDebouncedValue } from '@void/hooks/useDebouncedValue';
import { previewScale, renderLabel, samplesFor } from '../lib/cards.js';

const PREVIEW_DEBOUNCE_MS = 400;
const EXAMPLE = '{{@ascii.box style=double text="hello"}}';

// The card HTML from the server, in a sandboxed iframe (no scripts, no same-origin access) scaled to fit
const CardPreview = ({ html, width, height }) => {
  const frameRef = useRef(null);
  const [scale, setScale] = useState(0);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return undefined;
    const observer = new ResizeObserver(() => setScale(previewScale(frame.clientWidth, width)));
    observer.observe(frame);
    return () => observer.disconnect();
  }, [width]);

  return (
    <div
      ref={frameRef}
      className="relative w-full overflow-hidden rounded border border-border bg-background"
      style={{ aspectRatio: `${width} / ${height}` }}
    >
      {html && (
        <iframe
          title="Card preview"
          sandbox=""
          srcDoc={html}
          width={width}
          height={height}
          className="absolute left-0 top-0 origin-top-left border-0"
          style={{ transform: `scale(${scale})` }}
          data-testid="cards-preview"
        />
      )}
    </div>
  );
};

// One saved render: the PNG (fetched with the owner key into an object URL), download and delete
const RenderItem = ({ render, onDelete }) => {
  const api = usePluginApi();
  const [url, setUrl] = useState(null);

  useEffect(() => {
    let cancelled = false;
    let objectUrl = null;
    api
      .fetch(`/renders/${render.id}/png`)
      .then(res => {
        if (!res.ok) throw new Error(`Could not load the card (${res.status})`);
        return res.blob();
      })
      .then(blob => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(err => {
        if (!cancelled) toast.error(err.message);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [api, render.id]);

  return (
    <li className="space-y-2" data-testid="cards-render">
      <div
        className="w-full overflow-hidden rounded border border-border bg-background"
        style={{ aspectRatio: `${render.width} / ${render.height}` }}
      >
        {url ? (
          <img src={url} alt={renderLabel(render)} loading="lazy" className="h-full w-full object-contain" />
        ) : (
          <Spinner label="Loading the card" />
        )}
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="truncate text-xs text-text-secondary" title={render.createdAt}>
          {renderLabel(render)}
        </p>
        <div className="flex gap-1">
          <a
            href={url || undefined}
            download={`card-${render.id}.png`}
            className={`btn btn-secondary btn-sm ${url ? '' : 'pointer-events-none opacity-50'}`}
            aria-label="Download PNG"
            data-testid="cards-download"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
          </a>
          <button
            type="button"
            className="btn btn-danger btn-sm"
            onClick={() => onDelete(render)}
            aria-label="Delete render"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    </li>
  );
};

const FieldInput = ({ field, value, onChange }) => {
  const id = `card-field-${field.key}`;
  const common = {
    id,
    value,
    maxLength: field.max,
    onChange: e => onChange(field.key, e.target.value),
    className: `form-input w-full ${field.mono ? 'font-mono text-sm' : ''}`,
    'data-testid': `cards-field-${field.key}`,
  };
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="form-label">
        {field.label}
        {field.required && <span className="text-text-tertiary"> (required)</span>}
      </label>
      {field.multiline ? (
        <textarea {...common} rows={field.mono ? 8 : 3} spellCheck={!field.mono} />
      ) : (
        <input {...common} type="text" />
      )}
    </div>
  );
};

// Neutral text cards: pick a template, edit its fields (with inline text tool calls) against a live preview,
// render a PNG at a fixed size, then download or delete renders.
export default function CardsPage() {
  const { json, request } = usePluginApi();
  const [meta, setMeta] = useState(null);
  const [card, setCard] = useState({ template: 'quote', theme: 'light', size: 'square', fields: samplesFor('quote') });
  const [preview, setPreview] = useState({ html: '', errors: [], error: null });
  const [renders, setRenders] = useState(null);
  const [busy, setBusy] = useState(false);
  const debouncedCard = useDebouncedValue(card, PREVIEW_DEBOUNCE_MS);

  const loadRenders = useCallback(async () => {
    const data = await request('/renders', { failure: 'Could not list renders' });
    if (data) setRenders(data.renders);
  }, [request]);

  useEffect(() => {
    request('/templates', { failure: 'Could not load templates' }).then(data => data && setMeta(data));
    loadRenders();
  }, [request, loadRenders]);

  useEffect(() => {
    const controller = new AbortController();
    json('/preview', { method: 'POST', body: debouncedCard, signal: controller.signal })
      .then(data => setPreview({ html: data.html, errors: data.errors, error: null }))
      .catch(err => {
        if (err.name !== 'AbortError') setPreview(prev => ({ ...prev, error: err.message }));
      });
    return () => controller.abort();
  }, [json, debouncedCard]);

  const template = meta?.templates.find(t => t.id === card.template);
  const size = meta?.sizes.find(s => s.id === card.size) || { width: 1080, height: 1080 };

  const setField = (key, value) => setCard(prev => ({ ...prev, fields: { ...prev.fields, [key]: value } }));
  const chooseTemplate = id => setCard(prev => ({ ...prev, template: id, fields: samplesFor(id) }));

  const doRender = async () => {
    setBusy(true);
    const data = await request('/renders', { method: 'POST', body: card, failure: 'Render failed' });
    setBusy(false);
    if (!data) return;
    toast.success('Card rendered');
    setRenders(prev => [data.render, ...(prev || [])]);
  };

  const remove = async render => {
    const ok = await confirm({ title: 'Delete this render?', body: 'The PNG and its record are removed.', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    const done = await request(`/renders/${render.id}`, { method: 'DELETE', failure: 'Delete failed' });
    if (done) setRenders(prev => prev.filter(r => r.id !== render.id));
  };

  if (!meta) return <Spinner label="Loading templates" showLabel />;

  return (
    <div className="space-y-6">
      <PageHeader
        icon={LayoutTemplate}
        title="Cards"
        description="Neutral text cards rendered to PNG, with inline text tools"
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="card space-y-4" aria-label="Card settings">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <span className="form-label">Template</span>
              <CustomSelect
                label="Template"
                options={meta.templates.map(t => ({ value: t.id, label: t.name }))}
                value={card.template}
                onChange={chooseTemplate}
                testId="cards-template"
              />
            </div>
            <div className="space-y-1">
              <span className="form-label">Theme</span>
              <CustomSelect
                label="Theme"
                options={meta.themes.map(t => ({ value: t, label: t === 'dark' ? 'Dark' : 'Light' }))}
                value={card.theme}
                onChange={theme => setCard(prev => ({ ...prev, theme }))}
                testId="cards-theme"
              />
            </div>
            <div className="space-y-1">
              <span className="form-label">Size</span>
              <CustomSelect
                label="Size"
                options={meta.sizes.map(s => ({ value: s.id, label: s.name, description: `${s.width}×${s.height}` }))}
                value={card.size}
                onChange={id => setCard(prev => ({ ...prev, size: id }))}
                testId="cards-size"
              />
            </div>
          </div>

          {template?.fields.map(field => (
            <FieldInput key={field.key} field={field} value={card.fields[field.key] ?? ''} onChange={setField} />
          ))}

          <details className="text-sm text-text-secondary" data-testid="cards-inline-help">
            <summary className="cursor-pointer text-text-primary">Inline text tools</summary>
            <div className="mt-2 space-y-2">
              <p>
                Write a tool call in any field and the card shows its output, for example{' '}
                <code className="font-mono text-text-primary">{EXAMPLE}</code>. Values are quoted strings, numbers,
                words or lists such as <code className="font-mono">[1, 2, 3]</code>.
              </p>
              {meta.inlineTools.length ? (
                <ul className="list-disc space-y-1 pl-5">
                  {meta.inlineTools.map(tool => (
                    <li key={tool.name}>
                      <code className="font-mono text-text-primary">{tool.name}</code>: {tool.description}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No inline tools are available (enable the ASCII plugin).</p>
              )}
            </div>
          </details>
        </section>

        <section className="card space-y-3" aria-label="Preview">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-text-primary">Preview</h2>
            <button
              type="button"
              className="btn btn-primary"
              onClick={doRender}
              disabled={busy || Boolean(preview.error) || preview.errors.length > 0}
              data-testid="cards-render-button"
            >
              {busy ? 'Rendering...' : 'Render PNG'}
            </button>
          </div>
          <CardPreview html={preview.html} width={size.width} height={size.height} />
          {preview.error && (
            <p className="text-sm text-error" role="alert" data-testid="cards-preview-error">
              {preview.error}
            </p>
          )}
          {preview.errors.length > 0 && (
            <ul className="space-y-1 text-sm text-warning" data-testid="cards-inline-errors">
              {preview.errors.map((e, i) => (
                <li key={`${e.field}-${i}`}>
                  {e.field}: {e.name ? `@${e.name}: ` : ''}
                  {e.message}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="card space-y-4" aria-label="Renders">
        <h2 className="text-lg font-semibold text-text-primary">Renders</h2>
        {renders === null ? (
          <Spinner label="Loading renders" />
        ) : renders.length === 0 ? (
          <EmptyState icon={ImageIcon} title="No renders yet" hint="Render a card and it shows up here." compact />
        ) : (
          <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4" data-testid="cards-renders">
            {renders.map(render => (
              <RenderItem key={render.id} render={render} onDelete={remove} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
