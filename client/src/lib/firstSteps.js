import { fixLabel } from '../components/ai/presetFilters.js';

// The Dashboard's "Getting started" checklist: the steps from a fresh install to a first chat and a first
// memory, each worked out from a route the Dashboard already reads. No React here, so it runs under Node.

const AI_SETUP = '/settings/ai?view=setup';

// Chat readiness follows the chat assignment (GET /api/ai/presets), not which local runtimes are up
export const chatAiView = data => {
  const presetId = data.assignments?.chat?.preset;
  if (!presetId) {
    return {
      status: 'blocked',
      reason: 'No AI preset is assigned to chat.',
      fix: { kind: 'openSettings' },
    };
  }
  const readiness = data.presets?.[presetId]?.readiness;
  if (readiness?.ready) return { status: 'ready' };
  return {
    status: 'blocked',
    reason: readiness?.reason || `Preset "${presetId}" is not ready.`,
    fix: readiness?.fix || { kind: 'openSettings' },
  };
};

const step = (id, title, state, detail, link = null) => ({ id, title, state, detail, link });

// One step from a fetch result ({ data, error } of useVisibleRefetch). `view(data)` answers
// { done, detail, link }; before the first answer the step is `checking`, and a failed fetch leaves it
// `todo` with the server's message, so a step is never shown as done on a guess.
const fromSource = (id, title, source, view, failed) => {
  if (source?.data !== undefined) {
    const { done, detail, link } = view(source.data);
    return step(id, title, done ? 'done' : 'todo', detail, done ? null : link);
  }
  if (source?.error) {
    return step(id, title, 'todo', failed.detail(source.error.message), failed.link);
  }
  return step(id, title, 'checking', 'Checking...');
};

/**
 * The checklist, in order. Each argument is the { data, error } of one route:
 * neo4j: /api/memories/status, presets: /api/ai/presets, embedding: /api/memories/embedding/status,
 * chats: /api/chat, memories: /api/memories/stats.
 * Returns [{ id, title, state: 'done' | 'todo' | 'checking', detail, link: { to, label } | null }].
 */
export const buildFirstSteps = ({ neo4j, presets, embedding, chats, memories } = {}) => {
  const memoriesLink = { to: '/memories', label: 'Open Memories' };
  return [
    fromSource(
      'neo4j',
      'Connect the memory graph',
      neo4j,
      data =>
        data.neo4j?.connected
          ? { done: true, detail: 'Neo4j is connected.' }
          : {
              done: false,
              detail:
                'Neo4j is not connected. Run "docker compose up -d" in the void-server folder, or use Start Neo4j on the Memories page.',
              link: memoriesLink,
            },
      { detail: message => `Could not check Neo4j: ${message}`, link: memoriesLink }
    ),
    fromSource(
      'chat-model',
      'Set up a chat model',
      presets,
      data => {
        const view = chatAiView(data);
        return view.status === 'ready'
          ? { done: true, detail: 'The chat preset is ready.' }
          : { done: false, detail: view.reason, link: { to: AI_SETUP, label: fixLabel(view.fix) } };
      },
      {
        detail: message => `Could not read the AI presets: ${message}`,
        link: { to: AI_SETUP, label: 'Open AI settings' },
      }
    ),
    fromSource(
      'embeddings',
      'Add an embedding model (optional)',
      embedding,
      data =>
        data.api?.connected && data.api.hasEmbeddingModel
          ? { done: true, detail: 'Memory search can match by meaning.' }
          : {
              done: false,
              detail: data.api?.connected
                ? 'Ollama is running without an embedding model. Pull one for memory search by meaning; text search works without it.'
                : 'Ollama is not running. It is only needed for memory search by meaning; text search works without it.',
              link: { to: '/settings/ai?view=runtimes', label: 'Open AI runtimes' },
            },
      {
        detail: message => `Could not check the embedding model: ${message}`,
        link: { to: '/settings/ai?view=runtimes', label: 'Open AI runtimes' },
      }
    ),
    fromSource(
      'first-chat',
      'Have a first chat',
      chats,
      data =>
        (data.chats || []).some(chat => chat.messageCount > 0)
          ? { done: true, detail: 'You have chatted with your egregore.' }
          : {
              done: false,
              detail: 'Open Chat, start a new chat and send a message.',
              link: { to: '/chat', label: 'Open Chat' },
            },
      {
        detail: message => `Could not list the chats: ${message}`,
        link: { to: '/chat', label: 'Open Chat' },
      }
    ),
    fromSource(
      'first-memory',
      'Save a first memory',
      memories,
      data =>
        data.total > 0
          ? {
              done: true,
              detail: `The graph holds ${data.total} ${data.total === 1 ? 'memory' : 'memories'}.`,
            }
          : {
              done: false,
              detail:
                'Write one on the Memories page, or approve what the model proposes in its Inbox tab.',
              link: memoriesLink,
            },
      // 503 while Neo4j is down: the first step already says how to fix that
      { detail: () => 'Memories need the memory graph (first step).', link: null }
    ),
  ];
};

export const firstStepsProgress = steps => ({
  done: steps.filter(s => s.state === 'done').length,
  total: steps.length,
  checking: steps.some(s => s.state === 'checking'),
});
