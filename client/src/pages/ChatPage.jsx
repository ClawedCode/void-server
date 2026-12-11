import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  MessageSquare,
  Plus,
  Send,
  Trash2,
  Settings,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Loader2,
  RefreshCw,
  Download,
  AlertTriangle,
  Brain,
  Database,
  Info,
  Bug,
  Code,
  GitBranch,
  FoldVertical,
} from 'lucide-react';
import toast from 'react-hot-toast';
import PresetNotReadyBanner from '../components/ai/PresetNotReadyBanner';
import { isEmbeddingsOnly } from '../components/ai/presetFilters';
import ForkButton from '../components/chat/ForkButton';
import BranchIndicator from '../components/chat/BranchIndicator';
import BranchTreeSidebar from '../components/chat/BranchTreeSidebar';
import FoldMarker from '../components/chat/FoldMarker';
import FoldSettings from '../components/chat/FoldSettings';
import { apiJson } from '../utils/api';

/**
 * Parse message content for special tags like <think> and <purr>
 * Returns { thinkContent, displayContent }
 */
function parseMessageContent(content) {
  if (!content) return { thinkContent: null, memories: [], displayContent: '' };

  let thinkContent = null;
  let memories = [];
  let displayContent = content;

  // Extract <think>...</think> content
  const thinkMatch = content.match(/<think>([\s\S]*?)<\/think>/);
  if (thinkMatch) {
    thinkContent = thinkMatch[1].trim();
    displayContent = content.replace(/<think>[\s\S]*?<\/think>\s*/, '');
  }

  // Extract <memory>...</memory> blocks
  const memoryRegex = /<memory(?:\s+importance="([^"]*)")?\s*>([\s\S]*?)<\/memory>/gi;
  let memoryMatch;
  while ((memoryMatch = memoryRegex.exec(displayContent)) !== null) {
    memories.push({
      importance: memoryMatch[1] ? parseFloat(memoryMatch[1]) : 0.5,
      content: memoryMatch[2].trim(),
    });
  }
  // Remove memory tags from display
  displayContent = displayContent.replace(/<memory[^>]*>[\s\S]*?<\/memory>\s*/gi, '');

  // Remove (length = ...) markers
  displayContent = displayContent.replace(/\(length\s*=\s*\w+\)\s*/gi, '');

  // Strip out "### Input:" sections - only keep content after "### Response:"
  const responseMatch = displayContent.match(/###\s*Response:\s*([\s\S]*)/i);
  if (responseMatch) {
    displayContent = responseMatch[1].trim();
  } else {
    // Also try to strip just the input section if no response marker
    displayContent = displayContent.replace(/###\s*Input:[\s\S]*?(?=###|$)/gi, '').trim();
  }

  // Extract content from <purr>...</purr> wrapper if present
  const purrMatch = displayContent.match(/<purr>([\s\S]*?)<\/purr>/);
  if (purrMatch) {
    displayContent = purrMatch[1].trim();
  }

  return { thinkContent, memories, displayContent: displayContent.trim() };
}

/**
 * Collapsible thinking block component
 */
function ThinkingBlock({ content }) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className="mb-2">
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center gap-1 text-xs text-text-tertiary hover:text-text-secondary transition-colors"
      >
        <ChevronDown size={14} className={`transition-transform ${isOpen ? '' : '-rotate-90'}`} />
        <span>Thinking...</span>
      </button>
      {isOpen && (
        <div className="mt-2 p-2 text-xs text-text-tertiary bg-background/50 rounded border border-border/50 whitespace-pre-wrap">
          {content}
        </div>
      )}
    </div>
  );
}

/**
 * Memory block component - shows memories being created
 */
function MemoryBlock({ memories }) {
  const [isOpen, setIsOpen] = useState(false);

  if (!memories || memories.length === 0) return null;

  return (
    <div className="mb-2">
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center gap-1.5 text-xs text-highlight hover:text-highlight transition-colors"
      >
        <Brain size={12} />
        <ChevronDown size={14} className={`transition-transform ${isOpen ? '' : '-rotate-90'}`} />
        <span>
          {memories.length} {memories.length === 1 ? 'memory' : 'memories'} created
        </span>
      </button>
      {isOpen && (
        <div className="mt-2 space-y-2">
          {memories.map((memory, index) => (
            <div
              key={index}
              className="p-2 text-xs bg-highlight/10 border border-highlight/30 rounded"
            >
              <div className="flex items-center justify-between mb-1">
                <span className="text-highlight font-medium">Memory #{index + 1}</span>
                <span className="text-highlight/60">importance: {memory.importance}</span>
              </div>
              <div className="text-text-secondary whitespace-pre-wrap">{memory.content}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Collapsible debug panel component
 */
function DebugPanel({ debug }) {
  const [isOpen, setIsOpen] = useState(false);

  if (!debug) return null;

  return (
    <div className="mt-2 border-t border-border/30 pt-2">
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center gap-1 text-xs text-text-tertiary hover:text-text-secondary transition-colors"
      >
        <Bug size={12} />
        <ChevronDown size={14} className={`transition-transform ${isOpen ? '' : '-rotate-90'}`} />
        <span>Debug Info</span>
      </button>
      {isOpen && (
        <div className="mt-2 space-y-3 text-xs">
          {/* Compiled Prompt */}
          <div>
            <div className="flex items-center gap-1 text-text-secondary mb-1">
              <Code size={12} />
              <span className="font-medium">Compiled Prompt</span>
            </div>
            <pre className="p-2 bg-background/80 rounded border border-border/50 whitespace-pre-wrap text-text-tertiary max-h-64 overflow-y-auto">
              {debug.compiledPrompt}
            </pre>
          </div>

          {/* Memory Context */}
          {debug.memoryContext && (
            <div>
              <div className="flex items-center gap-1 text-text-secondary mb-1">
                <Brain size={12} />
                <span className="font-medium">Memory Context</span>
              </div>
              <pre className="p-2 bg-background/80 rounded border border-border/50 whitespace-pre-wrap text-text-tertiary max-h-32 overflow-y-auto">
                {debug.memoryContext}
              </pre>
            </div>
          )}

          {/* Memories Retrieved */}
          {debug.memoriesRetrieved?.length > 0 && (
            <div>
              <div className="text-text-secondary mb-1 font-medium">
                Memories Retrieved ({debug.memoriesRetrieved.length})
              </div>
              <div className="space-y-1">
                {debug.memoriesRetrieved.map((m, i) => (
                  <div
                    key={i}
                    className="p-2 bg-background/80 rounded border border-border/50 text-text-tertiary"
                  >
                    <div className="flex justify-between text-[10px] mb-1">
                      <span className="text-text-secondary">{m.category}</span>
                      <span>score: {m.score?.toFixed(2)}</span>
                    </div>
                    <div className="truncate">{m.content}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Variable Values */}
          {debug.variableValues && (
            <div>
              <div className="text-text-secondary mb-1 font-medium">Variables Used</div>
              <div className="p-2 bg-background/80 rounded border border-border/50 text-text-tertiary">
                {Object.entries(debug.variableValues).map(([key, val]) => (
                  <div key={key} className="flex gap-2">
                    <span className="text-text-secondary">{key}:</span>
                    <span className="truncate">{String(val)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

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

  // Handle key press in input
  const handleKeyDown = e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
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

      {/* No providers banner */}
      {providers.length === 0 && (
        <div
          className="mb-4 p-4 rounded-lg border bg-surface"
          style={{ borderColor: 'var(--color-warning)' }}
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="w-5 h-5 flex-shrink-0 mt-0.5"
              style={{ color: 'var(--color-warning)' }}
            />
            <div className="flex-1">
              <h3 className="font-medium text-text-primary mb-1">No AI Preset Configured</h3>
              <p className="text-sm text-text-secondary mb-3">
                To chat with the Clawed egregore, set up an AI preset first. For local and private
                conversations, the recommended local setup takes a few clicks.
              </p>
              <div className="flex flex-wrap gap-3">
                <button
                  onClick={() => navigate('/settings/ai')}
                  className="btn btn-primary text-sm flex items-center gap-2"
                  data-testid="chat-open-ai-settings"
                >
                  <Settings size={14} />
                  Set up AI
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Memory status banner */}
      {neo4jStatus.available === true && (
        <div
          className="mb-4 p-3 rounded-lg border bg-surface flex items-center gap-3"
          style={{ borderColor: 'var(--color-success)' }}
        >
          <Brain className="w-5 h-5 flex-shrink-0" style={{ color: 'var(--color-success)' }} />
          <div className="flex-1">
            <span className="text-sm text-text-primary">
              Memory system active - relevant memories will be included in chat context
            </span>
          </div>
          <button
            onClick={() => navigate('/memories')}
            className="text-sm text-primary hover:underline"
          >
            View Memories
          </button>
        </div>
      )}

      {neo4jStatus.available === false && (
        <div
          className="mb-4 p-3 rounded-lg border bg-surface flex items-center gap-3"
          style={{ borderColor: 'var(--color-border)' }}
        >
          <Info className="w-5 h-5 flex-shrink-0 text-text-tertiary" />
          <div className="flex-1">
            <span className="text-sm text-text-secondary">
              Memory system offline - Neo4j not connected. Chat will work without memory context.
            </span>
          </div>
          <button
            onClick={() => navigate('/memories')}
            className="text-sm text-text-tertiary hover:text-text-secondary"
          >
            Setup
          </button>
        </div>
      )}

      {/* Main chat area */}
      <div className="flex-1 flex gap-4 min-h-0">
        {/* Sidebar */}
        <div
          className={`flex flex-col border border-border rounded-lg bg-surface transition-all ${
            sidebarOpen ? 'w-64' : 'w-12'
          }`}
        >
          {/* Sidebar header */}
          <div className="p-2 border-b border-border flex items-center justify-between">
            {sidebarOpen && <span className="text-sm font-medium text-text-primary">Chats</span>}
            <button
              onClick={() => setSidebarOpen(!sidebarOpen)}
              className="p-1 rounded hover:bg-border/50 text-text-secondary"
            >
              {sidebarOpen ? <ChevronLeft size={18} /> : <ChevronRight size={18} />}
            </button>
          </div>

          {/* New chat button */}
          <div className="p-2 border-b border-border">
            <button
              onClick={handleNewChat}
              disabled={providers.length === 0}
              className={`w-full btn btn-primary flex items-center justify-center gap-2 ${
                sidebarOpen ? '' : 'p-2'
              } ${providers.length === 0 ? 'opacity-50 cursor-not-allowed' : ''}`}
              title={providers.length === 0 ? 'Configure a provider first' : 'New Chat'}
            >
              <Plus size={18} />
              {sidebarOpen && <span>New Chat</span>}
            </button>
          </div>

          {/* Chat list */}
          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {chats.map(chat => (
              <div
                key={chat.id}
                className={`group flex items-center gap-2 p-2 rounded-lg cursor-pointer transition-colors ${
                  chatId === chat.id
                    ? 'bg-primary/10 text-primary'
                    : 'hover:bg-border/50 text-text-primary'
                }`}
                onClick={() => navigate(`/chat/${chat.id}`)}
              >
                <MessageSquare size={16} className="flex-shrink-0" />
                {sidebarOpen && (
                  <>
                    <div className="flex-1 min-w-0">
                      <span className="block truncate text-sm">{chat.title}</span>
                      {chat.branchCount > 1 && (
                        <span className="flex items-center gap-1 text-xs text-text-tertiary">
                          <GitBranch size={10} />
                          {chat.branchCount} branches
                        </span>
                      )}
                    </div>
                    <button
                      onClick={e => {
                        e.stopPropagation();
                        handleDeleteChat(chat.id);
                      }}
                      className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-error/20 text-error"
                    >
                      <Trash2 size={14} />
                    </button>
                  </>
                )}
              </div>
            ))}
            {chats.length === 0 && sidebarOpen && (
              <p className="text-center text-text-tertiary text-sm py-4">No chats yet</p>
            )}
          </div>
        </div>

        {/* Chat area */}
        <div className="flex-1 flex flex-col border border-border rounded-lg bg-surface min-w-0">
          {activeChat ? (
            <>
              {/* Chat header */}
              <div className="p-3 border-b border-border flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <h2 className="font-medium text-text-primary truncate">{activeChat.title}</h2>
                  <BranchIndicator
                    branches={branches}
                    activeBranchId={activeBranchId}
                    chatId={activeChat.id}
                  />
                </div>

                {/* Inline controls - visible on desktop */}
                <div className="hidden md:flex items-center gap-2 flex-shrink-0">
                  <select
                    value={selectedTemplate}
                    onChange={e => setSelectedTemplate(e.target.value)}
                    className="form-input text-xs py-1 px-2 bg-background border-border min-w-0"
                    title="Template"
                  >
                    {templates.map(t => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={providerOverride}
                    onChange={e => setProviderOverride(e.target.value)}
                    className="form-input text-xs py-1 px-2 bg-background border-border min-w-0"
                    title="Preset"
                  >
                    <option value="">Use chat assignment</option>
                    {providers.map(p => (
                      <option key={p.key} value={p.key}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={modelTypeOverride}
                    onChange={e => setModelTypeOverride(e.target.value)}
                    className="form-input text-xs py-1 px-2 bg-background border-border min-w-0"
                    title="Model"
                  >
                    <option value="light">Light (fast)</option>
                    <option value="medium">Medium (balanced)</option>
                    <option value="deep">Deep (powerful)</option>
                  </select>
                </div>

                <div className="flex items-center gap-1 flex-shrink-0">
                  <button
                    onClick={() => setShowFoldSettings(!showFoldSettings)}
                    className={`p-2 rounded hover:bg-border/50 ${
                      showFoldSettings ? 'text-primary' : 'text-text-secondary'
                    }`}
                    title="Long chat summaries"
                    data-testid="chat-fold-settings-button"
                  >
                    <FoldVertical size={18} />
                  </button>
                  {/* Settings button - only on mobile */}
                  <button
                    onClick={() => setShowSettings(!showSettings)}
                    className={`md:hidden p-2 rounded hover:bg-border/50 ${
                      showSettings ? 'text-primary' : 'text-text-secondary'
                    }`}
                  >
                    <Settings size={18} />
                  </button>
                  <button
                    onClick={() => handleExport('markdown')}
                    className="p-2 rounded hover:bg-border/50 text-text-secondary"
                    title="Export"
                  >
                    <Download size={18} />
                  </button>
                  <button
                    onClick={handleClearMessages}
                    className="p-2 rounded hover:bg-border/50 text-text-secondary"
                    title="Clear messages"
                  >
                    <Trash2 size={18} />
                  </button>
                </div>
              </div>

              {/* Settings panel - mobile only */}
              {showSettings && (
                <div className="md:hidden p-3 border-b border-border bg-background/50">
                  <div className="flex flex-wrap gap-4">
                    <div>
                      <label className="block text-xs text-text-secondary mb-1">Template</label>
                      <select
                        value={selectedTemplate}
                        onChange={e => setSelectedTemplate(e.target.value)}
                        className="form-input text-sm"
                      >
                        {templates.map(t => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs text-text-secondary mb-1">Preset</label>
                      <select
                        value={providerOverride}
                        onChange={e => setProviderOverride(e.target.value)}
                        className="form-input text-sm"
                      >
                        <option value="">Use chat assignment</option>
                        {providers.map(p => (
                          <option key={p.key} value={p.key}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs text-text-secondary mb-1">Model</label>
                      <select
                        value={modelTypeOverride}
                        onChange={e => setModelTypeOverride(e.target.value)}
                        className="form-input text-sm"
                      >
                        <option value="light">Light (fast)</option>
                        <option value="medium">Medium (balanced)</option>
                        <option value="deep">Deep (powerful)</option>
                      </select>
                    </div>
                  </div>
                </div>
              )}

              {showFoldSettings && (
                <div className="p-3 border-b border-border bg-background/50">
                  <FoldSettings />
                </div>
              )}

              {/* Messages */}
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {branchMessages.length === 0 ? (
                  <div className="flex items-center justify-center h-full text-text-tertiary">
                    <p>Start a conversation...</p>
                  </div>
                ) : (
                  branchMessages.map((msg, index) => {
                    const { thinkContent, memories, displayContent } =
                      msg.role === 'assistant'
                        ? parseMessageContent(msg.content)
                        : { thinkContent: null, memories: [], displayContent: msg.content };

                    return (
                      <React.Fragment key={msg.id || index}>
                        <div
                          className={`group flex items-start gap-2 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                        >
                          {/* Fork button - left side for assistant messages (not on first message) */}
                          {msg.role === 'assistant' &&
                            msg.id &&
                            !msg.id.startsWith('temp-') &&
                            msg.parentId && (
                              <div className="flex-shrink-0 pt-2">
                                <ForkButton
                                  messageId={msg.id}
                                  onFork={handleFork}
                                  disabled={isLoading}
                                />
                              </div>
                            )}
                          <div
                            className={`max-w-[80%] rounded-lg px-4 py-2 ${
                              msg.role === 'user'
                                ? 'bg-primary text-background'
                                : 'bg-border/50 text-text-primary'
                            }`}
                            data-role={msg.role}
                          >
                            {thinkContent && <ThinkingBlock content={thinkContent} />}
                            <p className="whitespace-pre-wrap">{displayContent}</p>
                            {memories.length > 0 && <MemoryBlock memories={memories} />}
                            {msg.duration && (
                              <p className="text-xs opacity-60 mt-1">
                                {msg.provider}
                                {msg.model ? ` (${msg.model})` : ''} •{' '}
                                {(msg.duration / 1000).toFixed(1)}s
                              </p>
                            )}
                            {msg.debug && <DebugPanel debug={msg.debug} />}
                          </div>
                        </div>
                        {fold && msg.id === fold.boundaryMessageId && <FoldMarker fold={fold} />}
                      </React.Fragment>
                    );
                  })
                )}
                {isLoading && (
                  <div className="flex justify-start">
                    <div className="bg-border/50 rounded-lg px-4 py-2 flex items-center gap-2 text-text-secondary">
                      <Loader2 size={16} className="animate-spin" />
                      <span>Thinking...</span>
                    </div>
                  </div>
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Input */}
              <div className="p-3 border-t border-border">
                {notReady && (
                  <div className="mb-3">
                    <PresetNotReadyBanner
                      {...notReady}
                      onFixed={() => setNotReady(null)}
                      onRetry={handleSend}
                    />
                  </div>
                )}
                <div className="flex gap-2">
                  <textarea
                    ref={inputRef}
                    value={inputValue}
                    onChange={e => setInputValue(e.target.value)}
                    onKeyDown={handleKeyDown}
                    placeholder="Type a message..."
                    rows={1}
                    className="form-input flex-1 resize-none"
                    disabled={isLoading}
                    data-testid="message-input"
                  />
                  <button
                    onClick={handleSend}
                    disabled={!inputValue.trim() || isLoading}
                    className="btn btn-primary px-4"
                    data-testid="send-button"
                  >
                    <Send size={18} />
                  </button>
                </div>
              </div>
            </>
          ) : (
            /* No chat selected */
            <div className="flex-1 flex flex-col items-center justify-center text-text-tertiary">
              <MessageSquare size={48} className="mb-4 opacity-50" />
              {providers.length === 0 ? (
                <>
                  <h3 className="text-lg font-medium text-text-secondary mb-2">Setup Required</h3>
                  <p className="text-sm mb-4 text-center max-w-md">
                    Set up an AI preset in Settings to start chatting.
                    <br />
                    <span className="text-text-tertiary">
                      The recommended local setup keeps conversations private.
                    </span>
                  </p>
                </>
              ) : (
                <>
                  <h3 className="text-lg font-medium text-text-secondary mb-2">No chat selected</h3>
                  <p className="text-sm mb-4">Select a chat from the sidebar or create a new one</p>
                  <div className="flex flex-col gap-2 items-center">
                    <select
                      value={selectedTemplate}
                      onChange={e => setSelectedTemplate(e.target.value)}
                      className="form-input text-sm"
                    >
                      {templates.map(t => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                    <button
                      onClick={handleNewChat}
                      className="btn btn-primary flex items-center gap-2"
                    >
                      <Plus size={18} />
                      New Chat
                    </button>
                  </div>
                </>
              )}
            </div>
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
