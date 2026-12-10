import React, { useEffect, useState } from 'react';

const DEFAULT_BOOT_LINES = ['> VOID WALKTHROUGH', '> Loading scenario...', '> READY'];
const LINE_MS = 650;
const HOLD_MS = 700;

// Terminal-style boot sequence shown over the stream before the run starts.
const BootOverlay = ({ lines, onDone }) => {
  const bootLines = lines?.length ? lines : DEFAULT_BOOT_LINES;
  const [shown, setShown] = useState(0);

  useEffect(() => {
    if (shown >= bootLines.length) {
      const hold = setTimeout(onDone, HOLD_MS);
      return () => clearTimeout(hold);
    }
    const next = setTimeout(() => setShown(shown + 1), LINE_MS);
    return () => clearTimeout(next);
  }, [shown, bootLines.length, onDone]);

  return (
    <div
      data-testid="boot-overlay"
      className="absolute inset-0 z-20 flex items-center justify-center bg-[var(--color-background)]"
    >
      <pre className="font-mono text-xl text-[var(--color-primary)] leading-relaxed min-w-[24rem]">
        {bootLines.slice(0, shown).join('\n')}
        <span className="animate-pulse">_</span>
      </pre>
    </div>
  );
};

export default BootOverlay;
