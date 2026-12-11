import { ExternalLink, ShoppingCart } from 'lucide-react';
import { CopyableKey } from './CopyableKey';

// Overview Tab
const OverviewTab = ({ wallet, onBuyToken }) => (
  <div className="space-y-6">
    {/* Balance Cards Grid */}
    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
      {/* SOL Balance */}
      <div className="bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg p-4">
        <div className="flex items-center gap-2 mb-2">
          <span className="text-2xl">◎</span>
          <span className="text-sm text-[var(--color-text-secondary)]">SOL Balance</span>
        </div>
        <div className="text-3xl font-bold text-[var(--color-primary)]">
          {wallet.balance?.toFixed(4) || '0'}
        </div>
      </div>

      {/* Token Count */}
      <div className="bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg p-4">
        <div className="text-sm text-[var(--color-text-secondary)] mb-2">Tokens</div>
        <div className="text-3xl font-bold text-[var(--color-text-primary)]">
          {wallet.tokens?.length || 0}
        </div>
      </div>

      {/* Wallet Info */}
      <div className="bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg p-4">
        <div className="text-sm text-[var(--color-text-secondary)] mb-2">Derivation</div>
        <div className="text-sm font-mono text-[var(--color-text-primary)] truncate">
          {wallet.derivationPath}
        </div>
        <div className="text-xs text-[var(--color-text-secondary)] mt-1">
          Account #{wallet.accountIndex}
        </div>
      </div>
    </div>

    {/* Token Balances */}
    <div>
      <h3 className="text-lg font-semibold mb-3 text-[var(--color-text-primary)]">
        Token Balances
      </h3>
      {wallet.tokens?.length > 0 ? (
        <div className="space-y-2">
          {wallet.tokens.map(token => (
            <div
              key={token.mint}
              className="bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg p-4 flex items-center justify-between gap-4"
            >
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div
                  className="rounded-full flex-shrink-0 overflow-hidden"
                  style={{ width: '40px', height: '40px', minWidth: '40px', minHeight: '40px' }}
                >
                  {token.logoURI ? (
                    <>
                      <img
                        src={token.logoURI}
                        alt={token.symbol}
                        className="w-full h-full object-cover rounded-full"
                        style={{ width: '40px', height: '40px' }}
                        onError={e => {
                          e.target.style.display = 'none';
                          e.target.nextSibling && (e.target.nextSibling.style.display = 'flex');
                        }}
                      />
                      <div
                        className="w-full h-full rounded-full bg-[var(--color-primary)]/20 items-center justify-center text-[var(--color-primary)] font-bold"
                        style={{ display: 'none', width: '40px', height: '40px' }}
                      >
                        {token.symbol?.slice(0, 2) || '??'}
                      </div>
                    </>
                  ) : (
                    <div className="w-full h-full rounded-full bg-[var(--color-primary)]/20 flex items-center justify-center text-[var(--color-primary)] font-bold">
                      {token.symbol?.slice(0, 2) || '??'}
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-[var(--color-text-primary)] flex items-center gap-2 flex-wrap">
                    <span>
                      {token.balance.toLocaleString()} {token.symbol}
                    </span>
                    {token.isKnown && (
                      <span className="text-xs px-2 py-0.5 rounded bg-info/20 text-info border border-info/30">
                        community
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-[var(--color-text-secondary)]">{token.name}</div>
                  <CopyableKey value={token.mint} first={8} last={6} />
                </div>
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                {token.isKnown && (
                  <button
                    onClick={() =>
                      onBuyToken({ mint: token.mint, symbol: token.symbol, name: token.name })
                    }
                    className="px-3 py-1.5 bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] text-black font-medium rounded-lg flex items-center gap-1.5 text-sm transition-colors"
                    title={`Buy ${token.symbol}`}
                  >
                    <ShoppingCart className="w-3.5 h-3.5" />
                    Buy
                  </button>
                )}
                <a
                  href={`https://solscan.io/token/${token.mint}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-2 hover:bg-[var(--color-surface)] rounded text-[var(--color-text-secondary)] hover:text-[var(--color-primary)] transition-colors"
                  title="View on Solscan"
                >
                  <ExternalLink className="w-4 h-4" />
                </a>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="text-[var(--color-text-secondary)] text-sm bg-[var(--color-background)] border border-[var(--color-border)] rounded-lg p-4">
          No known tokens found
        </div>
      )}
    </div>
  </div>
);

export default OverviewTab;
