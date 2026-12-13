import React, { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Palette, RefreshCw } from 'lucide-react';
import { PageHeader, Spinner, confirm } from '@void/components/ui';
import { useVisibleRefetch } from '@void/hooks/useVisibleRefetch';
import { useWebSocket } from '@void/contexts/WebSocketContext';
import SourcePanel from '../components/SourcePanel.jsx';
import CreationsPanel from '../components/CreationsPanel.jsx';
import { usePluginApi } from '@void/contexts/PluginContext';
import { DEFAULT_SETTINGS, anyRendering, createBody, defaultParams, previewBody, randomSeed, requestError } from '../lib/view.js';

const POLL_MS = 2000;
const REVIEW_EVENT = 'animation:review:progress';

const PreviewPanel = ({ preview }) => {
  if (!preview) return null;
  const issues = preview.check?.issues || [];
  return (
    <section className="card space-y-2" aria-label="Preview" data-testid="animation-preview-panel">
      <h2 className="text-lg font-semibold text-text-primary">Preview frame</h2>
      <img
        src={preview.image}
        alt="Preview frame"
        width={preview.width}
        height={preview.height}
        className="w-full h-auto rounded border border-border bg-background"
        data-testid="animation-preview-image"
      />
      {preview.check && (
        <p className={`text-xs ${preview.check.passed ? 'text-success' : 'text-warning'}`} data-testid="animation-preview-check">
          {preview.check.passed ? 'Frame check passed' : 'Frame check:'} {issues.map(i => i.message).join(' ')}
        </p>
      )}
    </section>
  );
};

// Creations workspace: pick a skill (or import HTML), tweak params, seed and profile, preview a frame,
// render a video, then review the creations (AI review rounds, approve, reject, export to IPFS, delete).
export default function AnimationPage() {
  const { json, request } = usePluginApi();
  const [status, setStatus] = useState(null);
  const [skills, setSkills] = useState([]);
  const [skill, setSkill] = useState(null);
  const [source, setSource] = useState({ mode: 'skill', skillId: '', params: {}, seed: '1', profile: '', code: null, html: '' });
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [title, setTitle] = useState('');
  const [preview, setPreview] = useState(null);
  const [importResult, setImportResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [creations, setCreations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState(null);
  const [selectedVersion, setSelectedVersion] = useState(null);
  const [presets, setPresets] = useState(null);
  const { on, off } = useWebSocket();

  const loadCreations = useCallback(async () => {
    const data = await request('/creations');
    setLoading(false);
    if (data) setCreations(data.creations);
  }, [request]);

  const loadStatus = useCallback(async () => {
    const [statusData, skillData, presetData] = await Promise.all([request('/status'), request('/skills'), request('/review/presets')]);
    if (statusData) setStatus(statusData);
    if (presetData) setPresets({ vision: presetData.vision, coder: presetData.coder });
    if (skillData) {
      setSkills(skillData.skills);
      setSource(prev => (prev.skillId || !skillData.skills.length ? prev : { ...prev, skillId: skillData.skills[0].id }));
    }
  }, [request]);

  useEffect(() => {
    loadStatus();
    loadCreations();
  }, [loadStatus, loadCreations]);

  // The selected skill's guide, example and params; params reset to the skill's defaults and an edited example
  // to the skill's own
  useEffect(() => {
    if (!source.skillId) return undefined;
    let cancelled = false;
    request(`/skills/${source.skillId}`).then(data => {
      if (cancelled || !data) return;
      setSkill(data.skill);
      setSource(prev => ({ ...prev, params: defaultParams(data.skill), code: null }));
    });
    return () => {
      cancelled = true;
    };
  }, [request, source.skillId]);

  const rendering = anyRendering(creations);
  // Render and review progress live on the creations, so they are re-read while one renders or is reviewed
  useVisibleRefetch(loadCreations, { intervalMs: POLL_MS, enabled: rendering });

  // A review stage change shows at once rather than at the next poll
  useEffect(() => {
    on(REVIEW_EVENT, loadCreations);
    return () => off(REVIEW_EVENT, loadCreations);
  }, [on, off, loadCreations]);

  const run = async fn => {
    setBusy(true);
    await fn();
    setBusy(false);
  };

  const vary = () =>
    run(async () => {
      const data = await request('/vary', {
        method: 'POST',
        body: { skillId: source.skillId, seed: Number(source.seed), profile: source.profile || undefined },
      });
      if (data) setSource(prev => ({ ...prev, params: data.params }));
    });

  const checkImport = () =>
    run(async () => {
      const data = await json('/import/check', { method: 'POST', body: { html: source.html } }).catch(requestError);
      setImportResult(data.error ? { error: data.error } : { ok: data });
      if (data.width) setSettings(prev => ({ ...prev, width: String(data.width), height: String(data.height) }));
    });

  const showError = error => {
    if (error.reasons) setImportResult({ error });
    toast.error(error.message);
  };

  const doPreview = () =>
    run(async () => {
      const data = await json('/preview', { method: 'POST', body: previewBody(source, settings) }).catch(requestError);
      if (data.error) return showError(data.error);
      setPreview(data);
    });

  const doRender = () =>
    run(async () => {
      const data = await json('/creations', { method: 'POST', body: createBody(source, settings, title) }).catch(requestError);
      if (data.error) return showError(data.error);
      toast.success('Render started');
      setCreations(list => [data.creation, ...list]);
      select(data.creation.id);
    });

  const replace = updated => setCreations(list => list.map(c => (c.id === updated.id ? updated : c)));

  const select = (id, version) => {
    setSelectedId(id);
    setSelectedVersion(version || null);
  };

  // Resolves true when the review started
  const startReview = async (creation, body) => {
    const data = await request(`/creations/${creation.id}/review`, { method: 'POST', body });
    if (!data) return false;
    replace(data.creation);
    toast.success('AI review started');
    return true;
  };

  const cancelReview = async creation => {
    const data = await request(`/creations/${creation.id}/review/cancel`, { method: 'POST' });
    if (data) replace(data.creation);
  };

  const act = async (creation, action) => {
    const data = await request(`/creations/${creation.id}/${action}`, { method: 'POST' });
    if (!data) return;
    replace(data.creation);
    if (action === 'export') toast.success(`Pinned: ${data.creation.cid}`);
  };

  const remove = async creation => {
    const ok = await confirm({
      title: creation.status === 'rendering' ? 'Cancel and delete this creation?' : 'Delete this creation?',
      body:
        creation.status === 'exported'
          ? 'The video and its record are removed here; the copy pinned on IPFS stays pinned.'
          : 'The video and its record are removed.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    if (!(await request(`/creations/${creation.id}`, { method: 'DELETE' }))) return;
    setCreations(list => list.filter(c => c.id !== creation.id));
    if (selectedId === creation.id) select(null);
  };

  const invalid = [...(status?.invalidSkills || []), ...(status?.assetErrors || []).map(e => ({ dir: e.file, errors: [e.message] }))];

  return (
    <div className="space-y-6" data-testid="animation-page">
      <PageHeader
        icon={Palette}
        title="Animation"
        description="Generative animation from content skills: tweak params, seed and profile, preview a frame, render a video and review it."
        actions={
          <button
            type="button"
            className="btn btn-secondary flex items-center gap-2"
            onClick={() => {
              loadStatus();
              loadCreations();
            }}
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" /> Refresh
          </button>
        }
      />
      {invalid.length > 0 && (
        <div className="banner-warning rounded-lg p-3 text-sm space-y-1" role="status" data-testid="animation-invalid">
          <strong>Skipped while loading</strong>
          <ul className="list-disc pl-5">
            {invalid.map(item => (
              <li key={item.dir}>
                <span className="font-mono">{item.dir}</span>: {item.errors.join('; ')}
              </li>
            ))}
          </ul>
        </div>
      )}
      {status?.fakeReview && (
        <div className="banner-warning rounded-lg p-3 text-sm" role="status" data-testid="animation-fake-review">
          <strong>Test AI</strong>: AI reviews use the built-in test reviewer and coder (VOID_ANIMATION_FAKE_REVIEW=1), not your AI presets.
        </div>
      )}
      {!status ? (
        <Spinner center label="Loading" />
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
          <SourcePanel
            source={source}
            setSource={setSource}
            skills={skills}
            skill={source.mode === 'skill' ? skill : null}
            profiles={status.profiles}
            settings={settings}
            setSettings={setSettings}
            title={title}
            setTitle={setTitle}
            importResult={importResult}
            busy={busy}
            onVary={vary}
            onNewSeed={() => setSource(prev => ({ ...prev, seed: String(randomSeed()) }))}
            onResetParams={() => setSource(prev => ({ ...prev, params: defaultParams(skill) }))}
            onCheckImport={checkImport}
            onPreview={doPreview}
            onRender={doRender}
          />
          <div className="space-y-6">
            <PreviewPanel preview={preview} />
            <CreationsPanel
              creations={creations}
              loading={loading}
              selectedId={selectedId}
              selectedVersion={selectedVersion}
              ipfs={status.ipfs}
              presets={presets}
              onSelect={select}
              onAction={act}
              onDelete={remove}
              onReview={startReview}
              onCancelReview={cancelReview}
            />
          </div>
        </div>
      )}
    </div>
  );
}
