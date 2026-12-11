import { useState } from 'react';
import toast from 'react-hot-toast';
import { Copy, Check } from 'lucide-react';
import { truncateKey } from './walletUtils';

// Copy Button Component
export const CopyButton = ({ text, size = 'sm' }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async e => {
    e.stopPropagation();
    await navigator.clipboard.writeText(text);
    setCopied(true);
    toast.success('Copied to clipboard');
    setTimeout(() => setCopied(false), 2000);
  };

  const iconSize = size === 'sm' ? 'w-3 h-3' : 'w-4 h-4';

  return (
    <button
      onClick={handleCopy}
      className="p-1.5 hover:bg-[var(--color-primary)]/10 rounded text-[var(--color-text-secondary)] hover:text-[var(--color-primary)] transition-colors"
      title="Copy to clipboard"
    >
      {copied ? <Check className={`${iconSize} text-success`} /> : <Copy className={iconSize} />}
    </button>
  );
};

// Copyable Key Component - shows truncated key with copy button
export const CopyableKey = ({ value, truncate = true, first = 8, last = 6, className = '' }) => (
  <div className={`inline-flex items-center gap-1 font-mono text-sm ${className}`}>
    <span className="text-[var(--color-text-secondary)]">
      {truncate ? truncateKey(value, first, last) : value}
    </span>
    <CopyButton text={value} />
  </div>
);
