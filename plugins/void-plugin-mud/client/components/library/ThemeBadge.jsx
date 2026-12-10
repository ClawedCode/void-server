const TONES = ['badge-success', 'badge-warning', 'badge-secondary', 'badge-danger', 'badge-green', 'badge-yellow'];

// Stable tone per theme id so the same theme always looks the same
const toneFor = theme => {
  if (theme === 'any') return 'badge-info';
  const hash = [...theme].reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
  return TONES[hash % TONES.length];
};

export default function ThemeBadge({ theme }) {
  const id = theme || 'any';
  return <span className={`badge ${toneFor(id)}`}>{id}</span>;
}
