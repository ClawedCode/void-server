import { useEffect } from 'react';
import { useWebSocket } from '../../contexts/WebSocketContext';
import { apiJson } from '../../utils/api';
import { setNavBadge } from '../../lib/navBadges';

// Keeps the Memories nav item's badge at the number of memories waiting in the review inbox, on every page.
// The server pushes changes as memory:inbox { count }. Renders nothing.
const MemoryInboxNavBadge = () => {
  const { on, off } = useWebSocket();

  useEffect(() => {
    const update = payload => setNavBadge('memories', payload?.count || 0);
    apiJson('/api/memories/inbox')
      .then(update)
      .catch(() => {});
    on('memory:inbox', update);
    return () => off('memory:inbox', update);
  }, [on, off]);

  return null;
};

export default MemoryInboxNavBadge;
