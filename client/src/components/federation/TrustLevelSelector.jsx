import { useState, useEffect, useRef } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import StatusBadge from './StatusBadge';

const TRUST_OPTIONS = ['unknown', 'seen', 'verified', 'trusted'];

const TrustLevelSelector = ({ serverId, currentLevel, onChange }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const [pos, setPos] = useState({ top: 0, left: 0 });

  useEffect(() => {
    if (!open) return;
    const handleClick = e => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [open]);

  const handleToggle = () => {
    if (!open && ref.current) {
      const rect = ref.current.getBoundingClientRect();
      const dropdownHeight = TRUST_OPTIONS.length * 32 + 8; // approx height
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUpward = spaceBelow < dropdownHeight + 8;
      setPos({
        top: openUpward ? rect.top - dropdownHeight - 4 : rect.bottom + 4,
        left: rect.left,
      });
    }
    setOpen(!open);
  };

  return (
    <div ref={ref}>
      <button onClick={handleToggle} className="flex items-center gap-1 cursor-pointer">
        <StatusBadge status={currentLevel} />
        <ChevronDown className="w-3 h-3 text-void-fg-muted" />
      </button>
      {open && (
        <div
          className="fixed z-50 py-1 border border-[var(--color-border)] rounded-lg shadow-lg min-w-[120px]"
          style={{ top: pos.top, left: pos.left, backgroundColor: 'var(--color-surface-solid)' }}
        >
          {TRUST_OPTIONS.map(level => (
            <button
              key={level}
              onClick={() => {
                onChange(serverId, level);
                setOpen(false);
              }}
              className={`w-full px-3 py-1.5 text-left text-xs hover:bg-[var(--color-border)] flex items-center gap-2 ${
                level === currentLevel
                  ? 'text-[var(--color-primary)]'
                  : 'text-[var(--color-text-primary)]'
              }`}
            >
              <StatusBadge status={level} />
              {level === currentLevel && <Check className="w-3 h-3 ml-auto" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export default TrustLevelSelector;
