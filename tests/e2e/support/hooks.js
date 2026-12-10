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
const { startMockLlm, stopMockLlm, MOCK_PORT } = require('./mocks/openai-compatible');

let browser;
const MOCK_PRESET_ID = 'e2e-mock';
let originalChatAssignment = null;
let mockPresetCreated = false;
let apiContext = null;

// Cucumber step timeout (max time for a single step)
setDefaultTimeout(30000);

const TEST_ENV = process.env.TEST_ENV || 'native';
const APP_URL = process.env.TEST_APP_URL || (TEST_ENV === 'docker' ? 'http://localhost:4430' : 'http://localhost:4420');
const TEST_NO_BROWSER = process.env.TEST_NO_BROWSER === 'true';
// When app runs in Docker, use host.docker.internal to reach mock on host
const MOCK_HOST = TEST_ENV === 'docker' ? 'host.docker.internal' : 'localhost';

BeforeAll(async function () {
  if (TEST_ENV !== 'docker') {
    // Start the mock OpenAI-compatible server (native mode)
    await startMockLlm();

    // Point void-server at it through a direct x openai-compatible preset
    apiContext = await request.newContext({ baseURL: APP_URL });
    const before = await (await apiContext.get('/api/ai/assignments')).json();
    originalChatAssignment = before.assignments?.chat || null;

    const created = await apiContext.put(`/api/ai/presets/${MOCK_PRESET_ID}`, {
      data: {
        name: 'E2E mock',
        harness: 'direct',
        backend: 'openai-compatible',
        enabled: true,
        endpoint: `http://${MOCK_HOST}:${MOCK_PORT}/v1`,
        models: { light: 'test-model', medium: 'test-model', deep: 'test-model' },
      },
    });
    mockPresetCreated = created.ok();
    if (mockPresetCreated) {
      await apiContext.put('/api/ai/assignments', { data: { chat: { preset: MOCK_PRESET_ID, tier: 'medium' } } });
    }
    console.log(`Configured preset ${MOCK_PRESET_ID} to use mock at ${MOCK_HOST}:${MOCK_PORT} (created=${mockPresetCreated})`);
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
  // Restore the previous chat assignment, then remove the mock preset (native mode)
  if (apiContext && mockPresetCreated) {
    await apiContext.put('/api/ai/assignments', { data: { chat: originalChatAssignment } });
    await apiContext.delete(`/api/ai/presets/${MOCK_PRESET_ID}`);
    console.log('Restored chat assignment and removed mock preset');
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

  this.request = await request.newContext({
    baseURL: this.config.appUrl,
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

Before({ tags: '@requires-mock-llm' }, async function () {
  // The mock preset is configured in BeforeAll; verify it answers
  const response = await this.request.post(`${this.config.appUrl}/api/ai/presets/${MOCK_PRESET_ID}/test`);
  if (!response.ok()) {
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
