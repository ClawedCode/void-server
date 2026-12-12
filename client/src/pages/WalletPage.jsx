import { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import {
  Wallet,
  Plus,
  Trash2,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  Eye,
  Settings,
} from 'lucide-react';
import { API_BASE, truncateKey } from '../components/wallet/walletUtils';
import { CopyableKey } from '../components/wallet/CopyableKey';
import OverviewTab from '../components/wallet/OverviewTab';
import SendTab from '../components/wallet/SendTab';
import SignTab from '../components/wallet/SignTab';
import CreateWalletModal from '../components/wallet/CreateWalletModal';
import DeriveMoreModal from '../components/wallet/DeriveMoreModal';
import BuyTokenModal from '../components/wallet/BuyTokenModal';
import SettingsModal from '../components/wallet/SettingsModal';
import SeedModal from '../components/wallet/SeedModal';
import { confirm, LoadError, Tabs, Spinner } from '../components/ui';
import { apiJson } from '../utils/api';

const WALLET_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'send', label: 'Send' },
  { id: 'sign', label: 'Sign' },
];

const WalletPage = () => {
  const [groups, setGroups] = useState([]);
  const [selectedGroup, setSelectedGroup] = useState(null);
  const [selectedWallet, setSelectedWallet] = useState(null);
  const [walletDetails, setWalletDetails] = useState(null);
  const [activeTab, setActiveTab] = useState('overview');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState({});

  // Modal states
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showDeriveModal, setShowDeriveModal] = useState(false);
  const [showSeedModal, setShowSeedModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [buyToken, setBuyToken] = useState(null); // { mint, symbol, name }

  // Load wallet groups; resolves to whether they loaded
  const loadGroups = useCallback(async () => {
    const data = await apiJson(`${API_BASE}/groups`).catch(err => {
      setLoadError(err);
      return null;
    });
    if (data) {
      setLoadError(null);
      setGroups(data.groups);
      // Auto-expand all groups
      const expanded = {};
      data.groups.forEach(g => {
        expanded[g.id] = true;
      });
      setExpandedGroups(expanded);
    }
    setLoading(false);
    return Boolean(data);
  }, []);

  // Load wallet details
  const loadWalletDetails = useCallback(async walletId => {
    await apiJson(`${API_BASE}/${walletId}`).then(
      data => setWalletDetails(data.wallet),
      err => toast.error(`Wallet details: ${err.message}`)
    );
  }, []);

  useEffect(() => {
    loadGroups();
  }, [loadGroups]);

  useEffect(() => {
    if (selectedWallet) {
      loadWalletDetails(selectedWallet.id);
    } else {
      setWalletDetails(null);
    }
  }, [selectedWallet, loadWalletDetails]);

  // Handlers
  const handleRefresh = async () => {
    setRefreshing(true);
    const ok = await loadGroups();
    if (selectedWallet) {
      await loadWalletDetails(selectedWallet.id);
    }
    setRefreshing(false);
    if (ok) toast.success('Wallets refreshed');
  };

  const handleSelectWallet = (wallet, group) => {
    setSelectedGroup(group);
    setSelectedWallet(wallet);
    setActiveTab('overview');
  };

  const handleDeleteWallet = async (walletId, walletName, e) => {
    e.stopPropagation();
    const ok = await confirm({
      title: 'Remove Address',
      body: `Are you sure you want to stop tracking "${walletName}"? You can re-import it later using your seed phrase.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (ok) deleteEntry('wallet', walletId);
  };

  const handleDeleteGroup = async (groupId, groupName, e) => {
    e.stopPropagation();
    const ok = await confirm({
      title: 'Delete Wallet Group',
      body: `Are you sure you want to delete "${groupName}" and all its addresses? This action cannot be undone.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (ok) deleteEntry('group', groupId);
  };

  const deleteEntry = async (type, id) => {
    const deleted = await apiJson(`${API_BASE}/${id}`, {
      method: 'DELETE',
      requireSuccess: true,
    }).catch(err => {
      toast.error(err.message);
      return null;
    });

    if (deleted) {
      toast.success(type === 'wallet' ? 'Address removed' : 'Wallet deleted');

      if (type === 'wallet') {
        // Compute updated groups
        const updatedGroups = groups
          .map(group => ({
            ...group,
            addresses: group.addresses.filter(addr => addr.id !== id),
          }))
          .filter(group => group.addresses.length > 0);

        // Update groups state
        setGroups(updatedGroups);

        // Clear selection if the group was removed (became empty) or wallet was deleted
        const groupStillExists =
          selectedGroup && updatedGroups.find(g => g.id === selectedGroup.id);
        if (!groupStillExists && selectedGroup) {
          setSelectedGroup(null);
          setSelectedWallet(null);
          setWalletDetails(null);
        } else if (selectedWallet?.id === id) {
          setSelectedWallet(null);
          setWalletDetails(null);
        }
      } else if (type === 'group') {
        // Update groups state
        setGroups(groups.filter(group => group.id !== id));

        // Clear selection if deleted group was selected
        if (selectedGroup?.id === id) {
          setSelectedGroup(null);
          setSelectedWallet(null);
          setWalletDetails(null);
        }
      }
    }
  };

  const toggleGroup = groupId => {
    setExpandedGroups(prev => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  return (
    <div className="max-w-7xl mx-auto">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
        <div className="flex items-center gap-3">
          <Wallet className="w-6 h-6 sm:w-8 sm:h-8 text-primary flex-shrink-0" />
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-text-primary">Wallet Manager</h1>
            <p className="text-xs sm:text-sm text-text-secondary">Manage your Crypto wallets</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowSettingsModal(true)}
            className="btn btn-secondary flex items-center gap-2 text-sm"
            title="Settings"
          >
            <Settings className="w-4 h-4" />
            <span className="hide-mobile-text">Settings</span>
          </button>
          <button
            onClick={handleRefresh}
            disabled={refreshing}
            className="btn btn-secondary flex items-center gap-2 text-sm"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            <span className="hide-mobile-text">Refresh</span>
          </button>
          <button
            onClick={() => setShowCreateModal(true)}
            className="btn btn-primary flex items-center gap-2 text-sm whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Import
          </button>
        </div>
      </div>

      {/* Loading State */}
      {loading ? (
        <div className="card text-center py-12">
          <Spinner size={32} inline className="mb-4 text-text-secondary" />
          <p className="text-text-secondary">Loading wallets...</p>
        </div>
      ) : loadError ? (
        <div className="card">
          <LoadError title="Could not load wallets" error={loadError} onRetry={loadGroups} />
        </div>
      ) : (
        <div className="wallet-grid">
          {/* Left Column - Wallet Groups */}
          <div>
            <div className="card">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-lg font-semibold text-text-primary flex items-center gap-2">
                  <Wallet className="w-5 h-5 text-primary" />
                  Wallets
                </h2>
                <span className="text-sm text-text-secondary">
                  {groups.length} group{groups.length !== 1 ? 's' : ''}
                </span>
              </div>

              {groups.length === 0 ? (
                <div className="text-center py-8">
                  <Wallet className="w-12 h-12 mx-auto mb-4 text-text-secondary opacity-50" />
                  <p className="text-text-secondary mb-3">No wallets yet</p>
                  <button
                    onClick={() => setShowCreateModal(true)}
                    className="text-primary hover:underline text-sm"
                  >
                    Import your first wallet
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  {groups.map(group => (
                    <div
                      key={group.id}
                      className="border border-border rounded-lg overflow-hidden hover:border-primary transition-colors"
                    >
                      {/* Group Header */}
                      <button
                        onClick={() => toggleGroup(group.id)}
                        className={`w-full px-3 py-3 flex items-center justify-between transition-colors ${
                          selectedGroup?.id === group.id ? 'bg-primary/10' : 'hover:bg-surface'
                        }`}
                      >
                        <span className="font-medium truncate flex items-center gap-2 text-text-primary">
                          <Wallet className="w-4 h-4 text-primary flex-shrink-0" />
                          <span className="truncate">{group.name}</span>
                        </span>
                        <div className="flex items-center gap-2 flex-shrink-0">
                          <span className="text-xs text-text-secondary">
                            {group.addresses.length}
                          </span>
                          {expandedGroups[group.id] ? (
                            <ChevronDown className="w-4 h-4 text-text-secondary" />
                          ) : (
                            <ChevronRight className="w-4 h-4 text-text-secondary" />
                          )}
                        </div>
                      </button>

                      {/* Expanded Content */}
                      {expandedGroups[group.id] && (
                        <div className="border-t border-border">
                          {/* Action Buttons - Top */}
                          <div className="flex border-b border-border">
                            {group.hasSeed && (
                              <>
                                <button
                                  onClick={e => {
                                    e.stopPropagation();
                                    setSelectedGroup(group);
                                    setShowDeriveModal(true);
                                  }}
                                  className="flex-1 px-2 sm:px-3 py-2 text-sm flex items-center justify-center gap-1.5 text-primary hover:bg-primary/10 transition-colors"
                                  title="Add Address"
                                >
                                  <Plus className="w-4 h-4" />
                                  <span className="hidden sm:inline">Add</span>
                                </button>
                                <button
                                  onClick={e => {
                                    e.stopPropagation();
                                    setSelectedGroup(group);
                                    setShowSeedModal(true);
                                  }}
                                  className="flex-1 px-2 sm:px-3 py-2 text-sm flex items-center justify-center gap-1.5 border-l border-border text-text-secondary hover:bg-surface-raised transition-colors"
                                  title="View Seed"
                                >
                                  <Eye className="w-4 h-4" />
                                  <span className="hidden sm:inline">Seed</span>
                                </button>
                              </>
                            )}
                            <button
                              onClick={e => handleDeleteGroup(group.id, group.name, e)}
                              className={`${group.hasSeed ? 'border-l border-border' : ''} flex-1 px-2 sm:px-3 py-2 text-sm flex items-center justify-center gap-1.5 text-error hover:bg-error/10 transition-colors`}
                              title="Delete Wallet"
                            >
                              <Trash2 className="w-4 h-4" />
                              <span className="hidden sm:inline">Delete</span>
                            </button>
                          </div>

                          {/* Addresses */}
                          {group.addresses.map(addr => (
                            <div
                              key={addr.id}
                              onClick={() => handleSelectWallet(addr, group)}
                              className={`px-3 py-2 cursor-pointer flex items-center gap-3 border-b border-border last:border-b-0 transition-colors ${
                                selectedWallet?.id === addr.id
                                  ? 'bg-primary/20'
                                  : 'hover:bg-surface'
                              }`}
                            >
                              {/* Selection indicator */}
                              <div
                                className={`w-2 h-2 rounded-full flex-shrink-0 ${
                                  selectedWallet?.id === addr.id ? 'bg-primary' : 'bg-border'
                                }`}
                              />
                              <div className="min-w-0 flex-1">
                                <div className="text-sm truncate font-medium text-text-primary">
                                  {addr.label}
                                </div>
                                <div className="text-xs text-text-secondary font-mono">
                                  {truncateKey(addr.publicKey, 6, 4)}
                                </div>
                              </div>
                              <div className="text-right flex-shrink-0">
                                <div className="text-sm font-mono text-primary">
                                  {addr.balance?.toFixed(4) || '0'} SOL
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right Column - Wallet Details */}
          <div>
            {selectedWallet && walletDetails ? (
              <div className="card">
                {/* Wallet Header */}
                <div className="flex items-start justify-between gap-2 mb-6">
                  <div className="min-w-0 flex-1">
                    <h2 className="text-xl sm:text-2xl font-bold text-text-primary mb-2">
                      {walletDetails.label}
                    </h2>
                    <CopyableKey value={walletDetails.publicKey} first={8} last={6} />
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <button
                      onClick={() => loadWalletDetails(selectedWallet.id)}
                      className="btn btn-secondary p-2"
                      title="Refresh"
                    >
                      <RefreshCw className="w-4 h-4" />
                    </button>
                    <button
                      onClick={e =>
                        handleDeleteWallet(
                          selectedWallet.id,
                          walletDetails?.label || 'this address',
                          e
                        )
                      }
                      className="btn btn-secondary p-2 text-error hover:bg-error/10"
                      title="Stop tracking this address"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Tabs */}
                <Tabs
                  tabs={WALLET_TABS}
                  value={activeTab}
                  onChange={setActiveTab}
                  label="Wallet actions"
                  className="mb-6"
                />

                {/* Tab Content */}
                {activeTab === 'overview' && (
                  <OverviewTab wallet={walletDetails} onBuyToken={setBuyToken} />
                )}
                {activeTab === 'send' && (
                  <SendTab
                    wallet={walletDetails}
                    onSuccess={() => loadWalletDetails(selectedWallet.id)}
                  />
                )}
                {activeTab === 'sign' && <SignTab wallet={walletDetails} />}
              </div>
            ) : (
              <div className="card text-center py-16">
                <Wallet className="w-16 h-16 mx-auto mb-4 text-text-secondary opacity-50" />
                <p className="text-lg text-text-primary mb-2">Select a wallet to view details</p>
                <p className="text-sm text-text-secondary">Or import a new wallet to get started</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Create Wallet Modal */}
      {showCreateModal && (
        <CreateWalletModal
          onClose={() => setShowCreateModal(false)}
          onSuccess={() => {
            setShowCreateModal(false);
            loadGroups();
          }}
        />
      )}

      {/* Derive More Addresses Modal */}
      {showDeriveModal && selectedGroup && (
        <DeriveMoreModal
          group={selectedGroup}
          onClose={() => setShowDeriveModal(false)}
          onSuccess={() => {
            setShowDeriveModal(false);
            loadGroups();
          }}
        />
      )}

      {/* Seed Phrase Modal */}
      {showSeedModal && selectedGroup && (
        <SeedModal group={selectedGroup} onClose={() => setShowSeedModal(false)} />
      )}

      {/* Buy Token Modal */}
      {buyToken && selectedWallet && (
        <BuyTokenModal
          wallet={selectedWallet}
          walletDetails={walletDetails}
          token={buyToken}
          onClose={() => setBuyToken(null)}
          onSuccess={() => {
            setBuyToken(null);
            loadWalletDetails(selectedWallet.id);
          }}
        />
      )}

      {/* Settings Modal */}
      {showSettingsModal && (
        <SettingsModal
          onClose={() => setShowSettingsModal(false)}
          onSuccess={() => {
            setShowSettingsModal(false);
            toast.success('Settings saved. Refresh to apply changes.');
          }}
        />
      )}
    </div>
  );
};

export default WalletPage;
