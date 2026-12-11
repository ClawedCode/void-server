import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  Image as ImageIcon,
  Wand2,
  Trash2,
  Copy,
  RotateCcw,
  Settings,
  ImagePlus,
  X,
} from 'lucide-react';
import { PageHeader, EmptyState, Spinner, CustomSelect, confirm } from '../components/ui';
import ParamFields from '../components/imagegen/ParamFields';
import HealthBadge from '../components/imagegen/HealthBadge';
import { apiJson, apiFetch } from '../utils/api';
import { startInterval } from '../utils/interval';
import { useWebSocket } from '../contexts/WebSocketContext';
import { buildRequest, imageParams, paramsToValues, supports } from '../lib/imagegen';

const MAX_PROMPT = 4000;
const JOB_POLL_MS = 2000;
const isActive = job => job && (job.status === 'queued' || job.status === 'running');

const readAsDataUrl = file =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

// Image files are owner-only, so they are fetched with the credential and shown through an object URL.
const useImageUrl = id => {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    let objectUrl = null;
    let cancelled = false;
    apiFetch(`/api/imagegen/images/${encodeURIComponent(id)}/file`)
      .then(res => (res.ok ? res.blob() : null))
      .then(blob => {
        if (!blob || cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => setUrl(null));
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id]);
  return url;
};

const ImageCard = ({ image, onDelete, onReuse }) => {
  const url = useImageUrl(image.id);
  const { width, height } = image.params || {};

  const copyParams = () =>
    navigator.clipboard
      .writeText(JSON.stringify(imageParams(image), null, 2))
      .then(() => toast.success('Parameters copied'))
      .catch(() => toast.error('Could not copy to the clipboard'));

  return (
    <li
      className="rounded-lg bg-surface-raised border border-border overflow-hidden flex flex-col"
      data-testid={`imagegen-image-${image.id}`}
    >
      <div className="aspect-square bg-surface flex items-center justify-center">
        {url ? (
          <img
            src={url}
            alt={image.prompt}
            className="w-full h-full object-contain"
            data-testid="imagegen-image-preview"
          />
        ) : (
          <Spinner label="Loading image" />
        )}
      </div>
      <div className="p-3 space-y-2 flex-1 flex flex-col">
        <p className="text-sm text-text-primary line-clamp-3" title={image.prompt}>
          {image.prompt}
        </p>
        <p className="text-xs text-text-tertiary">
          {image.adapter}
          {image.model ? ` · ${image.model}` : ''}
          {width && height ? ` · ${width}×${height}` : ''}
          {image.seed !== null && image.seed !== undefined ? ` · seed ${image.seed}` : ''}
        </p>
        <div className="flex flex-wrap gap-2 mt-auto pt-1">
          <button
            type="button"
            className="btn btn-secondary text-xs inline-flex items-center gap-1"
            onClick={copyParams}
            data-testid={`imagegen-copy-${image.id}`}
          >
            <Copy className="w-3.5 h-3.5" /> Copy params
          </button>
          <button
            type="button"
            className="btn btn-secondary text-xs inline-flex items-center gap-1"
            onClick={() => onReuse(image)}
            data-testid={`imagegen-reuse-${image.id}`}
          >
            <RotateCcw className="w-3.5 h-3.5" /> Use settings
          </button>
          <button
            type="button"
            className="btn btn-danger text-xs inline-flex items-center gap-1"
            onClick={() => onDelete(image)}
            data-testid={`imagegen-delete-${image.id}`}
            aria-label="Delete image"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </li>
  );
};

const JobStatus = ({ job }) => {
  if (!isActive(job)) return null;
  const text =
    job.status === 'queued'
      ? `Waiting in the queue${job.position ? ` (position ${job.position})` : ''}`
      : `Generating ${job.count} image${job.count === 1 ? '' : 's'}…`;
  return (
    <div
      className="flex items-center gap-2 text-sm text-text-secondary"
      data-testid="imagegen-job-status"
    >
      <Spinner size="sm" label={text} />
      {text}
    </div>
  );
};

/**
 * Images: generate pictures with the owner's image generators (Settings › Images) and browse what was made.
 * The form's fields come from the chosen adapter's paramSpec; jobs report progress over the socket ("imagegen:job"),
 * with a poll as a fallback.
 */
const ImagesPage = () => {
  const { socket } = useWebSocket();
  const [adapters, setAdapters] = useState(null);
  const [adapterId, setAdapterId] = useState('');
  const [prompt, setPrompt] = useState('');
  const [values, setValues] = useState({});
  const [initImage, setInitImage] = useState(null);
  const [images, setImages] = useState([]);
  const [job, setJob] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const fileRef = useRef(null);

  const loadImages = useCallback(
    () =>
      apiJson('/api/imagegen/images')
        .then(data => setImages(data.images))
        .catch(err => toast.error(`Images: ${err.message}`)),
    []
  );

  useEffect(() => {
    apiJson('/api/imagegen/adapters')
      .then(data => {
        setAdapters(data.adapters);
        setAdapterId(current => current || data.defaultAdapter || '');
      })
      .catch(err => {
        setAdapters([]);
        toast.error(`Image generators: ${err.message}`);
      });
    loadImages();
  }, [loadImages]);

  // Socket and poll updates replace the watched job while it is queued or running; later ones are ignored.
  const onJobUpdate = useCallback(
    update =>
      setJob(current =>
        current && update?.id === current.id && isActive(current) ? update : current
      ),
    []
  );

  // A job that just finished: say so once, and refresh the gallery.
  const finished = job && !isActive(job) ? job : null;
  useEffect(() => {
    if (!finished) return;
    if (finished.status === 'done') {
      const n = finished.images.length;
      toast.success(`${n} image${n === 1 ? '' : 's'} ready`);
      loadImages();
    } else {
      toast.error(finished.error || 'Generation failed');
    }
  }, [finished, loadImages]);

  useEffect(() => {
    if (!socket) return undefined;
    socket.on('imagegen:job', onJobUpdate);
    return () => socket.off('imagegen:job', onJobUpdate);
  }, [socket, onJobUpdate]);

  const activeJobId = isActive(job) ? job.id : null;
  useEffect(() => {
    if (!activeJobId) return undefined;
    return startInterval(() => {
      apiJson(`/api/imagegen/jobs/${encodeURIComponent(activeJobId)}`)
        .then(data => onJobUpdate(data.job))
        .catch(() => {});
    }, JOB_POLL_MS);
  }, [activeJobId, onJobUpdate]);

  const enabled = (adapters || []).filter(a => a.enabled);
  const adapter = enabled.find(a => a.id === adapterId) || enabled[0] || null;

  const chooseAdapter = id => {
    setAdapterId(id);
    setValues({});
    setInitImage(null);
  };

  const pickInitImage = async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      toast.error('Choose a PNG, JPEG or WebP image');
      return;
    }
    setInitImage({ name: file.name, data: await readAsDataUrl(file) });
  };

  const generate = async event => {
    event.preventDefault();
    if (!adapter || !prompt.trim()) return;
    setSubmitting(true);
    const body = buildRequest({ adapter, prompt, values, initImage: initImage?.data });
    await apiJson('/api/imagegen/generate', { method: 'POST', body })
      .then(data => setJob(data.job))
      .catch(err => toast.error(err.message));
    setSubmitting(false);
  };

  const remove = async image => {
    const ok = await confirm({
      title: 'Delete this image?',
      body: 'The image file and its saved parameters are removed. This cannot be undone.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    await apiJson(`/api/imagegen/images/${encodeURIComponent(image.id)}`, { method: 'DELETE' })
      .then(() => {
        setImages(list => list.filter(i => i.id !== image.id));
        toast.success('Image deleted');
      })
      .catch(err => toast.error(err.message));
  };

  const reuse = image => {
    const target = enabled.find(a => a.id === image.adapter);
    if (!target) {
      toast.error(`${image.adapter} is not enabled`);
      return;
    }
    const { adapter: _id, prompt: text, ...params } = imageParams(image);
    setAdapterId(target.id);
    setPrompt(text);
    setValues(paramsToValues(params, target));
    setInitImage(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (adapters === null) return <Spinner center label="Loading image generators" />;

  return (
    <div className="max-w-6xl mx-auto space-y-6" data-testid="images-page">
      <PageHeader
        icon={ImageIcon}
        title="Images"
        description="Generate images with your configured backends and keep them in a gallery"
        actions={
          <Link
            to="/settings/imagegen"
            className="btn btn-secondary inline-flex items-center gap-2"
            data-testid="imagegen-settings-link"
          >
            <Settings className="w-4 h-4" /> Generators
          </Link>
        }
      />

      {!adapter ? (
        <EmptyState
          icon={ImageIcon}
          title="No image generator is enabled"
          hint="Set up a Stable Diffusion WebUI API, ComfyUI or OpenAI Images backend in Settings › Images."
          action={
            <Link to="/settings/imagegen" className="btn btn-primary">
              Open settings
            </Link>
          }
          testId="imagegen-empty"
        />
      ) : (
        <form className="card space-y-4" onSubmit={generate} data-testid="imagegen-form">
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[16rem]">
              <span className="text-sm text-text-secondary">Generator</span>
              <div className="mt-1" data-testid="imagegen-adapter-select">
                <CustomSelect
                  label="Generator"
                  value={adapter.id}
                  onChange={chooseAdapter}
                  options={enabled.map(a => ({ value: a.id, label: a.label }))}
                />
              </div>
            </div>
            <HealthBadge adapter={adapter} />
          </div>

          <label className="block">
            <span className="text-sm text-text-secondary">Prompt</span>
            <textarea
              className="form-input w-full mt-1"
              rows={3}
              maxLength={MAX_PROMPT}
              value={prompt}
              onChange={e => setPrompt(e.target.value)}
              placeholder="Describe the image"
              required
              data-testid="imagegen-prompt-input"
            />
          </label>

          <ParamFields
            adapter={adapter}
            values={values}
            onChange={(name, value) => setValues(v => ({ ...v, [name]: value }))}
            testIdPrefix="imagegen"
            hide={initImage ? [] : ['strength']}
          />

          {supports(adapter, 'initImage') && (
            <div className="flex flex-wrap items-center gap-3">
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={pickInitImage}
                data-testid="imagegen-init-image-input"
              />
              <button
                type="button"
                className="btn btn-secondary inline-flex items-center gap-2"
                onClick={() => fileRef.current?.click()}
              >
                <ImagePlus className="w-4 h-4" />{' '}
                {initImage ? 'Change start image' : 'Start from an image'}
              </button>
              {initImage && (
                <span className="text-sm text-text-secondary inline-flex items-center gap-2">
                  {initImage.name}
                  <button
                    type="button"
                    className="text-text-tertiary hover:text-text-primary"
                    onClick={() => setInitImage(null)}
                    aria-label="Remove start image"
                    data-testid="imagegen-init-image-clear"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </span>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-4">
            <button
              type="submit"
              className="btn btn-primary inline-flex items-center gap-2"
              disabled={submitting || !prompt.trim()}
              data-testid="imagegen-generate-button"
            >
              <Wand2 className="w-4 h-4" /> Generate
            </button>
            <JobStatus job={job} />
          </div>
        </form>
      )}

      <section className="card space-y-4">
        <h2 className="text-lg font-semibold text-text-primary">Gallery</h2>
        {images.length === 0 ? (
          <EmptyState
            compact
            icon={ImageIcon}
            title="No images yet"
            testId="imagegen-gallery-empty"
          />
        ) : (
          <ul
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
            data-testid="imagegen-gallery"
          >
            {images.map(image => (
              <ImageCard key={image.id} image={image} onDelete={remove} onReuse={reuse} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
};

export default ImagesPage;
