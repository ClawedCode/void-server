// Pure helpers over a chat's message tree (schema v2: chat.messages { [id]: msg } with parentId, chat.branches
// with tipMessageId): which branch shows a message, the other replies to the same question, and how two branches
// differ. No React, so tests/unit can import them under Node.

// Message ids from the root to `tipId`, inclusive
const pathIds = (chat, tipId) => {
  const ids = [];
  const seen = new Set();
  let id = tipId;
  while (id && chat?.messages?.[id] && !seen.has(id)) {
    seen.add(id);
    ids.push(id);
    id = chat.messages[id].parentId;
  }
  return ids.reverse();
};

const branchPath = (chat, branch) => pathIds(chat, branch?.tipMessageId);

/**
 * The branch to switch to to see message `messageId`: the active branch when it shows it, else the branch forked
 * closest to the message (a retry branch forks at the question), else any branch that runs through it. null when
 * no branch reaches it.
 */
export const branchShowing = (chat, messageId) => {
  const branches = chat?.branches || [];
  const holding = branches.filter(b => branchPath(chat, b).includes(messageId));
  if (!holding.length) return null;
  const active = holding.find(b => b.id === chat.activeBranchId);
  if (active) return active.id;
  const parentId = chat.messages[messageId]?.parentId;
  return (holding.find(b => b.forkPointMessageId === parentId) || holding[0]).id;
};

/**
 * The replies to the same question as AI reply `message`, oldest first, each with a branch that shows it:
 * { index (of `message`, 0-based), total, replies: [{ id, branchId, preset, model }] }. null when the reply has
 * no siblings a branch can show.
 */
export const replySiblings = (chat, message) => {
  if (!chat?.messages || message?.role !== 'assistant' || !message.parentId) return null;
  const replies = Object.values(chat.messages)
    .filter(m => m.parentId === message.parentId && m.role === 'assistant')
    .sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)))
    .map(m => ({
      id: m.id,
      branchId: m.id === message.id ? chat.activeBranchId : branchShowing(chat, m.id),
      preset: m.servedBy || m.provider || null,
      model: m.model || null,
    }))
    .filter(r => r.branchId);
  const index = replies.findIndex(r => r.id === message.id);
  if (replies.length < 2 || index === -1) return null;
  return { index, total: replies.length, replies };
};

/**
 * Two branches side by side: the messages they share (root to the last common message) and where each goes
 * after that. { shared, a, b, branchA, branchB }, or null when either branch is unknown.
 */
export const compareBranches = (chat, aId, bId) => {
  const branchA = chat?.branches?.find(b => b.id === aId);
  const branchB = chat?.branches?.find(b => b.id === bId);
  if (!branchA || !branchB) return null;
  const pa = branchPath(chat, branchA);
  const pb = branchPath(chat, branchB);
  let common = 0;
  while (common < pa.length && common < pb.length && pa[common] === pb[common]) common++;
  const msgs = ids => ids.map(id => chat.messages[id]);
  return {
    branchA,
    branchB,
    shared: msgs(pa.slice(0, common)),
    a: msgs(pa.slice(common)),
    b: msgs(pb.slice(common)),
  };
};

// Numbers for one side of a comparison: replies, total words of the replies, mean reply time in seconds (or null)
export const sideStats = messages => {
  const replies = messages.filter(m => m.role === 'assistant');
  const words = replies.reduce(
    (n, m) => n + (m.content?.trim() ? m.content.trim().split(/\s+/).length : 0),
    0
  );
  const timed = replies.filter(m => typeof m.duration === 'number');
  const meanSeconds = timed.length
    ? timed.reduce((n, m) => n + m.duration, 0) / timed.length / 1000
    : null;
  return { replies: replies.length, words, meanSeconds };
};

// The default pair to compare: the active branch and the branch changed most recently after it
export const defaultPair = chat => {
  const branches = chat?.branches || [];
  if (branches.length < 2) return null;
  const a = branches.find(b => b.id === chat.activeBranchId) || branches[0];
  const others = branches.filter(b => b.id !== a.id);
  const b = others[others.length - 1];
  return { a: a.id, b: b.id };
};
