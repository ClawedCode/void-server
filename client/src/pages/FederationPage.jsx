import { useState, useCallback } from 'react';
import { Globe, RefreshCw, Shield } from 'lucide-react';
import toast from 'react-hot-toast';
import { useVisibleRefetch } from '../hooks/useVisibleRefetch';
import { useSocketEvent } from '../hooks/useSocketEvent';
import FederationCard from '../components/federation/FederationCard';
import TrustGraph from '../components/federation/TrustGraph';
import IdentityCard from '../components/federation/IdentityCard';
import RelayCard from '../components/federation/RelayCard';
import AddPeerCard from '../components/federation/AddPeerCard';
import PeersCard from '../components/federation/PeersCard';
import RecordsPanel from '../components/federation/RecordsPanel';
import CanonsPanel from '../components/federation/CanonsPanel';
import OverviewPanel from '../components/federation/OverviewPanel';
import { confirm, LoadError, Spinner, Tabs } from '../components/ui';
import { apiJson } from '../utils/api';
import { peerLabel } from '../lib/federationOverview.js';

const FederationPage = () => {
  const [manifest, setManifest] = useState(null);
  const [status, setStatus] = useState(null);
  const [relayStatus, setRelayStatus] = useState(null);
  const [neo4jPeers, setNeo4jPeers] = useState([]);
  const [trustGraph, setTrustGraph] = useState({ nodes: [], edges: [] });
  const [addPeerEndpoint, setAddPeerEndpoint] = useState('');
  const [cryptoTest, setCryptoTest] = useState(null); // { loading, results }
  const [reconnecting, setReconnecting] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameInput, setNameInput] = useState('');
  const [verifying, setVerifying] = useState(null); // serverId being verified

  const loadData = useCallback(async signal => {
    const get = path => apiJson(`/api/federation/${path}`, { signal });
    const [manifestRes, statusRes, relayRes, peersRes, graphRes] = await Promise.all([
      get('manifest'),
      get('status'),
      get('relay/status'),
      get('peers/neo4j'),
      get('peers/neo4j/graph'),
    ]);
    setManifest(manifestRes.manifest);
    setStatus(statusRes.status);
    setRelayStatus(relayRes);
    setNeo4jPeers(peersRes.peers || []);
    setTrustGraph(graphRes);
  }, []);
  // No timer: the server announces federation changes over the socket (here and below); 'connect'
  // catches up after a reconnect. Refetches wait while the tab is hidden.
  const { loading, error, refetch: fetchData } = useVisibleRefetch(loadData);
  useSocketEvent(
    [
      'federation:relay-registered',
      'federation:bootstrap',
      'federation:relay-auth-failed',
      'connect',
    ],
    fetchData
  );

  // Federation events: say what happened, then refresh
  useSocketEvent('federation:relay-status', data => {
    if (data.connected) {
      toast.success('Connected to relay hub', { duration: 3000, id: 'relay-status' });
    } else if (data.error) {
      toast.error(`Relay: ${data.error}`, { duration: 4000, id: 'relay-status' });
    }
    fetchData();
  });

  useSocketEvent('federation:peer-update', data => {
    const peerName = peerLabel(data.peer);
    if (data.type === 'joined') {
      toast.success(`Peer joined: ${peerName}`, { duration: 3000 });
    } else if (data.type === 'left') {
      toast(`Peer left: ${peerName}`, { icon: '👋', duration: 2000 });
    } else if (data.type === 'added') {
      toast.success(`New peer: ${peerName}`, { duration: 3000 });
    }
    fetchData();
  });

  const addPeer = async () => {
    if (!addPeerEndpoint) return;
    const data = await apiJson('/api/federation/peers', {
      method: 'POST',
      body: { endpoint: addPeerEndpoint },
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    if (!data) return;
    toast.success(`Added peer: ${data.peer.serverId}`);
    setAddPeerEndpoint('');
    fetchData();
  };

  const reconnectRelay = async () => {
    setReconnecting(true);
    const data = await apiJson('/api/federation/relay/reconnect', { method: 'POST' }).catch(err => {
      toast.error(err.message);
      return null;
    });
    setReconnecting(false);
    if (!data) return;
    toast.success('Reconnected to relay network');
    fetchData();
  };

  const changeTrustLevel = async (serverId, level) => {
    await apiJson(`/api/federation/peers/neo4j/${serverId}/trust`, {
      method: 'PUT',
      body: { trustLevel: level },
    }).then(
      () => {
        toast.success(`Trust set to ${level}`);
        fetchData();
      },
      err => toast.error(err.message)
    );
  };

  // The server challenges the peer and checks its signature; a failure says why
  const verifyPeer = async serverId => {
    setVerifying(serverId);
    await apiJson('/api/federation/verify-peer', { method: 'POST', body: { serverId } }).then(
      data => {
        toast.success(`${serverId} proved its key: trust is ${data.trustLevel}`);
        fetchData();
      },
      err => toast.error(`${serverId} was not verified. ${err.message}`, { duration: 8000 })
    );
    setVerifying(null);
  };

  const saveCustomName = async () => {
    const data = await apiJson('/api/federation/identity/name', {
      method: 'PUT',
      body: { name: nameInput },
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    if (!data) return;
    toast.success(data.customName ? `Name set to "${data.customName}"` : 'Name cleared');
    setEditingName(false);
    fetchData();
  };

  const changeAuthWallet = async publicKey => {
    const data = await apiJson('/api/federation/relay/auth-wallet', {
      method: 'PUT',
      body: { publicKey },
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    if (!data) return;
    toast.success('Wallet changed. Click Connect to authenticate.');
    setRelayStatus(prev => ({ ...prev, ...data.status }));
  };

  const testCrypto = async () => {
    setCryptoTest({ loading: true, results: null });
    const results = await apiJson('/api/federation/test-crypto', { method: 'POST' }).then(
      data => ({
        encryption: data.encryption.matches,
        signing: data.signing.verified,
        allPassed: data.encryption.matches && data.signing.verified,
      }),
      err => ({ error: err.message, allPassed: false })
    );
    setCryptoTest({ loading: false, results });
  };

  const blockPeer = async ({ serverId }) => {
    const ok = await confirm({
      title: 'Block Peer',
      body: (
        <>
          Are you sure you want to block <strong>{serverId}</strong>? This will prevent
          communication with this peer.
        </>
      ),
      confirmLabel: 'Block',
      danger: true,
    });
    if (!ok) return;

    await apiJson(`/api/federation/peers/neo4j/${serverId}/block`, {
      method: 'POST',
      body: { reason: 'Blocked via UI' },
    }).then(
      () => {
        toast.success(`Blocked ${serverId}`);
        fetchData();
      },
      err => toast.error(err.message)
    );
  };

  const unblockPeer = async serverId => {
    await apiJson(`/api/federation/peers/neo4j/${serverId}/unblock`, { method: 'POST' }).then(
      () => {
        toast.success(`Unblocked ${serverId}`);
        fetchData();
      },
      err => toast.error(err.message)
    );
  };

  const deletePeer = async ({ serverId }) => {
    const ok = await confirm({
      title: 'Delete Peer',
      body: (
        <>
          Are you sure you want to delete <strong>{serverId}</strong>? This will remove this peer
          from your federation network.
        </>
      ),
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;

    await apiJson(`/api/federation/peers/neo4j/${serverId}`, { method: 'DELETE' }).then(
      () => {
        toast.success(`Deleted ${serverId}`);
        fetchData();
      },
      err => toast.error(err.message)
    );
  };

  if (!manifest) {
    if (error && !loading) {
      return (
        <LoadError title="Could not load federation status" error={error} onRetry={fetchData} />
      );
    }
    return (
      <div className="flex items-center justify-center h-64">
        <Spinner size={32} inline className="text-void-fg-muted" />
      </div>
    );
  }

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Globe className="w-6 h-6 text-void-accent" />
          <h1 className="text-xl font-semibold text-void-fg-primary">Federation</h1>
        </div>
        <button
          type="button"
          onClick={fetchData}
          className="flex items-center gap-2 px-3 py-1.5 min-h-11 sm:min-h-0 text-sm bg-void-bg-tertiary hover:bg-void-bg-elevated rounded-lg border border-void-border transition-colors"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && !loading && (
        <p className="text-sm text-error" role="alert">
          Refresh failed: {error.message}
        </p>
      )}

      <Tabs
        tabs={[
          { id: 'overview', label: 'Overview' },
          { id: 'network', label: 'Network' },
          { id: 'records', label: 'Records' },
          { id: 'canons', label: 'Canons' },
        ]}
        urlParam="tab"
        label="Federation sections"
      >
        {active =>
          active === 'overview' ? (
            <OverviewPanel />
          ) : active === 'records' ? (
            <RecordsPanel />
          ) : active === 'canons' ? (
            <CanonsPanel />
          ) : (
            <div className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
                <IdentityCard
                  manifest={manifest}
                  status={status}
                  editingName={editingName}
                  setEditingName={setEditingName}
                  nameInput={nameInput}
                  setNameInput={setNameInput}
                  saveCustomName={saveCustomName}
                  cryptoTest={cryptoTest}
                  testCrypto={testCrypto}
                />

                <RelayCard
                  relayStatus={relayStatus}
                  changeAuthWallet={changeAuthWallet}
                  reconnectRelay={reconnectRelay}
                  reconnecting={reconnecting}
                />

                <AddPeerCard
                  relayConnected={relayStatus?.connected}
                  addPeerEndpoint={addPeerEndpoint}
                  setAddPeerEndpoint={setAddPeerEndpoint}
                  addPeer={addPeer}
                />

                {/* Trust Graph */}
                <FederationCard title="Trust Graph" icon={Shield}>
                  <TrustGraph nodes={trustGraph.nodes} edges={trustGraph.edges} />
                </FederationCard>
              </div>

              <PeersCard
                neo4jPeers={neo4jPeers}
                status={status}
                relayStatus={relayStatus}
                changeTrustLevel={changeTrustLevel}
                verifyPeer={verifyPeer}
                verifying={verifying}
                unblockPeer={unblockPeer}
                blockPeer={blockPeer}
                deletePeer={deletePeer}
              />
            </div>
          )
        }
      </Tabs>
    </div>
  );
};

export default FederationPage;
