import { CopyButton } from '../ui';
import { truncateKey } from './walletUtils';

// Copyable Key Component - shows truncated key with copy button
export const CopyableKey = ({ value, truncate = true, first = 8, last = 6, className = '' }) => (
  <div className={`inline-flex items-center gap-1 font-mono text-sm ${className}`}>
    <span className="text-text-secondary">
      {truncate ? truncateKey(value, first, last) : value}
    </span>
    <CopyButton text={value} />
  </div>
);
