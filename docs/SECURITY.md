# Security

Security practices and controls for void-server.

## Sensitive Data Protection

All sensitive data is stored in the `data/` directory, which is excluded from version control.

| File | Purpose | Protection |
|------|---------|------------|
| `data/.secret-key` | AES-256-GCM master encryption key | gitignored, 0600 permissions |
| `data/wallets/wallets.json` | Wallet seed phrases | gitignored + encrypted |
| `data/models/id_ed25519` | SSH private key for model downloads | gitignored |
| `data/federation-session.json` | Federation auth token | gitignored |
| `data/ai-providers.json` | API key configuration | gitignored |

## Encryption

Wallet seed phrases are encrypted using:

- **Algorithm**: AES-256-GCM (authenticated encryption)
- **Key Derivation**: PBKDF2 with 100,000 iterations
- **Salt**: Random 64 bytes per encryption
- **IV**: Random 16 bytes per encryption
- **Implementation**: `server/services/wallet/encryption.js`

The master encryption key is generated on first run and stored with restrictive permissions (0600).

## Pre-commit Secret Scanning

A pre-commit hook scans staged files for secrets before allowing commits.

### Installation

```bash
bash .githooks/install-hooks.sh
```

### Detected Patterns

- AWS access keys and secrets
- GitHub tokens (ghp_, gho_, ghu_, ghs_, ghr_, github_pat_)
- OpenAI API keys (sk-*)
- Anthropic API keys (sk-ant-*)
- Slack tokens (xox*)
- Google API keys (AIza*)
- Private key headers (-----BEGIN * PRIVATE KEY-----)
- Generic secrets (password=, secret=, api_key=, etc.)
- JWT tokens

### Configuration

- **Patterns**: `scripts/lib/secret-patterns.txt`
- **Allowlist**: `config/secrets-allowlist.json`

### Bypass (Not Recommended)

```bash
git commit --no-verify
```

## API Key Handling

API keys for AI providers are stored encrypted in `data/ai-providers.json`:

```javascript
{
  "openai": { "encryptedApiKey": "..." },
  "anthropic": { "encryptedApiKey": "..." }
}
```

Keys can also be provided via environment variables:
- `OPENAI_API_KEY`
- `ANTHROPIC_API_KEY`
- `GOOGLE_API_KEY`
- `SOLANA_RPC_URL`
- `JUPITER_API_KEY`

## Federation Security

Federation implements defense-in-depth with multiple security layers.

### Authentication & Authorization

- **Wallet Signatures**: Ed25519 signatures verify wallet ownership
- **Token Gating**: 500K+ CLAWED balance required for network participation
- **Session Tokens**: Stateless HMAC-signed tokens (7-day expiry)
- **Replay Prevention**: Auth messages expire after 5 minutes
- **Trust Gating**: Memory operations require `verified` or `trusted` peer trust level

### DHT Security (v0.17.0+)

- **Signed Announcements**: All DHT announcements require Ed25519 signatures
- **Node ID Verification**: `nodeId` must equal `sha256(publicKey)` to prevent spoofing
- **Timestamp Validation**: 5-minute TTL on announcements prevents replay attacks
- **SSRF Protection**: Private IP ranges blocked on outbound peer requests

### Rate Limiting & DoS Protection

| Resource | Limit | Configuration |
|----------|-------|---------------|
| General federation | 60 req/min | `FEDERATION_RATE_LIMIT_MAX` |
| Memory operations | 10 ops/min | `FEDERATION_RATE_LIMIT_MEMORY_MAX` |
| Body size | 5MB | `FEDERATION_MAX_BODY_SIZE` |
| Memory imports | 10MB | `FEDERATION_MAX_MEMORY_IMPORT_SIZE` |

### Memory Signing

Memories shared via federation are cryptographically signed:

- **Algorithm**: Ed25519 over SHA-256 content hash
- **Verification**: Import rejects memories with invalid signatures by default
- **Configuration**: `FEDERATION_REQUIRE_SIGNATURES=true` (default)

### Security Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `DHT_REQUIRE_SIGNED_ANNOUNCEMENTS` | `true` | Require signed DHT announcements |
| `FEDERATION_TRUST_GATING` | `true` | Require trusted peers for memory ops |
| `FEDERATION_REQUIRE_SIGNATURES` | `true` | Require signed memories on import |
| `FEDERATION_RATE_LIMIT_WINDOW_MS` | `60000` | Rate limit window (ms) |

See [FEDERATION.md](./FEDERATION.md) for full configuration details.

## Owner Key

Routes marked owner-only (the MUD plugin API, walkthrough writes and key rotation; see Coverage below for what is and is not guarded yet) are protected by a per-install **owner key**, not by the client's network address.

- **Key**: 256 random bits (64 hex characters) stored in `data/.owner-key` with mode `0600`, created on first start. Back it up with the rest of `data/`.
- **Guard**: `requireOwner` accepts `Authorization: Bearer <owner key>` (compared in constant time). `ADMIN_TOKEN`, when set, is accepted as an equivalent bearer token for scripts. Plugins receive the guard as `ctx.guards.requireOwner`.
- **Auto-unlock**: `GET /api/owner/key` returns the key only when the TCP peer is loopback, no proxy-reported client address (`X-Forwarded-For`, `Forwarded`, `X-Real-IP`) is non-loopback, and the `Host` header names this machine (a DNS-rebinding guard). Any other caller gets 403. Browsers on another device unlock by pasting the key into the unlock dialog; `POST /api/owner/verify` checks a key and is rate limited to 10 attempts per minute.
- **Reverse proxies**: set `TRUST_PROXY=loopback` (or an address list) when a proxy on the same host forwards traffic. `TRUST_PROXY=true` is rejected because it trusts the client-controlled `X-Forwarded-For` entry. See [REMOTE-ACCESS.md](REMOTE-ACCESS.md#owner-key-unlocking-owner-only-actions).
- **Rotation**: `POST /api/owner/rotate` (owner only) writes a new key and demotes every owner socket to guest, so they stop receiving owner events; other browsers are asked to unlock again on their next owner-only call (401).
- **Sockets**: Socket.IO clients present the key in the handshake and join the `owner` room; plugin `broadcast` events go to that room only.
- **Client**: `apiFetch`/`apiJson` attach the key, and a 401 raises the unlock dialog. The key is kept in `localStorage`.
- **Coverage**: the guard protects the whole `/api/mud` router, all walkthrough writes, `POST /api/owner/rotate`, `POST /api/server/restart` and the plugin-management writes (`POST /api/plugins/install`, `DELETE /api/plugins/:name`, `PUT /api/plugins/:name/enable`, `PUT /api/plugins/:name/config`, `POST /api/plugins/:name/update`). See "Follow-ups" below for routes that are not guarded yet.

## Render Isolation

Plugins that declare the `render` capability convert HTML to PNG through `server/services/render-service.js`, which treats the HTML as hostile:

- One shared headless chromium; at most 2 pages render at once.
- Inline scripts may run (animated themes), but **every request except `data:` and `about:` URLs is aborted**: no network, no `file://` and no other local files. The browser also runs with a dead proxy (`--proxy-server=http://127.0.0.1:9`) so preconnects and WebRTC TCP go nowhere.
- WebSockets are closed, WebRTC is restricted to non-proxied UDP only (effectively off), service workers are blocked and popups are blocked.
- `--no-sandbox` is passed to chromium only when `VOID_IN_CONTAINER=1` (set in the Dockerfile, where the user namespace sandbox is unavailable). Outside a container the chromium sandbox stays on.
- If chromium cannot start, callers get an error and the plugin should answer `503 Renderer unavailable`; HTML is still saved.

Generated HTML shown in the client must go in `<iframe sandbox="allow-scripts">` (never `allow-same-origin`) or be shown as the PNG. The MUD plugin also serves turn-card HTML with `Content-Security-Policy: default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'`, and HTML-escapes all user, library and model text before building a card.

## Follow-ups

The owner key does not cover everything yet. Known unguarded routes, to be retrofitted with `requireOwner`:

- `/api/chat`, `/api/memories`, `/api/ai-providers`, `/api/prompts`, `/api/ollama`, `/api/audio`, `/api/ipfs`, `/api/browsers`, `/api/backup`, `/api/version` (including `POST /api/version/update` and `POST /api/version/client/rebuild`) and the wallet routes (`/wallet`)
- read-only status routes: `GET /api/pm2/processes`, `GET /api/pm2/logs`, `GET /api/plugins/updates` and `GET /api/plugins/:name/check-update`
- `server-log` socket broadcasts are not yet restricted to the owner room

Until they are guarded, do not expose the server to networks you do not trust (see [REMOTE-ACCESS.md](REMOTE-ACCESS.md)). `server/index.js` also still defaults `CONTENT_DIR` to a path outside `data/`; point it at a directory under `data/` explicitly if you use it.

## File Permissions

Critical files use restrictive permissions:

```
data/.secret-key          0600 (owner read/write only)
data/.owner-key           0600 (owner read/write only)
data/models/id_ed25519    0600 (owner read/write only)
```

## Audit Checklist

To verify security posture:

```bash
# Check for tracked secret files
git ls-files --cached | grep -E "(secret|\.key|\.pem)"

# Check git history for deleted secrets
git log --all --full-history -- "*.key" "*secret*" "*.pem"

# Verify .gitignore excludes data/
grep "data/\*" .gitignore

# Test pre-commit hook
echo 'sk-test1234567890abcdef' > test.txt
git add test.txt
git commit -m "test"  # Should be blocked
rm test.txt
```

## Reporting Issues

If you discover a security vulnerability, please report it privately rather than opening a public issue.
