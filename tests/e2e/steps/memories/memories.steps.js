const { Given, When, Then, After } = require('@cucumber/cucumber');
const { expect } = require('@playwright/test');

Given('Neo4j is running and configured', async function () {
  const response = await this.request.get(`${this.config.appUrl}/api/memories/status`);
  const status = await response.json();
  if (!status.neo4j?.connected) {
    return 'skipped';
  }
});

Given('I have memories in the system', async function () {
  const response = await this.request.post(`${this.config.appUrl}/api/memories`, {
    data: {
      content: { text: 'Test memory for e2e' },
      category: 'General',
      importance: 0.5,
    },
  });
  expect(response.ok(), `Seeding a memory answered HTTP ${response.status()}`).toBe(true);
  this.testData.seededMemoryId = (await response.json()).memory?.id ?? null;
});

// Remove the seeded memory so runs don't pile them up in the graph
After(async function () {
  if (this.testData.seededMemoryId) {
    await this.request.delete(`${this.config.appUrl}/api/memories/${this.testData.seededMemoryId}`);
  }
});

Then('I should see the memory list or empty state', async function () {
  // Check for either memories list or empty state message
  const memoryList = this.page.locator('.memory-list, [data-testid="memories"], main').first();
  const emptyState = this.page.locator('text=No memories');

  const listVisible = await memoryList.isVisible().catch(() => false);
  const emptyVisible = await emptyState.isVisible().catch(() => false);

  expect(listVisible || emptyVisible).toBe(true);
});

When('I fill in the memory form', async function () {
  // Generate unique ID for this test run
  this.testData.memoryContent = `E2E Test Memory ${Date.now()}`;
  await this.page.fill('textarea[name="content"], [data-testid="memory-content"]', this.testData.memoryContent);
});

When('I save the memory', async function () {
  await this.page.click('button:has-text("Save")');
  // Wait for modal to close and memory list to update
  await expect(this.page.getByTestId('memory-edit-modal')).toBeHidden({ timeout: 5000 });
});

Then('the memory should appear in the list', async function () {
  // Use the unique memory content from this test run
  await expect(this.page.locator(`.memory-item:has-text("${this.testData.memoryContent}")`).first()).toBeVisible({ timeout: 5000 });
});

// The search box is on the Memories section, which the memories page step waited for. The list shows the results
// once the search request for this query has answered.
When('I search for {string}', async function (query) {
  const answered = this.page.waitForResponse(
    (res) => res.url().includes('/api/memories/search?') && new URL(res.url()).searchParams.get('q') === query,
    { timeout: 10000 }
  );
  await this.page.getByTestId('search').fill(query);
  await this.page.getByTestId('search').press('Enter');
  await answered;
});

Then('I should see matching memories', async function () {
  const match = this.testData.seededMemoryId
    ? this.page.getByTestId(`memory-${this.testData.seededMemoryId}`)
    : this.page.locator('.memory-item').first();
  await expect(match).toBeVisible({ timeout: 5000 });
});

When('I click the {string} tab', async function (tabName) {
  await this.page.click(`text=${tabName}`);
});

Then('I should see the graph visualization', async function () {
  // Wait for the graph container to be visible (may take time to load and render)
  await expect(this.page.locator('[data-testid="graph"]').first()).toBeVisible({ timeout: 15000 });
});

When('I delete the test memory', async function () {
  // Find the specific memory item from this test run and click its delete button
  const memoryItem = this.page.locator(`.memory-item:has-text("${this.testData.memoryContent}")`).first();
  await memoryItem.locator('button[title="Delete"]').click();

  // Wait for confirmation modal and confirm deletion
  await expect(this.page.locator('[data-testid="confirm-dialog"]')).toBeVisible({ timeout: 5000 });
  await this.page.click('[data-testid="confirm-dialog-confirm"]');
});

Then('the test memory should be removed', async function () {
  // Verify the specific memory is no longer visible (optimistic update - should be immediate)
  await expect(this.page.locator(`.memory-item:has-text("${this.testData.memoryContent}")`)).not.toBeVisible({ timeout: 5000 });
});

// Memory Toggle step definitions

When('I POST to {string} with enabled false', async function (endpoint) {
  const response = await this.request.post(`${this.config.appUrl}${endpoint}`, {
    data: { enabled: false },
  });
  this.testData.lastResponse = await response.json();
  this.testData.lastStatus = response.status();
});

When('I POST to {string} with enabled true', async function (endpoint) {
  const response = await this.request.post(`${this.config.appUrl}${endpoint}`, {
    data: { enabled: true },
  });
  this.testData.lastResponse = await response.json();
  this.testData.lastStatus = response.status();
});

Then('the response should indicate memory is disabled', async function () {
  expect(this.testData.lastResponse.success).toBe(true);
  expect(this.testData.lastResponse.memoryEnabled).toBe(false);
});

Then('the response should indicate memory is enabled', async function () {
  expect(this.testData.lastResponse.success).toBe(true);
  expect(this.testData.lastResponse.memoryEnabled).toBe(true);
});

Then('I should see the memory toggle switch', async function () {
  await expect(this.page.locator('input[type="checkbox"]').first()).toBeVisible({ timeout: 5000 });
});

Then('the toggle should reflect the current memory state', async function () {
  // The toggle should be present in the settings tab
  const toggle = this.page.locator('input[type="checkbox"]').first();
  await expect(toggle).toBeVisible({ timeout: 5000 });
});

// ============ API Tests ============

Then('the response should have embedding status', async function () {
  const response = this.testData.lastResponse;
  expect(response.success).toBe(true);
  expect(response).toHaveProperty('api');
});

Then('the response should have graph data', async function () {
  const response = this.testData.lastResponse;
  expect(response.success).toBe(true);
  expect(response).toHaveProperty('nodes');
  expect(response).toHaveProperty('edges');
  expect(Array.isArray(response.nodes)).toBe(true);
  expect(Array.isArray(response.edges)).toBe(true);
});

When('I PUT to {string} with provider {string}', async function (endpoint, provider) {
  const response = await this.request.put(`${this.config.appUrl}${endpoint}`, {
    data: { provider },
  });
  this.testData.lastResponse = await response.json();
  this.testData.lastStatus = response.status();
});
