// Pure helpers for Settings › Policy: rule <-> form conversion and Test-box highlighting.

export const FLAG_OPTIONS = [
  { value: 'i', label: 'Ignore case' },
  { value: 'm', label: 'Multiline (^ $ per line)' },
  { value: 's', label: 'Dot matches newline' },
  { value: 'u', label: 'Unicode' },
];

export const emptyForm = () => ({
  name: '',
  pattern: '',
  flags: ['i'],
  exceptionsText: '',
  appliesTo: ['chat'],
  action: 'flag',
  enabled: true,
});

export const formFromRule = rule => ({
  name: rule.name,
  pattern: rule.pattern,
  flags: rule.flags.split(''),
  exceptionsText: rule.exceptions.join('\n'),
  appliesTo: [...rule.appliesTo],
  action: rule.action,
  enabled: rule.enabled,
});

// The rule PUT /api/policy/rules expects; a new rule has no id (the server assigns one).
export const ruleFromForm = (form, id) => ({
  ...(id && { id }),
  name: form.name.trim(),
  pattern: form.pattern,
  flags: [...form.flags].sort().join(''),
  exceptions: form.exceptionsText
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean),
  appliesTo: [...form.appliesTo],
  action: form.action,
  enabled: form.enabled,
});

const kindOf = covering => {
  if (covering.some(m => m.enabled && !m.excepted)) return 'match';
  if (covering.some(m => m.enabled)) return 'excepted';
  return 'disabled';
};

// Splits text at every match boundary: [{ text, kind: plain|match|excepted|disabled, ruleIds }].
export const highlightSegments = (text, matches) => {
  if (!text) return [];
  const cuts = [...new Set([0, text.length, ...matches.flatMap(m => [m.start, m.end])])].sort(
    (a, b) => a - b
  );
  const segments = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const [start, end] = [cuts[i], cuts[i + 1]];
    const covering = matches.filter(m => m.start <= start && end <= m.end);
    segments.push({
      text: text.slice(start, end),
      kind: covering.length ? kindOf(covering) : 'plain',
      ruleIds: [...new Set(covering.map(m => m.ruleId))],
    });
  }
  return segments;
};
