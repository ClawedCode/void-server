import { useState, useRef, useEffect, useCallback } from 'react';
import { Play, Square, Volume2, VolumeX, RotateCcw, ShieldAlert } from 'lucide-react';
import { Spinner } from '../ui';
import {
  PREVIEW_ALLOW,
  PREVIEW_FRAME_CLASS,
  PREVIEW_SANDBOX,
  addBlocked,
  blockedNote,
  buildPreviewDocument,
  playerWindow,
  postToPreview,
  readPreviewMessage,
} from '../../utils/audio-preview-frame.js';
import { buildStrudelPreviewDocument } from '../../utils/strudel-preview-frame.js';
// The Strudel build is a script file, not JSON
// eslint-disable-next-line no-restricted-imports
import { apiFetch, apiJson } from '../../utils/api';
import { DEFAULT_ENGINE, engineLabel, hasLivePreview } from '../../lib/audioEngines.js';
const CLICK_AGAIN = 'Click play again to start audio';

const send = (iframeRef, message) => postToPreview(playerWindow(iframeRef.current), message);

// The Tone.js frame document, built once: the installed Tone.js build (the one the server-side renderer
// uses) goes in as text, loaded with the first player that plays
let toneDocument = null;
const loadToneDocument = () => {
  toneDocument ??= import('tone/build/Tone.js?raw').then(({ default: source }) =>
    buildPreviewDocument(window.location.origin, source)
  );
  return toneDocument;
};

// The owner's installed Strudel build, fetched once per page load (it is never in the bundle)
let strudelBuild = null;
const loadStrudelBuild = async () => {
  if (strudelBuild) return strudelBuild;
  const res = await apiFetch('/api/audio/engines/strudel/build');
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error || `Strudel could not be loaded (${res.status})`);
  }
  strudelBuild = await res.text();
  return strudelBuild;
};

// The frame document for a Strudel track: its code is checked on the server and its sample files come
// back inline (422 with the first problem when the code cannot play)
const strudelDocument = async (code, durationSec) => {
  const [build, assets] = await Promise.all([
    loadStrudelBuild(),
    apiJson('/api/audio/engines/strudel/preview', { method: 'POST', body: { code } }),
  ]);
  return buildStrudelPreviewDocument(window.location.origin, {
    build,
    samples: assets.samples,
    durationSec,
  });
};

/**
 * AudioPreviewPlayer - Plays a track's code (Tone.js or Strudel) via sandboxed iframe
 *
 * The track code runs in a frame with an opaque origin (see utils/audio-preview-frame.js and
 * utils/strudel-preview-frame.js): it cannot read the app's storage or call the API as the owner, and is
 * driven only by messages. `engine` picks the frame; `unavailable` (a reason) disables playing, for an
 * engine that is not installed here; `durationSec` is how long a Strudel preview plays.
 *
 * Uses lazy iframe creation - iframe is only created when the user first clicks play.
 * This allows many instances to coexist efficiently in a table without loading iframes upfront.
 *
 * Where the browser will not start the frame's audio on a click made in the app (the frame reports
 * 'blocked'), the invisible frame is laid over the play button so the next click lands inside it.
 *
 * The frame has no network access; when its policy refuses something the track asked for (a sample from
 * the web, say) the player says so under the controls, since the track then plays without it.
 */
function LivePreviewPlayer({
  toneJsCode,
  engine = DEFAULT_ENGINE,
  durationSec = 30,
  unavailable = null,
  compact = false,
  onProgressUpdate,
}) {
  const [frameDocument, setFrameDocument] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [error, setError] = useState(null);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [iframeReady, setIframeReady] = useState(false);
  const [needsClick, setNeedsClick] = useState(false);
  const [blocked, setBlocked] = useState([]);
  const iframeRef = useRef(null);
  const pendingPlayRef = useRef(false);

  // Listen for messages from iframe
  useEffect(() => {
    const handleMessage = event => {
      // Only messages from our own sandboxed iframe, reduced to the known fields
      const message = readPreviewMessage(event, playerWindow(iframeRef.current));
      if (!message) return;

      const { type, error: msgError, started, currentTime, duration } = message;

      if (type === 'ready') {
        setIframeReady(true);
        setIsLoading(false);

        // Auto-play if we have a pending play request (first load)
        if (pendingPlayRef.current) {
          pendingPlayRef.current = false;
          send(iframeRef, { type: 'play' });
        }
      }

      if (type === 'resource-blocked') {
        setBlocked(list => addBlocked(list, message));
      }

      if (type === 'blocked') {
        setNeedsClick(true);
        setIsLoading(false);
      }

      if (type === 'playing') {
        setIsPlaying(true);
        setIsLoading(false);
        setNeedsClick(false);
      }

      if (type === 'stopped') {
        setIsPlaying(false);
        setNeedsClick(false);
        if (onProgressUpdate) onProgressUpdate(0, 90, false);
      }

      if (type === 'progress' && started && onProgressUpdate) {
        onProgressUpdate(currentTime, duration, true);
      }

      if (type === 'error') {
        setError(msgError);
        setIsLoading(false);
        setIsPlaying(false);
        setNeedsClick(false);
        if (onProgressUpdate) onProgressUpdate(0, 90, false);
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [onProgressUpdate, toneJsCode]);

  const handlePlay = () => {
    if (isPlaying) {
      send(iframeRef, { type: 'stop' });
      return;
    }

    // Lazy load iframe on first play (a Strudel frame needs the build and the checked code first)
    if (!iframeLoaded) {
      setIsLoading(true);
      setError(null);
      pendingPlayRef.current = true;
      if (frameDocument) {
        setIframeLoaded(true);
        return;
      }
      (engine === 'strudel' ? strudelDocument(toneJsCode, durationSec) : loadToneDocument()).then(
        doc => {
          setFrameDocument(doc);
          setIframeLoaded(true);
        },
        err => {
          pendingPlayRef.current = false;
          setIsLoading(false);
          setError(err.message);
        }
      );
      return;
    }

    setIsLoading(true);
    send(iframeRef, { type: 'play' });
  };

  const handleStop = () => {
    send(iframeRef, { type: 'stop' });
  };

  const handleMuteToggle = () => {
    send(iframeRef, { type: isMuted ? 'unmute' : 'mute' });
    setIsMuted(!isMuted);
  };

  const handleRestart = () => {
    handleStop();
    setTimeout(() => {
      send(iframeRef, { type: 'play' });
    }, 100);
  };

  const handleIframeLoad = useCallback(() => {
    // Send init with Tone.js code once iframe is loaded
    setBlocked([]);
    send(iframeRef, { type: 'init', code: toneJsCode });
  }, [toneJsCode]);

  if (!toneJsCode) return null;

  const note = blockedNote(blocked);

  const iframeElement = iframeLoaded && (
    <iframe
      ref={iframeRef}
      srcDoc={frameDocument}
      className={`${PREVIEW_FRAME_CLASS} absolute border-0 ${
        needsClick ? 'inset-0 w-full h-full opacity-0 cursor-pointer' : 'hidden w-0 h-0'
      }`}
      sandbox={PREVIEW_SANDBOX}
      allow={PREVIEW_ALLOW}
      title="Audio Preview"
      onLoad={handleIframeLoad}
    />
  );

  if (compact) {
    return (
      <div className="flex items-center gap-2">
        <span className="relative inline-flex">
          {isLoading ? (
            <button
              disabled
              className="p-1 rounded text-[var(--color-primary)] cursor-wait"
              title="Loading audio..."
            >
              <Spinner size={20} inline label="Loading audio" />
            </button>
          ) : !isPlaying ? (
            <button
              onClick={handlePlay}
              disabled={!!unavailable || (iframeLoaded && !iframeReady)}
              className={`p-1 rounded transition-colors ${
                unavailable || (iframeLoaded && !iframeReady)
                  ? 'text-[var(--color-text-tertiary)] cursor-not-allowed'
                  : 'text-success hover:text-success'
              }`}
              title={unavailable || (iframeLoaded && !iframeReady ? 'Loading...' : 'Play Preview')}
              aria-label={unavailable || 'Play Preview'}
            >
              <Play className="w-5 h-5" />
            </button>
          ) : (
            <button
              onClick={handleStop}
              className="p-1 rounded transition-colors text-error hover:text-error"
              title="Stop"
            >
              <Square className="w-5 h-5" />
            </button>
          )}
          {iframeElement}
        </span>

        {needsClick && (
          <span className="text-xs text-warning whitespace-nowrap" title={CLICK_AGAIN}>
            Click again
          </span>
        )}

        {isPlaying && (
          <span className="text-xs text-success flex items-center gap-1">
            <span className="inline-block w-1.5 h-1.5 bg-success rounded-full animate-pulse"></span>
            Playing
          </span>
        )}

        {error && (
          <span className="text-xs text-error" title={error}>
            Error
          </span>
        )}

        {note && (
          <span
            className="text-xs text-warning whitespace-nowrap"
            title={note}
            aria-label={note}
            role="status"
          >
            Blocked
          </span>
        )}
      </div>
    );
  }

  return (
    <div className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-lg p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="relative inline-flex">
            <button
              onClick={handlePlay}
              disabled={isLoading || !!unavailable}
              aria-label={isPlaying ? 'Stop' : unavailable || 'Play'}
              className={`flex items-center justify-center w-12 h-12 rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                isPlaying
                  ? 'bg-error/20 text-error hover:bg-error/30'
                  : 'bg-[var(--color-primary)]/20 text-[var(--color-primary)] hover:bg-[var(--color-primary)]/30'
              }`}
            >
              {isLoading ? (
                <Spinner size={20} inline label="Loading audio" />
              ) : isPlaying ? (
                <Square className="w-5 h-5" />
              ) : (
                <Play className="w-5 h-5" />
              )}
            </button>
            {iframeElement}
          </span>

          {isPlaying && (
            <>
              <button
                onClick={handleRestart}
                className="flex items-center justify-center w-8 h-8 rounded-full bg-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-border)]/80 transition-colors"
                title="Restart"
              >
                <RotateCcw className="w-4 h-4" />
              </button>

              <button
                onClick={handleMuteToggle}
                className={`flex items-center justify-center w-8 h-8 rounded-full transition-colors ${
                  isMuted
                    ? 'bg-warning/20 text-warning'
                    : 'bg-[var(--color-border)] text-[var(--color-text-secondary)]'
                }`}
                title={isMuted ? 'Unmute' : 'Mute'}
              >
                {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
            </>
          )}
        </div>

        <div className="text-sm text-[var(--color-text-secondary)] min-w-0 text-right">
          {isPlaying ? (
            <span className="flex items-center gap-2">
              <span className="w-2 h-2 bg-success rounded-full animate-pulse" />
              Playing
            </span>
          ) : needsClick ? (
            <span className="text-warning">{CLICK_AGAIN}</span>
          ) : unavailable ? (
            <span className="text-warning">{unavailable}</span>
          ) : (
            'Ready'
          )}
        </div>
      </div>

      {error && (
        <div className="mt-3 p-2 bg-error/10 border border-error/20 rounded text-error text-sm">
          {error}
        </div>
      )}

      {note && (
        <div
          role="status"
          className="mt-3 flex items-start gap-2 p-2 bg-warning/10 border border-warning/20 rounded text-warning text-sm"
        >
          <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{note}</span>
        </div>
      )}
    </div>
  );
}

// Engines without a live preview (SuperCollider renders on the server only) say how to listen instead
export default function AudioPreviewPlayer(props) {
  const engine = props.engine || DEFAULT_ENGINE;
  if (hasLivePreview(engine)) return <LivePreviewPlayer {...props} />;
  return (
    <p className="text-xs text-[var(--color-text-tertiary)]" data-testid="audio-preview-none">
      {engineLabel(engine)} has no live preview: save the track, then render it to WAV to listen.
    </p>
  );
}
