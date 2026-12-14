import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { MessageSquare } from 'lucide-react';
import toast from 'react-hot-toast';
import { isEmbeddingsOnly } from '../components/ai/presetFilters';
import BranchTreeSidebar from '../components/chat/BranchTreeSidebar';
import FoldSettings from '../components/chat/FoldSettings';
import ChatStatusBanners from '../components/chat/ChatStatusBanners';
import ChatListSidebar from '../components/chat/ChatListSidebar';
import { ChatHeader, ChatSettingsPanel } from '../components/chat/ChatHeader';
import ChatMessageList from '../components/chat/ChatMessageList';
import ChatComposer from '../components/chat/ChatComposer';
import ChatEmptyState from '../components/chat/ChatEmptyState';
import { apiJson } from '../utils/api';

function ChatPage() {
  const { id: chatId } = useParams();
  const navigate = useNavigate();

  // Chat state
  const [chats, setChats] = useState([]);
  const [activeChat, setActiveChat] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [providers, setProviders] = useState([]);
  const [neo4jStatus, setNeo4jStatus] = useState({ available: null });

  // UI state
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [branchSidebarOpen, setBranchSidebarOpen] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState('clawedegregore');
  const [providerOverride, setProviderOverride] = useState('');
  const [notReady, setNotReady] = useState(null);
  const [modelTypeOverride, setModelTypeOverride] = useState('');
  const [inputValue, setInputValue] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  // Branch state
  const [branches, setBranches] = useState([]);
  const [activeBranchId, setActiveBranchId] = useState(null);
  const [branchMessages, setBranchMessages] = useState([]);
  // Where the branch's history is folded into a recollection (null when it is not)
  const [fold, setFold] = useState(null);
  // Ratings given in this session by message id; kept apart from the messages so rating doesn't scroll the list
  const [ratings, setRatings] = useState({});
  const [showFoldSettings, setShowFoldSettings] = useState(false);

  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);

  // Fetch chats list
  const fetchChats = useCallback(async () => {
    await apiJson('/api/chat').then(
      data => setChats(data.chats),
      err => toast.error(`Failed to load chats: ${err.message}`)
    );
  }, []);

  // Fetch templates
  const fetchTemplates = useCallback(async () => {
    await apiJson('/api/prompts/templates').then(
      data => setTemplates(data.templates),
      err => toast.error(`Failed to load templates: ${err.message}`)
    );
  }, []);

  // Fetch providers
  const fetchProviders = useCallback(async () => {
    await apiJson('/api/prompts/providers').then(
      data => setProviders(data.providers.filter(p => !isEmbeddingsOnly(p.key, p))),
      err => toast.error(`Failed to load providers: ${err.message}`)
    );
  }, []);

  // Fetch Neo4j status
  const fetchNeo4jStatus = useCallback(async () => {
    await apiJson('/api/memories/status').then(
      data => setNeo4jStatus(data.neo4j),
      err => toast.error(`Failed to check memory status: ${err.message}`)
    );
  }, []);

  // Fetch a specific chat
  const fetchChat = useCallback(
    async id => {
      await apiJson(`/api/chat/${id}`).then(
        data => {
          setActiveChat(data.chat);
          // Extract branch info from v2 schema
          setBranches(data.chat.branches || []);
          setActiveBranchId(data.chat.activeBranchId || 'branch-main');
        },
        err => {
          toast.error(err.message);
          navigate('/chat');
        }
      );
    },
    [navigate]
  );

  // Fetch messages for a specific branch
  const fetchBranchMessages = useCallback(async (chatId, branchId) => {
    await apiJson(`/api/chat/${chatId}/branch/${branchId}/messages`).then(
      data => setBranchMessages(data.messages),
      err => toast.error(`Failed to load messages: ${err.message}`)
    );
    const foldData = await apiJson(
      `/api/chat/${chatId}/fold?branchId=${encodeURIComponent(branchId)}`
    ).catch(() => null);
    setFold(foldData?.fold || null);
  }, []);

  // Initial data fetch
  useEffect(() => {
    fetchChats();
    fetchTemplates();
    fetchProviders();
    fetchNeo4jStatus();
  }, [fetchChats, fetchTemplates, fetchProviders, fetchNeo4jStatus]);

  // Load chat when ID changes
  useEffect(() => {
    if (chatId) {
      fetchChat(chatId);
    } else {
      setActiveChat(null);
      setBranches([]);
      setActiveBranchId(null);
      setBranchMessages([]);
    }
  }, [chatId, fetchChat]);

  // Fetch branch messages when active branch changes
  useEffect(() => {
    if (activeChat?.id && activeBranchId) {
      fetchBranchMessages(activeChat.id, activeBranchId);
    }
  }, [activeChat?.id, activeBranchId, fetchBranchMessages]);

  // Auto-scroll to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [branchMessages]);

  // Create a new branch from a message
  const handleFork = async messageId => {
    if (!activeChat) return;

    const branchName = `Branch ${branches.length + 1}`;
    const data = await apiJson(`/api/chat/${activeChat.id}/branch`, {
      method: 'POST',
      body: { forkPointMessageId: messageId, name: branchName },
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    if (!data) return;
    setBranches(data.chat.branches);
    // Switch to the new branch
    handleSwitchBranch(data.branch.id);
    toast.success(`Created "${branchName}"`);
  };

  // Rate an AI reply ('none' takes the rating back); counted per model in Settings > AI > Quality
  const handleRate = async (messageId, rating) => {
    if (!activeChat) return;
    const data = await apiJson(
      `/api/chat/${activeChat.id}/messages/${encodeURIComponent(messageId)}/rating`,
      { method: 'PUT', body: { rating } }
    ).catch(err => {
      toast.error(err.message);
      return null;
    });
    if (data) setRatings(r => ({ ...r, [messageId]: data.message.rating ?? 'none' }));
  };

  // Switch to a different branch
  const handleSwitchBranch = async branchId => {
    if (!activeChat) return;

    await apiJson(`/api/chat/${activeChat.id}/branch/${branchId}`, {
      method: 'PUT',
      body: { setActive: true },
    }).then(
      data => {
        setActiveBranchId(branchId);
        setBranches(data.chat.branches);
      },
      err => toast.error(err.message)
    );
  };

  // Delete a branch
  const handleDeleteBranch = async branchId => {
    if (!activeChat || branchId === 'branch-main') return;

    await apiJson(`/api/chat/${activeChat.id}/branch/${branchId}?deleteMessages=true`, {
      method: 'DELETE',
    }).then(
      data => {
        setBranches(data.chat.branches);
        if (activeBranchId === branchId) {
          setActiveBranchId('branch-main');
        }
        toast.success('Branch deleted');
      },
      err => toast.error(err.message)
    );
  };

  // Rename a branch
  const handleRenameBranch = async (branchId, newName) => {
    if (!activeChat) return;

    await apiJson(`/api/chat/${activeChat.id}/branch/${branchId}`, {
      method: 'PUT',
      body: { name: newName },
    }).then(
      data => {
        setBranches(data.chat.branches);
        toast.success('Branch renamed');
      },
      err => toast.error(err.message)
    );
  };

  // Focus input when chat is loaded
  useEffect(() => {
    if (activeChat) {
      inputRef.current?.focus();
    }
  }, [activeChat]);

  // Create new chat
  const handleNewChat = async () => {
    const data = await apiJson('/api/chat', {
      method: 'POST',
      body: { templateId: selectedTemplate, providerOverride: providerOverride || undefined },
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    if (!data) return;
    await fetchChats();
    navigate(`/chat/${data.chat.id}`);
    toast.success('New chat created');
  };

  // Send message
  const handleSend = async () => {
    if (!inputValue.trim() || !activeChat || isLoading) return;

    const message = inputValue.trim();
    setInputValue('');
    setNotReady(null);
    setIsLoading(true);

    // Optimistically add user message to branch messages
    setBranchMessages(prev => [
      ...prev,
      {
        id: `temp-${Date.now()}`,
        role: 'user',
        content: message,
        timestamp: new Date().toISOString(),
      },
    ]);

    const { data, error } = await apiJson(`/api/chat/${activeChat.id}/message`, {
      method: 'POST',
      body: {
        content: message,
        providerOverride: providerOverride || undefined,
        modelType: modelTypeOverride || undefined,
        debug: true,
      },
    }).then(
      data => ({ data }),
      error => ({ error })
    );
    setIsLoading(false);

    if (data) {
      setActiveChat(data.chat);
      setBranches(data.chat.branches);
      // Refresh branch messages
      fetchBranchMessages(activeChat.id, activeBranchId);
      fetchChats(); // Refresh list for updated title/timestamp
      return;
    }
    if (error.data?.code) {
      // PRESET_NOT_READY / NO_PRESET_ASSIGNED: show the one-click fix and keep the text for the retry.
      setNotReady(error.data);
      setInputValue(message);
    } else {
      toast.error(error.message);
    }
    // Remove optimistic message on error
    setBranchMessages(prev => prev.slice(0, -1));
  };

  // Delete chat
  const handleDeleteChat = async id => {
    const data = await apiJson(`/api/chat/${id}`, { method: 'DELETE' }).catch(err => {
      toast.error(err.message);
      return null;
    });
    if (!data) return;
    await fetchChats();
    if (chatId === id) {
      navigate('/chat');
    }
    toast.success('Chat deleted');
  };

  // Clear messages
  const handleClearMessages = async () => {
    if (!activeChat) return;

    const data = await apiJson(`/api/chat/${activeChat.id}/messages`, {
      method: 'DELETE',
    }).catch(err => {
      toast.error(err.message);
      return null;
    });
    if (data) {
      setActiveChat(prev => ({ ...prev, messages: {} }));
      setBranchMessages([]);
      setBranches([
        {
          id: 'branch-main',
          name: 'Main',
          createdAt: activeChat.createdAt,
          forkPointMessageId: null,
          tipMessageId: null,
          isActive: true,
        },
      ]);
      setActiveBranchId('branch-main');
      toast.success('Messages cleared');
    }
  };

  // Export chat: fetched (so the owner credential is sent) and saved through an object URL
  const handleExport = async (format = 'markdown') => {
    if (!activeChat) return;
    // eslint-disable-next-line no-restricted-globals -- binary download saved as a blob
    const res = await fetch(`/api/chat/${activeChat.id}/export?format=${format}`).catch(() => null);
    if (!res?.ok) {
      toast.error('Failed to export chat');
      return;
    }
    const url = URL.createObjectURL(await res.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = `chat-${activeChat.id}.${format === 'markdown' ? 'md' : 'json'}`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const hasProviders = providers.length > 0;
  const controls = {
    templates,
    providers,
    selectedTemplate,
    setSelectedTemplate,
    providerOverride,
    setProviderOverride,
    modelTypeOverride,
    setModelTypeOverride,
  };

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="mb-4">
        <div className="flex items-center gap-3 mb-2">
          <MessageSquare size={28} className="text-primary" />
          <h1 className="text-2xl font-bold text-text-primary">Chat</h1>
        </div>
        <p className="text-sm text-text-secondary">
          Chat with your own copy of the Clawed Egregore (not fully Clawed, yet...)
        </p>
      </div>

      <ChatStatusBanners
        hasProviders={hasProviders}
        neo4jStatus={neo4jStatus}
        navigate={navigate}
      />

      {/* Main chat area */}
      <div className="flex-1 flex gap-4 min-h-0">
        <ChatListSidebar
          chats={chats}
          activeChatId={chatId}
          open={sidebarOpen}
          onToggle={() => setSidebarOpen(!sidebarOpen)}
          hasProviders={hasProviders}
          onNewChat={handleNewChat}
          onSelect={id => navigate(`/chat/${id}`)}
          onDelete={handleDeleteChat}
        />

        {/* Chat area */}
        <div className="flex-1 flex flex-col border border-border rounded-lg bg-surface min-w-0">
          {activeChat ? (
            <>
              <ChatHeader
                chat={activeChat}
                branches={branches}
                activeBranchId={activeBranchId}
                onSpaceChange={updated =>
                  setActiveChat(prev => ({ ...prev, space: updated.space }))
                }
                controls={controls}
                showFoldSettings={showFoldSettings}
                onToggleFoldSettings={() => setShowFoldSettings(!showFoldSettings)}
                showSettings={showSettings}
                onToggleSettings={() => setShowSettings(!showSettings)}
                onExport={() => handleExport('markdown')}
                onClear={handleClearMessages}
              />

              {/* Settings panel - mobile only */}
              {showSettings && <ChatSettingsPanel controls={controls} />}

              {showFoldSettings && (
                <div className="p-3 border-b border-border bg-background/50">
                  <FoldSettings />
                </div>
              )}

              <ChatMessageList
                messages={branchMessages}
                fold={fold}
                isLoading={isLoading}
                onFork={handleFork}
                onRate={handleRate}
                ratings={ratings}
                messagesEndRef={messagesEndRef}
              />

              <ChatComposer
                inputRef={inputRef}
                value={inputValue}
                onChange={setInputValue}
                onSend={handleSend}
                isLoading={isLoading}
                notReady={notReady}
                onNotReadyFixed={() => setNotReady(null)}
              />
            </>
          ) : (
            <ChatEmptyState
              hasProviders={hasProviders}
              templates={templates}
              selectedTemplate={selectedTemplate}
              onTemplateChange={setSelectedTemplate}
              onNewChat={handleNewChat}
            />
          )}
        </div>

        {/* Branch sidebar */}
        {activeChat && (
          <BranchTreeSidebar
            isOpen={branchSidebarOpen}
            onClose={() => setBranchSidebarOpen(false)}
            branches={branches}
            activeBranchId={activeBranchId}
            onBranchSelect={branchId => {
              handleSwitchBranch(branchId);
            }}
            onBranchDelete={handleDeleteBranch}
            onBranchRename={handleRenameBranch}
          />
        )}
      </div>
    </div>
  );
}

export default ChatPage;
