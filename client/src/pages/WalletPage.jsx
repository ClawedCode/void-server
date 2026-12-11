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

const WalletPage = () => {
  const [groups, setGroups] = useState([]);
  const [selectedGroup, setSelectedGroup] = useState(null);
  const [selectedWallet, setSelectedWallet] = useState(null);
  const [walletDetails, setWalletDetails] = useState(null);
  const [activeTab, setActiveTab] = useState('overview');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState({});

  // Modal states
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showDeriveModal, setShowDeriveModal] = useState(false);
  const [showSeedModal, setShowSeedModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [buyToken, setBuyToken] = useState(null); // { mint, symbol, name }

  // Delete confirmation state: { type: 'wallet' | 'group', id: string, name: string }
  const [deleteConfirmation, setDeleteConfirmation] = useState(null);

  // Load wallet groups
  const loadGroups = useCallback(async () => {
    const res = await fetch(`${API_BASE}/groups`);
    const data = await res.json();
    if (data.success) {
      setGroups(data.groups);
      // Auto-expand all groups
      const expanded = {};
      data.groups.forEach(g => {
        expanded[g.id] = true;
      });
      setExpandedGroups(expanded);
    }
    setLoading(false);
  }, []);

  // Load wallet details
  const loadWalletDetails = useCallback(async walletId => {
    const res = await fetch(`${API_BASE}/${walletId}`);
    const data = await res.json();
    if (data.success) {
      setWalletDetails(data.wallet);
    }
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
    await loadGroups();
    if (selectedWallet) {
      await loadWalletDetails(selectedWallet.id);
    }
    setRefreshing(false);
    toast.success('Wallets refreshed');
  };

  const handleSelectWallet = (wallet, group) => {
    setSelectedGroup(group);
    setSelectedWallet(wallet);
    setActiveTab('overview');
  };

  const handleDeleteWallet = (walletId, walletName, e) => {
    e.stopPropagation();
    setDeleteConfirmation({ type: 'wallet', id: walletId, name: walletName });
  };

  const handleDeleteGroup = (groupId, groupName, e) => {
    e.stopPropagation();
    setDeleteConfirmation({ type: 'group', id: groupId, name: groupName });
  };

  const confirmDelete = async () => {
    if (!deleteConfirmation) return;

    const { type, id } = deleteConfirmation;
    const res = await fetch(`${API_BASE}/${id}`, { method: 'DELETE' });
    const data = await res.json();

    if (data.success) {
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
    } else {
      toast.error(data.error);
    }
    setDeleteConfirmation(null);
  };

  const toggleGroup = groupId => {
    setExpandedGroups(prev => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  return (
    <div className="max-w-7xl mx-auto">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
        <div className="flex items-center gap-3">
          <Wallet className="w-6 h-6 sm:w-8 sm:h-8 text-[var(--color-primary)] flex-shrink-0" />
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-[var(--color-text-primary)]">
              Wallet Manager
            </h1>
            <p className="text-xs sm:text-sm text-[var(--color-text-secondary)]">
              Manage your Crypto wallets
            </p>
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
          <RefreshCw className="w-8 h-8 mx-auto mb-4 text-[var(--color-text-secondary)] animate-spin" />
          <p className="text-[var(--color-text-secondary)]">Loading wallets...</p>
        </div>
      ) : (
        <div className="wallet-grid">
          {/* Left Column - Wallet Groups */}
          <div>
            <div className="card">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-lg font-semibold text-[var(--color-text-primary)] flex items-center gap-2">
                  <Wallet className="w-5 h-5 text-[var(--color-primary)]" />
                  Wallets
                </h2>
                <span className="text-sm text-[var(--color-text-secondary)]">
                  {groups.length} group{groups.length !== 1 ? 's' : ''}
                </span>
              </div>

              {groups.length === 0 ? (
                <div className="text-center py-8">
                  <Wallet className="w-12 h-12 mx-auto mb-4 text-[var(--color-text-secondary)] opacity-50" />
                  <p className="text-[var(--color-text-secondary)] mb-3">No wallets yet</p>
                  <button
                    onClick={() => setShowCreateModal(true)}
                    className="text-[var(--color-primary)] hover:underline text-sm"
                  >
                    Import your first wallet
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  {groups.map(group => (
                    <div
                      key={group.id}
                      className="border border-[var(--color-border)] rounded-lg overflow-hidden hover:border-[var(--color-primary)] transition-colors"
                    >
                      {/* Group Header */}
                      <button
                        onClick={() => toggleGroup(group.id)}
                        className={`w-full px-3 py-3 flex items-center justify-between transition-colors ${
                          selectedGroup?.id === group.id
                            ? 'bg-[var(--color-primary)]/10'
                            : 'hover:bg-[var(--color-surface)]'
                        }`}
                      >
                        <span className="font-medium truncate flex items-center gap-2 text-[var(--color-text-primary)]">
                          <Wallet className="w-4 h-4 text-[var(--color-primary)] flex-shrink-0" />
                          <span className="truncate">{group.name}</span>
                        </span>
                        <div className="flex items-center gap-2 flex-shrink-0">
                          <span className="text-xs text-[var(--color-text-secondary)]">
                            {group.addresses.length}
                          </span>
                          {expandedGroups[group.id] ? (
                            <ChevronDown className="w-4 h-4 text-[var(--color-text-secondary)]" />
                          ) : (
                            <ChevronRight className="w-4 h-4 text-[var(--color-text-secondary)]" />
                          )}
                        </div>
                      </button>

                      {/* Expanded Content */}
                      {expandedGroups[group.id] && (
                        <div className="border-t border-[var(--color-border)]">
                          {/* Action Buttons - Top */}
                          <div className="flex border-b border-[var(--color-border)]">
                            {group.hasSeed && (
                              <>
                                <button
                                  onClick={e => {
                                    e.stopPropagation();
                                    setSelectedGroup(group);
                                    setShowDeriveModal(true);
                                  }}
                                  className="flex-1 px-2 sm:px-3 py-2 text-sm flex items-center justify-center gap-1.5 text-[var(--color-primary)] hover:bg-[var(--color-primary)]/10 transition-colors"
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
                                  className="flex-1 px-2 sm:px-3 py-2 text-sm flex items-center justify-center gap-1.5 border-l border-[var(--color-border)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] transition-colors"
                                  title="View Seed"
                                >
                                  <Eye className="w-4 h-4" />
                                  <span className="hidden sm:inline">Seed</span>
                                </button>
                              </>
                            )}
                            <button
                              onClick={e => handleDeleteGroup(group.id, group.name, e)}
                              className={`${group.hasSeed ? 'border-l border-[var(--color-border)]' : ''} flex-1 px-2 sm:px-3 py-2 text-sm flex items-center justify-center gap-1.5 text-error hover:bg-error/10 transition-colors`}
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
                              className={`px-3 py-2 cursor-pointer flex items-center gap-3 border-b border-[var(--color-border)] last:border-b-0 transition-colors ${
                                selectedWallet?.id === addr.id
                                  ? 'bg-[var(--color-primary)]/20'
                                  : 'hover:bg-[var(--color-surface)]'
                              }`}
                            >
                              {/* Selection indicator */}
                              <div
                                className={`w-2 h-2 rounded-full flex-shrink-0 ${
                                  selectedWallet?.id === addr.id
                                    ? 'bg-[var(--color-primary)]'
                                    : 'bg-[var(--color-border)]'
                                }`}
                              />
                              <div className="min-w-0 flex-1">
                                <div className="text-sm truncate font-medium text-[var(--color-text-primary)]">
                                  {addr.label}
                                </div>
                                <div className="text-xs text-[var(--color-text-secondary)] font-mono">
                                  {truncateKey(addr.publicKey, 6, 4)}
                                </div>
                              </div>
                              <div className="text-right flex-shrink-0">
                                <div className="text-sm font-mono text-[var(--color-primary)]">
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
                    <h2 className="text-xl sm:text-2xl font-bold text-[var(--color-text-primary)] mb-2">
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
                <div className="flex gap-1 mb-6 border-b border-[var(--color-border)]">
                  {['overview', 'send', 'sign'].map(tab => (
                    <button
                      key={tab}
                      onClick={() => setActiveTab(tab)}
                      className={`px-4 py-3 text-sm capitalize font-medium transition-colors ${
                        activeTab === tab
                          ? 'border-b-2 border-[var(--color-primary)] text-[var(--color-primary)]'
                          : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
                      }`}
                    >
                      {tab}
                    </button>
                  ))}
                </div>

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
                <Wallet className="w-16 h-16 mx-auto mb-4 text-[var(--color-text-secondary)] opacity-50" />
                <p className="text-lg text-[var(--color-text-primary)] mb-2">
                  Select a wallet to view details
                </p>
                <p className="text-sm text-[var(--color-text-secondary)]">
                  Or import a new wallet to get started
                </p>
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

      {/* Delete Confirmation Modal */}
      {deleteConfirmation && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-xl p-6 max-w-md w-full shadow-xl">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-full bg-error/20 flex items-center justify-center flex-shrink-0">
                <Trash2 className="w-5 h-5 text-error" />
              </div>
              <h3 className="text-lg font-semibold text-[var(--color-text-primary)]">
                {deleteConfirmation.type === 'wallet' ? 'Remove Address' : 'Delete Wallet Group'}
              </h3>
            </div>
            <p className="text-[var(--color-text-secondary)] mb-6">
              {deleteConfirmation.type === 'wallet'
                ? `Are you sure you want to stop tracking "${deleteConfirmation.name}"? You can re-import it later using your seed phrase.`
                : `Are you sure you want to delete "${deleteConfirmation.name}" and all its addresses? This action cannot be undone.`}
            </p>
            <div className="flex gap-3 justify-end">
              <button
                onClick={() => setDeleteConfirmation(null)}
                className="btn btn-secondary px-4 py-2"
              >
                Cancel
              </button>
              <button
                onClick={confirmDelete}
                className="btn px-4 py-2 bg-error hover:bg-error/85 text-white"
              >
                {deleteConfirmation.type === 'wallet' ? 'Remove' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default WalletPage;
