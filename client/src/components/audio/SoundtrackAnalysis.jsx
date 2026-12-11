import { useEffect, useRef, useState } from 'react';
import { Activity } from 'lucide-react';
import toast from 'react-hot-toast';

const HEIGHT = 132;
const LEVEL_HEIGHT = 48;
const LABEL_WIDTH = 56;

const decodePlane = base64 => Uint8Array.from(atob(base64), c => c.charCodeAt(0));

const themeColor = (el, name) => getComputedStyle(el).getPropertyValue(name).trim();

// Level as a filled curve on top, then one heat strip per band; each column is the loudest frame it covers.
const draw = (canvas, analysis) => {
  const width = canvas.clientWidth;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = width * ratio;
  canvas.height = HEIGHT * ratio;
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio, ratio);
  ctx.clearRect(0, 0, width, HEIGHT);

  const plotWidth = Math.max(1, width - LABEL_WIDTH);
  const { frameCount, bands } = analysis;
  const columnMax = plane => {
    const out = new Float32Array(plotWidth);
    for (let x = 0; x < plotWidth; x++) {
      const from = Math.floor((x * frameCount) / plotWidth);
      const to = Math.max(from + 1, Math.floor(((x + 1) * frameCount) / plotWidth));
      for (let f = from; f < Math.min(to, frameCount); f++)
        out[x] = Math.max(out[x], plane[f] / 255);
    }
    return out;
  };

  const primary = themeColor(canvas, '--color-primary');
  const text = themeColor(canvas, '--color-text-tertiary');
  ctx.font = '10px ui-monospace, monospace';
  ctx.textBaseline = 'middle';

  const level = columnMax(decodePlane(analysis.planes.level));
  ctx.fillStyle = text;
  ctx.fillText('Level', 0, LEVEL_HEIGHT / 2);
  ctx.beginPath();
  ctx.moveTo(LABEL_WIDTH, LEVEL_HEIGHT);
  level.forEach((v, x) => ctx.lineTo(LABEL_WIDTH + x, LEVEL_HEIGHT - v * (LEVEL_HEIGHT - 2)));
  ctx.lineTo(LABEL_WIDTH + plotWidth, LEVEL_HEIGHT);
  ctx.closePath();
  ctx.globalAlpha = 0.35;
  ctx.fillStyle = primary;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = primary;
  ctx.stroke();

  const bandColors = ['--color-secondary', '--color-highlight', '--color-signal'];
  const rowHeight = (HEIGHT - LEVEL_HEIGHT - 4) / bands.length;
  bands.forEach((band, i) => {
    const y = LEVEL_HEIGHT + 4 + i * rowHeight;
    const values = columnMax(decodePlane(analysis.planes[band.id]));
    ctx.fillStyle = text;
    ctx.globalAlpha = 1;
    ctx.fillText(band.label, 0, y + rowHeight / 2);
    ctx.fillStyle = themeColor(canvas, bandColors[i % bandColors.length]);
    values.forEach((v, x) => {
      ctx.globalAlpha = v;
      ctx.fillRect(LABEL_WIDTH + x, y, 1, rowHeight - 1);
    });
  });
  ctx.globalAlpha = 1;
};

/**
 * SoundtrackAnalysis - fetches a track's per-frame analysis on demand and draws the level curve
 * and the six band energies. Render with key={trackId} so a new track starts empty.
 */
export default function SoundtrackAnalysis({ trackId }) {
  const canvasRef = useRef(null);
  const [analysis, setAnalysis] = useState(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!analysis || !canvasRef.current) return undefined;
    const canvas = canvasRef.current;
    draw(canvas, analysis);
    const observer = new ResizeObserver(() => draw(canvas, analysis));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [analysis]);

  const handleAnalyze = async () => {
    setLoading(true);
    const response = await fetch(
      `/api/audio/library/${encodeURIComponent(trackId)}/analysis`
    ).finally(() => setLoading(false));
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      toast.error(data.error || 'Analysis failed');
      return;
    }
    setAnalysis(data.analysis);
  };

  return (
    <div
      className="p-4 border border-[var(--color-border)] rounded-lg bg-[var(--color-surface)]"
      data-testid="soundtrack-analysis"
    >
      <div className="flex items-center justify-between mb-3">
        <h4 className="text-sm font-medium text-[var(--color-text-secondary)] flex items-center gap-2">
          <Activity className="w-4 h-4" />
          Analysis
        </h4>
        <button
          onClick={handleAnalyze}
          disabled={loading}
          className="text-xs text-highlight hover:text-highlight disabled:opacity-50"
          data-testid="soundtrack-analysis-button"
        >
          {loading ? 'Analysing...' : analysis ? 'Refresh' : 'Analyse audio'}
        </button>
      </div>
      {analysis ? (
        <>
          <canvas
            ref={canvasRef}
            className="w-full"
            style={{ height: HEIGHT }}
            data-testid="soundtrack-analysis-canvas"
          />
          <div className="mt-2 text-xs text-[var(--color-text-tertiary)]">
            {analysis.durationSec.toFixed(1)}s &bull; {analysis.frameCount} frames at{' '}
            {analysis.frameRate} fps &bull; {analysis.sampleRate} Hz
            {analysis.truncated ? ' (truncated)' : ''}
          </div>
        </>
      ) : (
        <p className="text-xs text-[var(--color-text-tertiary)]">
          Level and six-band energy per video frame, from the track&apos;s audio file.
        </p>
      )}
    </div>
  );
}
