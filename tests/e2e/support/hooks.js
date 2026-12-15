const os = require('os');
const fs = require('fs');
const path = require('path');
if (process.platform === 'darwin' && process.arch === 'arm64' && !process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE) {
  const major = parseInt(os.release().split('.')[0], 10);
  let macVersion = 'mac15';
  if (major < 18) macVersion = 'mac10.13';
  else if (major === 18) macVersion = 'mac10.14';
  else if (major === 19) macVersion = 'mac10.15';
  else macVersion = `mac${Math.min(major - 9, 15)}`;
  process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE = `${macVersion}-arm64`;
}

const { Before, After, BeforeAll, AfterAll, setDefaultTimeout, Status } = require('@cucumber/cucumber');
const { chromium, request } = require('@playwright/test');
const { startMockLlm, stopMockLlm, MOCK_PORT } = require('./mocks/openai-compatible');

let browser;
const MOCK_PRESET_ID = 'e2e-mock';
const STATE_FILE = path.resolve(__dirname, '../.state/original-assignments.json');
let mockPresetCreated = false;
let apiContext = null;

// Cucumber step timeout (max time for a single step)
setDefaultTimeout(30000);

const TEST_ENV = process.env.TEST_ENV || 'native';
const APP_URL = process.env.TEST_APP_URL || (TEST_ENV === 'docker' ? 'http://localhost:4430' : 'http://localhost:4420');
const TEST_NO_BROWSER = process.env.TEST_NO_BROWSER === 'true';
// When app runs in Docker, use host.docker.internal to reach mock on host
const MOCK_HOST = TEST_ENV === 'docker' ? 'host.docker.internal' : 'localhost';
// In Docker mode the mock runs as the openai-compatible-mock compose service
const MOCK_URL = TEST_ENV === 'docker'
  ? 'http://openai-compatible-mock:1234/v1'
  : `http://${MOCK_HOST}:${MOCK_PORT}/v1`;

// Put the previous chat assignment back and drop the mock preset. Safe to call twice.
async function restoreAiConfig(ctx, original) {
  const put = await ctx.put('/api/ai/assignments', { data: { chat: original } });
  if (!put.ok()) {
    console.warn(`Could not restore chat assignment (HTTP ${put.status()}); kept ${STATE_FILE}`);
    return false;
  }
  await ctx.delete(`/api/ai/presets/${MOCK_PRESET_ID}`);
  fs.rmSync(STATE_FILE, { force: true });
  return true;
}

// Owner-only endpoints need the owner key. The runner is on loopback, so it can fetch it;
// TEST_OWNER_KEY covers servers that don't see the runner as loopback (e.g. Docker).
const ownerHeaders = async (baseURL) => {
  if (process.env.TEST_OWNER_KEY) return { Authorization: `Bearer ${process.env.TEST_OWNER_KEY}` };
  const ctx = await request.newContext({ baseURL });
  const response = await ctx.get('/api/owner/key');
  const key = response.ok() ? (await response.json()).key : null;
  await ctx.dispose();
  if (!key) console.warn(`Owner key unavailable from ${baseURL} (status ${response.status()}); owner-only calls will 401`);
  return key ? { Authorization: `Bearer ${key}` } : {};
};

BeforeAll(async function () {
  // Launch the browser first: if it fails, no configuration has been changed yet
  if (!TEST_NO_BROWSER) {
    // Full Chromium, not Playwright's default headless shell: the shell lacks browser features the pages use
    // (the chat page's on-device speech check makes it kill the page)
    browser = await chromium.launch({
      channel: 'chromium',
      args: ['--remote-debugging-port=0'],
    });
    console.log('Browser launched');
  } else {
    console.log('Browser launch skipped (TEST_NO_BROWSER=true)');
  }

  if (TEST_ENV !== 'docker') await startMockLlm();

  apiContext = await request.newContext({ baseURL: APP_URL, extraHTTPHeaders: await ownerHeaders(APP_URL) });

  // A previous run that crashed may have left the mock assigned: put the real assignment back first
  if (fs.existsSync(STATE_FILE)) {
    const left = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    console.log('Replaying assignment left by an interrupted run');
    // If the replay fails, stop here: the state file holds the user's real assignment and must not be overwritten
    // with the current (mock) assignment below.
    if (!(await restoreAiConfig(apiContext, left.chat ?? null))) {
      throw new Error(`Could not restore the chat assignment saved in ${STATE_FILE}; the file was kept. Fix the server and rerun, or restore the assignment by hand and delete the file`);
    }
  }

  // Point void-server at the mock through a direct x openai-compatible preset
  const before = await (await apiContext.get('/api/ai/assignments')).json();
  let original = before.assignments?.chat || null;
  if (original?.preset === MOCK_PRESET_ID) original = null; // never record the mock as "original"
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify({ chat: original }));

  const created = await apiContext.put(`/api/ai/presets/${MOCK_PRESET_ID}`, {
    data: {
      name: 'E2E mock',
      harness: 'direct',
      backend: 'openai-compatible',
      enabled: true,
      endpoint: MOCK_URL,
      models: { light: 'test-model', medium: 'test-model', deep: 'test-model' },
    },
  });
  mockPresetCreated = created.ok();
  if (mockPresetCreated) {
    const assigned = await apiContext.put('/api/ai/assignments', { data: { chat: { preset: MOCK_PRESET_ID, tier: 'medium' } } });
    if (!assigned.ok()) console.warn(`Could not assign chat to ${MOCK_PRESET_ID}: HTTP ${assigned.status()}`);
  } else {
    fs.rmSync(STATE_FILE, { force: true });
  }
  console.log(`Configured preset ${MOCK_PRESET_ID} to use mock at ${MOCK_URL} (created=${mockPresetCreated})`);
});

// Memory search and chat embed their query, and the first embedding after the model server has been idle
// waits for the model to load. One search here starts that load before any scenario depends on it.
// Without a graph or an embedding service the search answers at once.
BeforeAll(async function () {
  await apiContext.get('/api/memories/search?q=warm-up').catch(() => null);
});

AfterAll(async function () {
  // Restore the previous chat assignment, then remove the mock preset
  if (apiContext && mockPresetCreated && fs.existsSync(STATE_FILE)) {
    const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (await restoreAiConfig(apiContext, saved.chat ?? null)) console.log('Restored chat assignment and removed mock preset');
  }
  await apiContext?.dispose();

  if (browser) {
    await browser.close();
    console.log('Browser closed');
  }

  if (TEST_ENV !== 'docker') {
    await stopMockLlm();
  }
});

Before(async function () {
  if (browser) {
    this.context = await browser.newContext({
      baseURL: this.config.appUrl,
    });
    this.page = await this.context.newPage();
    // Set default timeout for locators/expects to 1s (fast fail)
    // Use explicit longer timeouts for async operations
    this.page.setDefaultTimeout(1000);
  } else {
    this.context = null;
    this.page = null;
  }

  // Fetched per scenario so a scenario that rotates the key doesn't break the next one
  this.request = await request.newContext({
    baseURL: this.config.appUrl,
    extraHTTPHeaders: await ownerHeaders(this.config.appUrl),
  });
});

After(async function ({ result }) {
  if (result?.status === Status.FAILED && this.page) {
    const screenshot = await this.page.screenshot();
    this.attach(screenshot, 'image/png');
  }

  // Clean up any chat sessions created during the test
  if (this.testData.chatId && this.request) {
    await this.request.delete(`${this.config.appUrl}/api/chat/${this.testData.chatId}`);
    console.log(`🧹 Cleaned up test chat: ${this.testData.chatId}`);
  }

  // Clean up multiple chats if stored as array
  if (Array.isArray(this.testData.chatIds) && this.request) {
    for (const chatId of this.testData.chatIds) {
      await this.request.delete(`${this.config.appUrl}/api/chat/${chatId}`);
      console.log(`🧹 Cleaned up test chat: ${chatId}`);
    }
  }

  await this.page?.close();
  await this.context?.close();
  await this.request?.dispose();
});

// The fails-clearly scenario points chat at an unreachable preset. Put chat back on the mock and delete it,
// pass or fail. The user's real assignment is only ever restored by AfterAll.
After({ tags: '@unreachable-preset' }, async function () {
  // apiContext is always set here: BeforeAll creates it before any scenario runs.
  await apiContext.put('/api/ai/assignments', { data: { chat: { preset: MOCK_PRESET_ID, tier: 'medium' } } });
  await apiContext.delete('/api/ai/presets/e2e-unreachable');
});

Before({ tags: '@requires-neo4j' }, async function () {
  if (this.shouldMock('neo4j')) {
    return 'skipped';
  }
  const response = await this.request.get(`${this.config.appUrl}/api/memories/status`);
  const status = await response.json();
  if (!status.neo4j?.connected) {
    return 'skipped';
  }
});

// Every /api/federation route counts against one limit per client address (60 a minute by default,
// docs/FEDERATION.md), and the federation scenarios make more calls than that. The limiter reports its
// state in RateLimit headers: note them on every federation response and, before a scenario that would
// start with the window nearly used up, wait for the window to reset. A server without the limiter or
// the route sends no such headers, so nothing waits.
const FEDERATION_CALLS_PER_SCENARIO = 15; // more than any federation scenario makes
const MAX_RATE_LIMIT_WAIT_MS = 120000;
let federationLimit = null; // { limit, remaining, resetAt } from the latest federation response

const noteFederationLimit = (response) => {
  const header = (name) => parseInt(response.headers()[name], 10);
  const [limit, remaining, reset] = [header('ratelimit-limit'), header('ratelimit-remaining'), header('ratelimit-reset')];
  if ([limit, remaining, reset].some(Number.isNaN)) return;
  federationLimit = { limit, remaining, resetAt: Date.now() + (reset + 1) * 1000 };
};

Before({ tags: '@federation', timeout: MAX_RATE_LIMIT_WAIT_MS + 30000 }, async function () {
  for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
    const send = this.request[method].bind(this.request);
    this.request[method] = async (url, options) => {
      const response = await send(url, options);
      if (String(url).includes('/api/federation/')) noteFederationLimit(response);
      return response;
    };
  }

  // Nothing noted yet (first federation scenario of the run): ask the public manifest route
  if (!federationLimit) await this.request.get(`${this.config.appUrl}/api/federation/manifest`);
  if (!federationLimit) return;

  const { limit, remaining, resetAt } = federationLimit;
  const wait = Math.min(resetAt - Date.now(), MAX_RATE_LIMIT_WAIT_MS);
  if (wait <= 0 || remaining >= Math.min(FEDERATION_CALLS_PER_SCENARIO, Math.floor(limit / 2))) return;
  console.log(`Federation rate limit: ${remaining} of ${limit} calls left, waiting ${Math.ceil(wait / 1000)}s for the window to reset`);
  await new Promise(resolve => setTimeout(resolve, wait));
  federationLimit = null;
});

Before({ tags: '@ui' }, async function () {
  if (TEST_NO_BROWSER) {
    return 'skipped';
  }
});

Before({ tags: '@pending' }, async function () {
  return 'skipped';
});

Before({ tags: '@automation' }, async function () {
  if (TEST_NO_BROWSER) {
    return 'skipped';
  }
});

Before({ tags: '@requires-mock-llm' }, async function () {
  // The mock preset is configured in BeforeAll; verify it answers
  const response = await this.request.post(`${this.config.appUrl}/api/ai/presets/${MOCK_PRESET_ID}/test`);
  const body = await response.json().catch(() => ({}));
  if (!response.ok() || !body.success) {
    console.warn('Mock LLM preset test failed, skipping test');
    return 'skipped';
  }
});

Before({ tags: '@requires-ipfs' }, async function () {
  if (this.shouldMock('ipfs')) {
    return 'skipped';
  }
  // Check IPFS status with timeout to avoid hanging
  let status;
  try {
    const response = await this.request.get(`${this.config.appUrl}/api/ipfs/status`, { timeout: 5000 });
    if (!response.ok()) {
      return 'skipped';
    }
    status = await response.json();
  } catch {
    // Timeout or error - skip the test
    return 'skipped';
  }
  // Check for daemonOnline (actual field) or online (legacy)
  if (!status.daemonOnline && !status.online) {
    return 'skipped';
  }
});

Before({ tags: '@requires-docker' }, async function () {
  // Check if server is running in Docker by calling environment endpoint
  const response = await this.request.get(`${this.config.appUrl}/api/version/environment`);
  const env = await response.json();
  if (!env.isDocker) {
    return 'skipped';
  }
});
