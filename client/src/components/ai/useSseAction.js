import { useCallback, useState } from 'react';
import { LOOPBACK_MESSAGE } from './api';

// POST + ReadableStream reader for the server's `data: {type, line|error}` frames.
// Returns { run(body), lines, running, error }; run resolves true when a `done` frame arrived.
const useSseAction = url => {
  const [lines, setLines] = useState([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState(null);

  const run = useCallback(
    async body => {
      setLines([]);
      setError(null);
      setRunning(true);
      let finished = false;

      const handleFrame = frame => {
        if (frame.type === 'line') setLines(prev => [...prev, frame.line]);
        else if (frame.type === 'error') setError(frame.error || 'Action failed');
        else if (frame.type === 'done') finished = true;
      };

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
      }).catch(() => null);

      if (!res) {
        setError('Network error');
      } else if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        setError(
          res.status === 403
            ? LOOPBACK_MESSAGE
            : data.error || data.reason || `Request failed (${res.status})`
        );
      } else {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split('\n\n');
          buffer = parts.pop();
          for (const part of parts) {
            const dataLine = part.split('\n').find(l => l.startsWith('data: '));
            if (dataLine) handleFrame(JSON.parse(dataLine.slice(6)));
          }
        }
      }

      setRunning(false);
      return finished;
    },
    [url]
  );

  return { run, lines, running, error };
};

export default useSseAction;
