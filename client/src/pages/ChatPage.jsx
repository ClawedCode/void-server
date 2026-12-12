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
  const [showFoldSettings, setShowFoldSettings] = useState(false);

  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);

  // Fetch chats list
  const fetchChats = useCallback(async () => {
    const response = await fetch('/api/chat');
    const data = await response.json();
    if (data.success) {
      setChats(data.chats);
    }
  }, []);

  // Fetch templates
  const fetchTemplates = useCallback(async () => {
    const response = await fetch('/api/prompts/templates');
    const data = await response.json();
    if (data.success) {
      setTemplates(data.templates);
    }
  }, []);

  // Fetch providers
  const fetchProviders = useCallback(async () => {
    const response = await fetch('/api/prompts/providers');
    const data = await response.json();
    if (data.success) {
      setProviders(data.providers.filter(p => !isEmbeddingsOnly(p.key, p)));
    }
  }, []);

  // Fetch Neo4j status
  const fetchNeo4jStatus = useCallback(async () => {
    const response = await fetch('/api/memories/status');
    const data = await response.json();
    if (data.success) {
      setNeo4jStatus(data.neo4j);
    }
  }, []);

  // Fetch a specific chat
  const fetchChat = useCallback(
    async id => {
      const response = await fetch(`/api/chat/${id}`);
      const data = await response.json();
      if (data.success) {
        setActiveChat(data.chat);
        // Extract branch info from v2 schema
        setBranches(data.chat.branches || []);
        setActiveBranchId(data.chat.activeBranchId || 'branch-main');
      } else {
        toast.error('Chat not found');
        navigate('/chat');
      }
    },
    [navigate]
  );

  // Fetch messages for a specific branch
  const fetchBranchMessages = useCallback(async (chatId, branchId) => {
    const response = await fetch(`/api/chat/${chatId}/branch/${branchId}/messages`);
    const data = await response.json();
    if (data.success) {
      setBranchMessages(data.messages);
    }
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
    const response = await fetch(`/api/chat/${activeChat.id}/branch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        forkPointMessageId: messageId,
        name: branchName,
      }),
    });

    const data = await response.json();
    if (data.success) {
      setBranches(data.chat.branches);
      // Switch to the new branch
      handleSwitchBranch(data.branch.id);
      toast.success(`Created "${branchName}"`);
    } else {
      toast.error(data.error || 'Failed to create branch');
    }
  };

  // Switch to a different branch
  const handleSwitchBranch = async branchId => {
    if (!activeChat) return;

    const response = await fetch(`/api/chat/${activeChat.id}/branch/${branchId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ setActive: true }),
    });

    const data = await response.json();
    if (data.success) {
      setActiveBranchId(branchId);
      setBranches(data.chat.branches);
    } else {
      toast.error(data.error || 'Failed to switch branch');
    }
  };

  // Delete a branch
  const handleDeleteBranch = async branchId => {
    if (!activeChat || branchId === 'branch-main') return;

    const response = await fetch(
      `/api/chat/${activeChat.id}/branch/${branchId}?deleteMessages=true`,
      {
        method: 'DELETE',
      }
    );

    const data = await response.json();
    if (data.success) {
      setBranches(data.chat.branches);
      if (activeBranchId === branchId) {
        setActiveBranchId('branch-main');
      }
      toast.success('Branch deleted');
    } else {
      toast.error(data.error || 'Failed to delete branch');
    }
  };

  // Rename a branch
  const handleRenameBranch = async (branchId, newName) => {
    if (!activeChat) return;

    const response = await fetch(`/api/chat/${activeChat.id}/branch/${branchId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newName }),
    });

    const data = await response.json();
    if (data.success) {
      setBranches(data.chat.branches);
      toast.success('Branch renamed');
    } else {
      toast.error(data.error || 'Failed to rename branch');
    }
  };

  // Focus input when chat is loaded
  useEffect(() => {
    if (activeChat) {
      inputRef.current?.focus();
    }
  }, [activeChat]);

  // Create new chat
  const handleNewChat = async () => {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        templateId: selectedTemplate,
        providerOverride: providerOverride || undefined,
      }),
    });

    const data = await response.json();
    if (data.success) {
      await fetchChats();
      navigate(`/chat/${data.chat.id}`);
      toast.success('New chat created');
    } else {
      toast.error(data.error || 'Failed to create chat');
    }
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

    const response = await fetch(`/api/chat/${activeChat.id}/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: message,
        providerOverride: providerOverride || undefined,
        modelType: modelTypeOverride || undefined,
        debug: true,
      }),
    });

    const data = await response.json();
    setIsLoading(false);

    if (data.success) {
      setActiveChat(data.chat);
      setBranches(data.chat.branches);
      // Refresh branch messages
      fetchBranchMessages(activeChat.id, activeBranchId);
      fetchChats(); // Refresh list for updated title/timestamp
    } else {
      if (data.code) {
        // PRESET_NOT_READY / NO_PRESET_ASSIGNED: show the one-click fix and keep the text for the retry.
        setNotReady(data);
        setInputValue(message);
      } else {
        toast.error(data.error || 'Failed to send message');
      }
      // Remove optimistic message on error
      setBranchMessages(prev => prev.slice(0, -1));
    }
  };

  // Delete chat
  const handleDeleteChat = async id => {
    const response = await fetch(`/api/chat/${id}`, { method: 'DELETE' });
    const data = await response.json();

    if (data.success) {
      await fetchChats();
      if (chatId === id) {
        navigate('/chat');
      }
      toast.success('Chat deleted');
    } else {
      toast.error(data.error || 'Failed to delete chat');
    }
  };

  // Clear messages
  const handleClearMessages = async () => {
    if (!activeChat) return;

    const response = await fetch(`/api/chat/${activeChat.id}/messages`, {
      method: 'DELETE',
    });
    const data = await response.json();

    if (data.success) {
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
    } else {
      toast.error(data.error || 'Failed to clear messages');
    }
  };

  // Export chat: fetched (so the owner credential is sent) and saved through an object URL
  const handleExport = async (format = 'markdown') => {
    if (!activeChat) return;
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
