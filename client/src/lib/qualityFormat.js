// Formatting for the per-model quality view (Settings › AI › Quality). Plain functions, unit-tested under Node.

// Below this many owner ratings a share is shown with its counts but called too few to compare.
export const MIN_RATINGS = 5;

// "3 of 7" style share as a whole percent, or null when there is nothing to divide by.
export const percent = (part, whole) => (whole > 0 ? Math.round((part / whole) * 100) : null);

// { text, title, few } for the owner's ratings of one model's replies.
export const ratingSummary = ({ up = 0, down = 0 } = {}) => {
  const rated = up + down;
  if (!rated) return { text: '—', title: 'No replies rated yet', few: true };
  const share = percent(up, rated);
  return {
    text: `${share}% useful`,
    title: `${up} useful, ${down} missed of ${rated} rated${rated < MIN_RATINGS ? ' (too few to compare)' : ''}`,
    few: rated < MIN_RATINGS,
  };
};

// Failed calls as a percent of all calls, with the kinds named in the tooltip.
export const failureSummary = ({ calls = 0, failures = 0, failureKinds = {} } = {}) => {
  if (!calls) return { text: '—', title: 'No calls in this range' };
  const kinds = Object.entries(failureKinds)
    .sort((a, b) => b[1] - a[1])
    .map(([kind, n]) => `${kind} ×${n}`)
    .join(', ');
  return {
    text: `${percent(failures, calls)}%`,
    title: failures
      ? `${failures} of ${calls} calls failed: ${kinds}`
      : `None of ${calls} calls failed`,
  };
};

// Re-asked replies as a share of chat replies.
export const reaskedSummary = ({ reasked = 0, chatReplies = 0 } = {}) => {
  if (!reasked) return { text: chatReplies ? '0' : '—', title: 'No reply was asked again' };
  const share = percent(reasked, chatReplies);
  return {
    text: share === null ? String(reasked) : `${reasked} (${share}%)`,
    title: `${reasked} replies were asked again: the owner forked back to before their question`,
  };
};

// Mean bench score "3.8 / 5" with how many answers were scored.
export const benchSummary = bench => {
  if (!bench) return { text: '—', title: 'Not in a bench run of the current prompt set' };
  if (bench.meanScore === null || bench.meanScore === undefined) {
    return {
      text: 'unscored',
      title: `${bench.answered} answered, ${bench.failed} failed, no judge score`,
    };
  }
  const judged = bench.selfJudged
    ? ' (judged by itself)'
    : bench.judge
      ? ` (judged by ${bench.judge})`
      : '';
  return {
    text: `${bench.meanScore.toFixed(1)} / 5`,
    title: `${bench.scored} of ${bench.prompts ?? bench.answered} prompts scored${judged}; ${bench.failed} failed`,
    selfJudged: Boolean(bench.selfJudged),
  };
};

export const formatSpeed = tps => (Number.isFinite(tps) ? `${tps} tok/s` : '—');

// The bench results of one run as a grid: one row per prompt, one cell per candidate.
export const benchGrid = run => {
  const prompts = [...new Set((run?.results || []).map(r => r.promptId))];
  return prompts.map(promptId => ({
    promptId,
    cells: (run.candidates || []).map(
      (c, index) => run.results.find(r => r.promptId === promptId && r.candidate === index) || null
    ),
  }));
};
