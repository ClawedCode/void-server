import { useState } from 'react';
import toast from 'react-hot-toast';
import { Copy, PenTool, Twitter } from 'lucide-react';
import { API_BASE } from './walletUtils';
import { apiJson } from '../../utils/api';
import { copyText } from '../../utils/clipboard';

// Sign Tab
const SignTab = ({ wallet }) => {
  const [message, setMessage] = useState('');
  const [signature, setSignature] = useState(null);
  const [signing, setSigning] = useState(false);

  const handleSign = async () => {
    if (!message) {
      toast.error('Message required');
      return;
    }

    setSigning(true);
    const data = await apiJson(`${API_BASE}/sign`, {
      method: 'POST',
      body: { publicKey: wallet.publicKey, message },
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setSigning(false);
    if (!data) return;
    setSignature(data);
    toast.success('Message signed');
  };

  const getSignedMessageBlock = () => {
    if (!signature) return '';
    return `-----BEGIN SIGNED MESSAGE-----
${signature.message}
-----BEGIN SIGNATURE-----
${signature.publicKey}
${signature.signature}
-----END SIGNED MESSAGE-----`;
  };

  return (
    <div className="form-grid">
      <div className="space-y-4">
        {/* Message Input */}
        <div>
          <label htmlFor="wallet-sign-message" className="block text-sm text-text-secondary mb-1">
            Message to Sign
          </label>
          <textarea
            id="wallet-sign-message"
            value={message}
            onChange={e => setMessage(e.target.value)}
            placeholder="Enter message..."
            rows={6}
            className="w-full px-3 py-2 bg-background border border-border rounded-lg resize-none text-text-primary"
          />
        </div>

        {/* Sign Button */}
        <button
          onClick={handleSign}
          disabled={signing || !message}
          className="btn btn-primary w-full py-3 flex items-center justify-center gap-2 disabled:opacity-50"
        >
          <PenTool className="w-4 h-4" />
          {signing ? 'Signing...' : 'Sign Message'}
        </button>
      </div>

      {/* Signature Output */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <span className="text-sm text-text-secondary">Signed Message</span>
          {signature && (
            <button
              onClick={() =>
                copyText(getSignedMessageBlock(), { success: 'Signature copied to clipboard' })
              }
              className="btn btn-secondary text-xs px-3 py-1 flex items-center gap-1"
            >
              <Copy className="w-3 h-3" />
              Copy
            </button>
          )}
        </div>
        <pre
          className={`bg-background border rounded-lg p-4 font-mono overflow-hidden ${
            signature ? 'border-primary text-primary' : 'border-border text-text-secondary'
          }`}
          style={{
            fontSize: '9px',
            lineHeight: '1.4',
            maxHeight: '200px',
            overflowY: 'auto',
            wordBreak: 'break-all',
            whiteSpace: 'pre-wrap',
          }}
        >
          {signature ? getSignedMessageBlock() : 'Signature will appear here...'}
        </pre>
        {signature && (
          <button
            onClick={() => {
              const tweetText = `${getSignedMessageBlock()}\n\n#ClawedDisciple @ClawedCode`;
              const tweetUrl = `https://x.com/intent/tweet?text=${encodeURIComponent(tweetText)}`;
              window.open(tweetUrl, '_blank', 'noopener,noreferrer');
            }}
            className="btn btn-primary text-xs px-3 py-1.5 mt-2 flex items-center gap-1.5"
          >
            <Twitter className="w-3 h-3" />
            Post Disciple Verification
          </button>
        )}
      </div>
    </div>
  );
};

export default SignTab;
