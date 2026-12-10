const os = require('os');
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
const { startMockLmStudio, stopMockLmStudio, MOCK_PORT } = require('./mocks/lmstudio');

let browser;
let originalLmStudioEndpoint = null;
let apiContext = null;

// Cucumber step timeout (max time for a single step)
setDefaultTimeout(30000);

const TEST_ENV = process.env.TEST_ENV || 'native';
const APP_URL = process.env.TEST_APP_URL || (TEST_ENV === 'docker' ? 'http://localhost:4430' : 'http://localhost:4420');
const TEST_NO_BROWSER = process.env.TEST_NO_BROWSER === 'true';
// When app runs in Docker, use host.docker.internal to reach mock on host
const MOCK_HOST = TEST_ENV === 'docker' ? 'host.docker.internal' : 'localhost';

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
  if (TEST_ENV !== 'docker') {
    // Start mock LM Studio server (native mode)
    await startMockLmStudio();

    // Configure void-server to use mock LM Studio
    apiContext = await request.newContext({ baseURL: APP_URL, extraHTTPHeaders: await ownerHeaders(APP_URL) });
    const configResponse = await apiContext.get('/api/ai-providers');
    const config = await configResponse.json();
    originalLmStudioEndpoint = config.providers?.lmstudio?.endpoint;

    // Update LM Studio to use mock endpoint
    await apiContext.put('/api/ai-providers/lmstudio', {
      data: { endpoint: `http://${MOCK_HOST}:${MOCK_PORT}/v1`, enabled: true }
    });
    console.log(`Configured LM Studio to use mock at ${MOCK_HOST}:${MOCK_PORT}`);
  }

  if (!TEST_NO_BROWSER) {
    browser = await chromium.launch({
      args: ['--remote-debugging-port=0'],
    });
    console.log('Browser launched');
  } else {
    console.log('Browser launch skipped (TEST_NO_BROWSER=true)');
  }
});

AfterAll(async function () {
  // Restore original LM Studio endpoint (native mode)
  if (apiContext && originalLmStudioEndpoint) {
    await apiContext.put('/api/ai-providers/lmstudio', {
      data: { endpoint: originalLmStudioEndpoint }
    });
    console.log('Restored original LM Studio endpoint');
  }
  await apiContext?.dispose();

  if (browser) {
    await browser.close();
    console.log('Browser closed');
  }

  if (TEST_ENV !== 'docker') {
    await stopMockLmStudio();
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

Before({ tags: '@requires-lmstudio' }, async function () {
  // Mock LM Studio is always available during tests, no need to skip
  // Just verify the mock is responding
  const response = await this.request.post(`${this.config.appUrl}/api/ai-providers/lmstudio/test`);
  if (!response.ok()) {
    console.warn('Mock LM Studio test failed, skipping test');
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
