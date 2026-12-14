import { provenanceBadges } from './memoryView';

/**
 * Why a search found a memory: one badge per signal (vector, text, graph) with its rank and score, plus the
 * fused score. Used by the Memories search results and the chat Debug Info.
 */
export default function ProvenanceBadges({ provenance, className = '' }) {
  const badges = provenanceBadges(provenance);
  if (!badges.length) return null;
  return (
    <div
      className={`flex flex-wrap items-center gap-1 text-[10px] ${className}`}
      data-testid="memory-provenance"
    >
      {badges.map(b => (
        <span key={b.key} title={b.title} className={`px-1.5 py-0.5 rounded border ${b.className}`}>
          {b.label}
        </span>
      ))}
      <span className="text-text-tertiary">fused {provenance.fusedScore?.toFixed(4)}</span>
    </div>
  );
}
