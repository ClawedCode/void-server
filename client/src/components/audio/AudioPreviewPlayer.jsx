import { useState, useRef, useEffect, useCallback } from 'react';
import { Play, Square, Volume2, VolumeX, RotateCcw } from 'lucide-react';
import { Spinner } from '../ui';
import {
  PREVIEW_ALLOW,
  PREVIEW_FRAME_CLASS,
  PREVIEW_SANDBOX,
  buildPreviewDocument,
  postToPreview,
  readPreviewMessage,
} from '../../utils/audio-preview-frame.js';
// The installed Tone.js build (the one the server-side renderer uses), emitted as a static asset
import toneScriptUrl from 'tone/build/Tone.js?url';

const PREVIEW_DOCUMENT = buildPreviewDocument(
  window.location.origin,
  new URL(toneScriptUrl, window.location.href).href
);

const CLICK_AGAIN = 'Click play again to start audio';

const send = (iframeRef, message) => postToPreview(iframeRef.current?.contentWindow, message);

/**
 * AudioPreviewPlayer - Plays Tone.js audio via sandboxed iframe
 *
 * The track code runs in a frame with an opaque origin (see utils/audio-preview-frame.js): it
 * cannot read the app's storage or call the API as the owner, and is driven only by messages.
 *
 * Uses lazy iframe creation - iframe is only created when the user first clicks play.
 * This allows many instances to coexist efficiently in a table without loading iframes upfront.
 *
 * Where the browser will not start the frame's audio on a click made in the app (the frame reports
 * 'blocked'), the invisible frame is laid over the play button so the next click lands inside it.
 */
export default function AudioPreviewPlayer({ toneJsCode, compact = false, onProgressUpdate }) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [error, setError] = useState(null);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [iframeReady, setIframeReady] = useState(false);
  const [needsClick, setNeedsClick] = useState(false);
  const iframeRef = useRef(null);
  const pendingPlayRef = useRef(false);

  // Listen for messages from iframe
  useEffect(() => {
    const handleMessage = event => {
      // Only messages from our own sandboxed iframe, reduced to the known fields
      const message = readPreviewMessage(event, iframeRef.current?.contentWindow);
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

    // Lazy load iframe on first play
    if (!iframeLoaded) {
      setIframeLoaded(true);
      setIsLoading(true);
      pendingPlayRef.current = true;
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
    send(iframeRef, { type: 'init', code: toneJsCode });
  }, [toneJsCode]);

  if (!toneJsCode) return null;

  const iframeElement = iframeLoaded && (
    <iframe
      ref={iframeRef}
      srcDoc={PREVIEW_DOCUMENT}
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
              disabled={iframeLoaded && !iframeReady}
              className={`p-1 rounded transition-colors ${
                iframeLoaded && !iframeReady
                  ? 'text-[var(--color-text-tertiary)] cursor-not-allowed'
                  : 'text-success hover:text-success'
              }`}
              title={iframeLoaded && !iframeReady ? 'Loading...' : 'Play Preview'}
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
      </div>
    );
  }

  return (
    <div className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-lg p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="relative inline-flex">
            <button
              onClick={handlePlay}
              disabled={isLoading}
              className={`flex items-center justify-center w-12 h-12 rounded-full transition-colors ${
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

        <div className="text-sm text-[var(--color-text-secondary)]">
          {isPlaying ? (
            <span className="flex items-center gap-2">
              <span className="w-2 h-2 bg-success rounded-full animate-pulse" />
              Playing
            </span>
          ) : needsClick ? (
            <span className="text-warning">{CLICK_AGAIN}</span>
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
    </div>
  );
}
