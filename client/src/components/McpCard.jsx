import React, { useCallback, useEffect, useState } from 'react';
import { Copy, KeyRound, Plug, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiJson } from '../utils/api';
import { fetchOwnerStatus } from '../utils/owner';

const SERVER_NAME = 'void-memory';
// Used in snippets when the key is not on screen: MCP clients and shells expand it from the environment
const KEY_PLACEHOLDER = '${VOID_MCP_KEY}';

const shellQuote = value =>
  /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;

const snippetsFor = (config, key) => {
  const bearer = `Bearer ${key || KEY_PLACEHOLDER}`;
  const { command, args, env } = config.stdio;
  return [
    {
      id: 'stdio-json',
      title: 'stdio (mcpServers JSON, e.g. .mcp.json)',
      text: JSON.stringify({ mcpServers: { [SERVER_NAME]: { command, args, env } } }, null, 2),
    },
    {
      id: 'stdio-cli',
      title: 'stdio (Claude Code CLI)',
      text: [
        'claude mcp add',
        SERVER_NAME,
        ...Object.entries(env).map(([name, value]) => `-e ${name}=${shellQuote(value)}`),
        '--',
        command,
        ...args.map(shellQuote),
      ].join(' '),
    },
    {
      id: 'http-json',
      title: 'HTTP (mcpServers JSON)',
      text: JSON.stringify(
        {
          mcpServers: {
            [SERVER_NAME]: {
              type: 'http',
              url: config.http.url,
              headers: { Authorization: bearer },
            },
          },
        },
        null,
        2
      ),
    },
    {
      id: 'http-cli',
      title: 'HTTP (Claude Code CLI)',
      text: `claude mcp add --transport http ${SERVER_NAME} ${config.http.url} --header "Authorization: Bearer ${key || '$VOID_MCP_KEY'}"`,
    },
  ];
};

const copy = async (text, what) => {
  const result = await navigator.clipboard.writeText(text).then(
    () => true,
    () => false
  );
  if (result) toast.success(`${what} copied`);
  else toast.error('Could not copy: select the text and copy it by hand');
};

// Settings → General: the MCP server that exposes the memory graph to coding agents.
const McpCard = () => {
  const [owner, setOwner] = useState(false);
  const [config, setConfig] = useState(null);
  const [shownKey, setShownKey] = useState(null);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const status = await fetchOwnerStatus();
    setOwner(Boolean(status?.owner));
    if (!status?.owner) return;
    const data = await apiJson('/api/mcp/config').catch(error => {
      toast.error(`MCP: ${error.message}`);
      return null;
    });
    setConfig(data);
  }, []);

  useEffect(() => {
    refresh();
    window.addEventListener('void:owner-changed', refresh);
    return () => window.removeEventListener('void:owner-changed', refresh);
  }, [refresh]);

  const run = async action => {
    setBusy(true);
    const result = await action().then(
      data => ({ data }),
      error => ({ error })
    );
    setBusy(false);
    if (result.error) toast.error(result.error.message);
    return result.data;
  };

  const update = async patch => {
    const data = await run(() => apiJson('/api/mcp/config', { method: 'PUT', body: patch }));
    if (!data) return;
    setConfig(data);
    if (data.key) setShownKey(data.key);
    if ('enabled' in patch) toast.success(patch.enabled ? 'MCP enabled' : 'MCP disabled');
    if ('allowWrite' in patch)
      toast.success(patch.allowWrite ? 'MCP write access granted' : 'MCP write access removed');
  };

  const rotate = async () => {
    const data = await run(() => apiJson('/api/mcp/key/rotate', { method: 'POST' }));
    setConfirmRotate(false);
    if (!data) return;
    setShownKey(data.key);
    setConfig(current => ({ ...current, hasKey: true }));
    toast.success('New MCP key created: copy it now');
  };

  if (!owner || !config) return null;

  return (
    <div className="card space-y-4" data-testid="mcp-card">
      <div>
        <h3 className="text-lg font-medium text-text-primary mb-2 flex items-center gap-2">
          <Plug className="w-5 h-5" />
          MCP
        </h3>
        <p className="text-sm text-text-secondary">
          Lets coding agents and other MCP clients on this machine search and recall the memory
          graph. Off until you enable it. HTTP clients need the key below and must connect from this
          machine; stdio clients run a local command instead.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <label className="flex items-center gap-2 text-sm text-text-primary">
          <input
            type="checkbox"
            checked={config.enabled}
            disabled={busy}
            onChange={e => update({ enabled: e.target.checked })}
            data-testid="mcp-enabled-toggle"
          />
          Enable the MCP server
        </label>
        <label className="flex items-center gap-2 text-sm text-text-primary">
          <input
            type="checkbox"
            checked={config.allowWrite}
            disabled={busy}
            onChange={e => update({ allowWrite: e.target.checked })}
            data-testid="mcp-write-toggle"
          />
          Allow writes (the <span className="font-mono">memory.add</span> tool)
        </label>
      </div>

      <div className="space-y-2">
        <div className="text-sm font-medium text-text-primary flex items-center gap-2">
          <KeyRound className="w-4 h-4" />
          HTTP key
        </div>
        {shownKey ? (
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <code
                className="form-input font-mono text-xs break-all flex-1 select-all"
                data-testid="mcp-key-value"
              >
                {shownKey}
              </code>
              <button
                className="btn btn-secondary text-xs"
                onClick={() => copy(shownKey, 'Key')}
                data-testid="mcp-copy-key-button"
                aria-label="Copy MCP key"
              >
                <Copy className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-warning">
              Shown once: copy it now. Leaving this page hides it.
            </p>
          </div>
        ) : (
          <p className="text-sm text-text-secondary font-mono" data-testid="mcp-key-masked">
            {config.hasKey
              ? '••••••••••••••••••••••••••••••••'
              : 'No key yet: one is created when MCP is first enabled'}
          </p>
        )}
        {confirmRotate ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-text-secondary">
              HTTP clients using the current key will stop working.
            </span>
            <button
              className="btn btn-danger text-xs"
              disabled={busy}
              onClick={rotate}
              data-testid="mcp-rotate-confirm-button"
            >
              Rotate
            </button>
            <button className="btn btn-secondary text-xs" onClick={() => setConfirmRotate(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <button
            className="btn btn-secondary text-xs flex items-center gap-1"
            disabled={busy}
            onClick={() => setConfirmRotate(true)}
            data-testid="mcp-rotate-key-button"
          >
            <RefreshCw className="w-4 h-4" />
            {config.hasKey ? 'Rotate key' : 'Create key'}
          </button>
        )}
      </div>

      <div className="space-y-3">
        <div className="text-sm font-medium text-text-primary">Client configuration</div>
        {!shownKey && (
          <p className="text-xs text-text-tertiary">
            HTTP snippets read the key from the <span className="font-mono">VOID_MCP_KEY</span>{' '}
            environment variable; rotate the key to get snippets with it filled in.
          </p>
        )}
        {snippetsFor(config, shownKey).map(snippet => (
          <div key={snippet.id} className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-text-secondary">{snippet.title}</span>
              <button
                className="btn btn-secondary text-xs flex items-center gap-1"
                onClick={() => copy(snippet.text, 'Snippet')}
                data-testid={`mcp-copy-${snippet.id}`}
              >
                <Copy className="w-3 h-3" />
                Copy
              </button>
            </div>
            <pre className="bg-background border border-border rounded p-3 font-mono text-xs text-text-primary overflow-x-auto whitespace-pre-wrap break-all">
              {snippet.text}
            </pre>
          </div>
        ))}
      </div>
    </div>
  );
};

export default McpCard;
