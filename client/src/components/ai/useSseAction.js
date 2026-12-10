import { useCallback, useEffect, useRef, useState } from 'react';
import { LOOPBACK_MESSAGE } from './api';

const FRAME_SPLIT = /\r?\n\r?\n/;

// Extract the payload of one SSE frame: join its `data:` lines, stripping the prefix and optional space.
const frameData = part =>
  part
    .split(/\r?\n/)
    .filter(l => l.startsWith('data:'))
    .map(l => l.replace(/^data:\s?/, ''))
    .join('\n');

// POST + ReadableStream reader for the server's `data: {type, line|error}` frames.
// Returns { run(body), cancel(), lines, running, error }; run resolves true when a `done` frame arrived.
// Aborts on unmount; never sets state after abort/unmount; `running` always ends false.
const useSseAction = url => {
  const [lines, setLines] = useState([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState(null);
  const controllerRef = useRef(null);
  const readerRef = useRef(null);

  const mountedRef = useRef(true);

  const abortAll = useCallback(() => {
    controllerRef.current?.abort();
    readerRef.current?.cancel().catch(() => null);
  }, []);

  // User-facing cancel: abort the request and end the running state while still mounted.
  const cancel = useCallback(() => {
    abortAll();
    if (mountedRef.current) setRunning(false);
  }, [abortAll]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortAll();
    };
  }, [abortAll]);

  const run = useCallback(
    async body => {
      abortAll();
      const controller = new AbortController();
      controllerRef.current = controller;
      // Guard: every state update goes through here so nothing fires after abort or unmount.
      const live = fn => {
        if (!controller.signal.aborted) fn();
      };

      setLines([]);
      setError(null);
      setRunning(true);
      let finished = false;

      const handleData = data => {
        if (!data) return;
        let frame = null;
        try {
          frame = JSON.parse(data);
        } catch {
          // Not JSON: keep it visible as a raw line instead of dropping it.
        }
        if (!frame || typeof frame !== 'object') {
          live(() => setLines(prev => [...prev, data]));
        } else if (frame.type === 'line') {
          live(() => setLines(prev => [...prev, frame.line]));
        } else if (frame.type === 'error') {
          live(() => setError(frame.error || 'Action failed'));
        } else if (frame.type === 'done') {
          finished = true;
        }
      };

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
        signal: controller.signal,
      }).catch(() => null);

      if (!res) {
        live(() => setError('Network error'));
      } else if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        live(() =>
          setError(
            res.status === 403
              ? LOOPBACK_MESSAGE
              : data.error || data.reason || `Request failed (${res.status})`
          )
        );
      } else {
        const reader = res.body.getReader();
        readerRef.current = reader;
        const decoder = new TextDecoder();
        let buffer = '';
        let dropped = false;
        for (;;) {
          const chunk = await reader.read().catch(() => {
            dropped = true;
            return { done: true };
          });
          if (chunk.done) break;
          buffer += decoder.decode(chunk.value, { stream: true });
          const parts = buffer.split(FRAME_SPLIT);
          buffer = parts.pop();
          parts.forEach(part => handleData(frameData(part)));
        }
        // Flush a final frame that had no trailing blank line.
        if (!dropped) {
          buffer += decoder.decode();
          if (buffer.trim()) handleData(frameData(buffer));
        }
        readerRef.current = null;
        if (dropped) live(() => setError('Connection lost'));
        else if (!finished) live(() => setError(prev => prev || 'Connection lost'));
      }

      live(() => setRunning(false));
      return finished && !controller.signal.aborted;
    },
    [url, abortAll]
  );

  return { run, cancel, lines, running, error };
};

export default useSseAction;
