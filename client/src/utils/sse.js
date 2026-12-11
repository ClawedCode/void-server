import { apiFetch } from './api.js';

// Splits buffered server-sent-event text into complete events' data payloads (their `data:` lines joined).
// Comment lines (": ...") are skipped; an incomplete trailing event is returned as `rest`.
export const parseSse = buffer => {
  const blocks = buffer.split(/\r?\n\r?\n/);
  const rest = blocks.pop();
  const events = blocks
    .map(block =>
      block
        .split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.replace(/^data:\s?/, ''))
        .join('\n')
    )
    .filter(Boolean);
  return { events, rest };
};

// EventSource cannot send headers, so owner-only streams are read through apiFetch instead.
// Returns a close function; onError fires once when the stream fails or ends (not after close()).
export const openEventStream = (path, { onOpen, onMessage, onError }) => {
  const controller = new AbortController();
  const run = async () => {
    const res = await apiFetch(path, {
      signal: controller.signal,
      headers: { Accept: 'text/event-stream' },
    });
    if (!res.ok || !res.body) {
      throw Object.assign(new Error(`Stream request failed (${res.status})`), {
        status: res.status,
      });
    }
    onOpen?.();
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const { events, rest } = parseSse(buffer + value);
      buffer = rest;
      events.forEach(data => onMessage(data));
    }
    throw new Error('Stream ended');
  };
  run().catch(err => {
    if (!controller.signal.aborted) onError?.(err);
  });
  return () => controller.abort();
};
