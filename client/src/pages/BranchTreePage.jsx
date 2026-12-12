import React from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import toast from 'react-hot-toast';
import BranchTreeOverlay from '../components/chat/BranchTreeOverlay';
import { LoadError } from '../components/ui';
import { apiJson } from '../utils/api';
import { useVisibleRefetch } from '../hooks/useVisibleRefetch';

/**
 * Dedicated page for viewing the conversation tree
 */
function BranchTreePage() {
  const { id: chatId } = useParams();
  const navigate = useNavigate();

  // A chat that cannot be opened sends the user back to the chat list; a tree that fails shows an error
  const { data, error, loading, refetch } = useVisibleRefetch(
    async signal => {
      const { chat } = await apiJson(`/api/chat/${chatId}`, { signal }).catch(err => {
        if (err.name !== 'AbortError') {
          toast.error(err.message);
          navigate('/chat');
        }
        throw err;
      });
      const tree = await apiJson(`/api/chat/${chatId}/tree`, { signal });
      return { chat, tree };
    },
    { deps: [chatId] }
  );

  const handleMessageSelect = () => {
    // Navigate to the chat at that message
    navigate(`/chat/${chatId}`);
  };

  if (!data) {
    if (error && !loading) {
      return (
        <LoadError title="Could not load the conversation tree" error={error} onRetry={refetch} />
      );
    }
    return (
      <div className="h-full flex items-center justify-center">
        <div className="text-text-secondary">Loading tree...</div>
      </div>
    );
  }
  const { chat, tree } = data;

  return (
    <div className="h-full flex flex-col">
      {/* Back button header */}
      <div className="p-4 border-b border-border flex items-center gap-3">
        <button
          onClick={() => navigate(`/chat/${chatId}`)}
          className="p-2 rounded hover:bg-border/50 text-text-secondary"
        >
          <ArrowLeft size={20} />
        </button>
        <div>
          <h1 className="text-lg font-medium text-text-primary">{chat.title}</h1>
          <p className="text-sm text-text-tertiary">Conversation Tree View</p>
        </div>
      </div>

      {/* Tree overlay in full page mode */}
      <div className="flex-1">
        <BranchTreeOverlay
          isOpen={true}
          onClose={() => navigate(`/chat/${chatId}`)}
          tree={tree.tree}
          branches={tree.branches}
          activeBranchId={chat.activeBranchId}
          onMessageSelect={handleMessageSelect}
          personaName="Clawed"
          isFullPage={true}
        />
      </div>
    </div>
  );
}

export default BranchTreePage;
