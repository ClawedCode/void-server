import { useEffect, useRef, useState } from 'react';
import { Copy, Check } from 'lucide-react';
import { copyText } from '../../utils/clipboard';

// Icon button that copies `text`, toasts the result and shows a check for two seconds.
const CopyButton = ({
  text,
  size = 'sm',
  label = 'Copy to clipboard',
  success,
  className = '',
  testId,
}) => {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const handleCopy = async e => {
    e.stopPropagation();
    if (!(await copyText(text, { success }))) return;
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2000);
  };

  const iconSize = size === 'sm' ? 'w-3 h-3' : 'w-4 h-4';

  return (
    <button
      type="button"
      onClick={handleCopy}
      className={`p-1.5 hover:bg-primary/10 rounded text-text-secondary hover:text-primary transition-colors ${className}`}
      title={label}
      aria-label={label}
      data-testid={testId}
    >
      {copied ? <Check className={`${iconSize} text-success`} /> : <Copy className={iconSize} />}
    </button>
  );
};

export default CopyButton;
