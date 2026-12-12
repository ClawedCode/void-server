import { Plus, Wifi } from 'lucide-react';
import FederationCard from './FederationCard';

// Direct peer connection by endpoint URL
const AddPeerCard = ({ relayConnected, addPeerEndpoint, setAddPeerEndpoint, addPeer }) => (
  <FederationCard title="Add Peer" icon={Plus}>
    <div className="space-y-3">
      {relayConnected && (
        <div className="bg-success/10 border border-success/20 rounded-lg p-3 mb-3">
          <p className="text-xs text-success">
            <Wifi className="w-3 h-3 inline mr-1" />
            Peers are auto-discovered via relay. Anyone connected to the same relay hub will appear
            automatically.
          </p>
        </div>
      )}

      <div className="flex gap-2">
        <input
          type="text"
          aria-label="Peer endpoint URL"
          value={addPeerEndpoint}
          onChange={e => setAddPeerEndpoint(e.target.value)}
          placeholder="https://peer.example.com:4420"
          className="flex-1 px-3 py-2 bg-void-bg-primary border border-void-border rounded-lg text-sm text-void-fg-primary placeholder:text-void-fg-muted focus:outline-none focus:border-void-accent"
        />
        <button
          onClick={addPeer}
          disabled={!addPeerEndpoint}
          className="px-4 py-2 bg-void-accent text-on-primary rounded-lg text-sm font-medium hover:bg-void-accent/80 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          Connect
        </button>
      </div>
      <p className="text-xs text-void-fg-muted">
        For direct connections, enter the full URL of another void-server instance
      </p>
    </div>
  </FederationCard>
);

export default AddPeerCard;
